begin;
set local lock_timeout = '2s';
set local statement_timeout = '15s';
set local search_path = pg_catalog;

-- Abort atomically on unexpected bodies, permissions model or owner.
do $check$
declare
  spec record;
begin
  if to_regnamespace('booking_interval_engine_v1_retired') is not null then
    raise exception 'Previous engine rollback detected';
  end if;
  for spec in select * from (values
    ('public.get_available_slots_for_selection(uuid,uuid,date)', 'f2f53b78b708f4481d3baf4483355c1a4ee513d125900964b9ade3f811b59278'),
    ('public.get_available_slots_for_selection_v2(uuid,uuid,date,uuid[])', '54906f7f0c72e8949b8103f8b0b0539679f304083a0822bddc55e256fb64ee2b'),
    ('public.get_admin_available_slots_for_selection(uuid,uuid,date,uuid[],uuid)', 'c9adb35c137f0044b80fccf8d354678255a61ff78411b57a8ff003ee5f900de0'),
    ('public.get_available_slots_for_zone_order(text,text,date)', '8c687491fa9c0b61603787a78330d6c5fc3d6fc8057f83f0f18900559232e1d1'),
    ('public.get_available_slots_for_booking_order_v2(text,text,date)', '880471a719c2ea41b19134741be2b68fe037117622a793a2153a03da47a2e0df'),
    ('private.get_snapshot_slots(uuid,uuid,date,integer,integer,uuid,uuid,timestamptz)', 'd82971a2db57caf67e5fa0d20aba4ce17e8e37953aca40bd09117da041d83afc')
  ) expected(signature, fingerprint)
  loop
    if not exists (
      select 1 from pg_proc p
      where p.oid = to_regprocedure(spec.signature)
        and p.proowner = (select oid from pg_roles where rolname = current_user)
        and p.prosecdef = (spec.signature <> 'booking_interval_engine_v1.effective_minutes(uuid,integer)')
        and encode(sha256(convert_to(replace(p.prosrc, E'\r', ''), 'UTF8')), 'hex') = spec.fingerprint
    ) then
      raise exception 'Unexpected function: %', spec.signature;
    end if;
  end loop;
end;
$check$;

create schema booking_interval_engine_v1;
revoke all on schema booking_interval_engine_v1 from public, anon, authenticated, service_role;

-- Base supplied exclusively by the existing server-side lookup/verified context.
-- Private: never a business or interval chosen by the browser.
create function booking_interval_engine_v1.effective_minutes(
  requested_treatment_id uuid, original_minutes integer
) returns integer language sql stable strict security invoker set search_path = ''
as $step$
  select coalesce((
    select o.minutes::integer
    from booking_intervals_v1.business_policy p
    join booking_intervals_v1.treatment_override o on o.business_id = p.business_id
    where p.local_installation and p.enabled and o.treatment_id = $1
  ), $2)
  where $2 in (15,30,60)
$step$;
revoke all on function booking_interval_engine_v1.effective_minutes(uuid,integer)
  from public, anon, authenticated, service_role;

-- Only the authenticated, server-verified panel can read the resolved value.
create function public.get_admin_start_interval(requested_treatment_id uuid)
returns integer language plpgsql stable security definer set search_path = ''
as $admin$
begin
  if auth.uid() is null or public.is_admin(auth.uid()) is not true then
    raise exception using errcode = '42501', message = 'admin_required';
  end if;
  return (
    select booking_interval_engine_v1.effective_minutes(t.id, t.start_interval_minutes)
    from public.treatments t where t.id = requested_treatment_id and t.is_active
  );
end;
$admin$;
revoke all on function public.get_admin_start_interval(uuid) from public, anon, authenticated, service_role;
grant execute on function public.get_admin_start_interval(uuid) to authenticated;

create or replace function public.get_available_slots_for_selection(
  requested_treatment_id uuid,
  requested_combo_id uuid,
  requested_date date
)
returns table (starts_at timestamptz, ends_at timestamptz)
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  selected record;
begin
  perform public.expire_pending_bookings();
  select * into selected
  from public.resolve_booking_selection(requested_treatment_id, requested_combo_id, null);

  return query
  with config as (
    select timezone, minimum_notice_minutes, maximum_advance_days
    from public.business_settings where singleton
  ), windows as (
    select
      (requested_date + rule.start_time) at time zone cfg.timezone as window_start,
      (requested_date + rule.end_time) at time zone cfg.timezone as window_end
    from config cfg
    join public.availability_rules rule
      on rule.specialty_id = selected.specialty_id
      and rule.weekday = extract(dow from requested_date)::smallint and rule.is_active
    union all
    select exception.starts_at, exception.ends_at
    from public.availability_exceptions exception
    where exception.specialty_id = selected.specialty_id
      and exception.kind = 'open'
      and (exception.starts_at at time zone 'America/Argentina/Cordoba')::date = requested_date
  ), candidates as (
    select slot_start,
      slot_start + make_interval(mins => selected.duration_minutes + selected.buffer_minutes) as slot_end,
      availability_window.window_end
    from windows availability_window
    cross join lateral generate_series(
      availability_window.window_start,
      availability_window.window_end - make_interval(mins => selected.duration_minutes + selected.buffer_minutes),
      make_interval(mins => booking_interval_engine_v1.effective_minutes(selected.treatment_id, selected.start_interval_minutes))
    ) slot_start
  )
  select distinct candidate.slot_start, candidate.slot_end
  from candidates candidate cross join config cfg
  where candidate.slot_end <= candidate.window_end
    and candidate.slot_start >= now() + make_interval(mins => cfg.minimum_notice_minutes)
    and requested_date <= (now() at time zone cfg.timezone)::date + cfg.maximum_advance_days
    and not exists (
      select 1 from public.availability_exceptions exception
      where exception.specialty_id = selected.specialty_id and exception.kind = 'blocked'
        and tstzrange(exception.starts_at, exception.ends_at, '[)') && tstzrange(candidate.slot_start, candidate.slot_end, '[)')
    )
    and not exists (
      select 1 from public.bookings booking
      where booking.specialty_id = selected.specialty_id
        and booking.status in ('pending', 'awaiting_deposit', 'confirmed')
        and tstzrange(booking.starts_at, booking.ends_at, '[)') && tstzrange(candidate.slot_start, candidate.slot_end, '[)')
    )
  order by candidate.slot_start;
end;
$$;

create or replace function public.get_available_slots_for_selection_v2(
  requested_treatment_id uuid,
  requested_combo_id uuid,
  requested_date date,
  requested_extra_ids uuid[] default '{}'::uuid[]
)
returns table (starts_at timestamptz, ends_at timestamptz)
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  selected record;
begin
  perform public.expire_pending_bookings();
  select * into selected from public.resolve_booking_selection_v2(requested_treatment_id, requested_combo_id, null, requested_extra_ids);

  return query
  with config as (
    select timezone, minimum_notice_minutes, maximum_advance_days from public.business_settings where singleton
  ), windows as (
    select
      (requested_date + rule.start_time) at time zone cfg.timezone as window_start,
      (requested_date + rule.end_time) at time zone cfg.timezone as window_end
    from config cfg
    join public.availability_rules rule on rule.specialty_id = selected.specialty_id
      and rule.weekday = extract(dow from requested_date)::smallint and rule.is_active
    union all
    select exception.starts_at, exception.ends_at
    from public.availability_exceptions exception
    where exception.specialty_id = selected.specialty_id
      and exception.kind = 'open'
      and (exception.starts_at at time zone 'America/Argentina/Cordoba')::date = requested_date
  ), candidates as (
    select slot_start,
      slot_start + make_interval(mins => selected.duration_minutes + selected.buffer_minutes) as slot_end,
      availability_window.window_end
    from windows availability_window
    cross join lateral generate_series(
      availability_window.window_start,
      availability_window.window_end - make_interval(mins => selected.duration_minutes + selected.buffer_minutes),
      make_interval(mins => booking_interval_engine_v1.effective_minutes(selected.treatment_id, selected.start_interval_minutes))
    ) slot_start
  )
  select distinct candidate.slot_start, candidate.slot_end
  from candidates candidate cross join config cfg
  where candidate.slot_end <= candidate.window_end
    and candidate.slot_start >= now() + make_interval(mins => cfg.minimum_notice_minutes)
    and requested_date <= (now() at time zone cfg.timezone)::date + cfg.maximum_advance_days
    and not exists (
      select 1 from public.availability_exceptions exception
      where exception.specialty_id = selected.specialty_id and exception.kind = 'blocked'
        and tstzrange(exception.starts_at, exception.ends_at, '[)') && tstzrange(candidate.slot_start, candidate.slot_end, '[)')
    )
    and public.find_available_professional_for_booking(
        selected.treatment_id, candidate.slot_start, candidate.slot_end, null
      ) is not null
  order by candidate.slot_start;
end;
$$;

create or replace function public.get_admin_available_slots_for_selection(
  requested_treatment_id uuid,
  requested_combo_id uuid,
  requested_date date,
  requested_extra_ids uuid[] default '{}'::uuid[],
  requested_professional_id uuid default null
)
returns table (starts_at timestamptz, ends_at timestamptz)
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  selected record;
begin
  if not public.is_admin(auth.uid()) then
    raise exception using errcode = '42501', message = 'admin_required';
  end if;

  perform public.expire_pending_bookings();

  select *
  into selected
  from public.resolve_booking_selection_v2(
    requested_treatment_id,
    requested_combo_id,
    null,
    coalesce(requested_extra_ids, '{}'::uuid[])
  );

  return query
  with config as (
    select timezone, minimum_notice_minutes, maximum_advance_days
    from public.business_settings
    where singleton
  ), windows as (
    select
      (requested_date + rule.start_time) at time zone cfg.timezone as window_start,
      (requested_date + rule.end_time) at time zone cfg.timezone as window_end
    from config cfg
    join public.availability_rules rule
      on rule.specialty_id = selected.specialty_id
     and rule.weekday = extract(dow from requested_date)::smallint
     and rule.is_active
    union all
    select exception.starts_at, exception.ends_at
    from public.availability_exceptions exception
    where exception.specialty_id = selected.specialty_id
      and exception.kind = 'open'
      and (exception.starts_at at time zone 'America/Argentina/Cordoba')::date = requested_date
  ), candidates as (
    select
      slot_start,
      slot_start + make_interval(mins => selected.duration_minutes + selected.buffer_minutes) as slot_end,
      availability_window.window_end
    from windows availability_window
    cross join lateral generate_series(
      availability_window.window_start,
      availability_window.window_end - make_interval(mins => selected.duration_minutes + selected.buffer_minutes),
      make_interval(mins => booking_interval_engine_v1.effective_minutes(selected.treatment_id, selected.start_interval_minutes))
    ) slot_start
  )
  select distinct candidate.slot_start, candidate.slot_end
  from candidates candidate
  cross join config cfg
  where candidate.slot_end <= candidate.window_end
    and candidate.slot_start >= now() + make_interval(mins => cfg.minimum_notice_minutes)
    and requested_date <= (now() at time zone cfg.timezone)::date + cfg.maximum_advance_days
    and not exists (
      select 1
      from public.availability_exceptions exception
      where exception.specialty_id = selected.specialty_id
        and exception.kind = 'blocked'
        and tstzrange(exception.starts_at, exception.ends_at, '[)') && tstzrange(candidate.slot_start, candidate.slot_end, '[)')
    )
    and public.find_available_professional_for_booking(
      selected.treatment_id,
      candidate.slot_start,
      candidate.slot_end,
      requested_professional_id
    ) is not null
  order by candidate.slot_start;
end;
$$;

CREATE OR REPLACE FUNCTION public.get_available_slots_for_zone_order(payload text, signature text, requested_date date)
 RETURNS TABLE(starts_at timestamp with time zone, ends_at timestamp with time zone)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare q jsonb; t uuid; specialty uuid; occupied int; frequency int;
begin
  perform public.expire_pending_bookings();
  q:=private.verify_depilation_quote(payload,signature);
  t:=(q->'context'->>'treatmentId')::uuid;
  specialty:=(q->'context'->>'specialtyId')::uuid;
  occupied:=(q->'order'->>'durationMinutes')::int+(q->'context'->>'bufferMinutes')::int;
  frequency:=booking_interval_engine_v1.effective_minutes(t,(q->'context'->>'startIntervalMinutes')::int);
  return query with cfg as (
    select b.timezone,b.minimum_notice_minutes,b.maximum_advance_days from public.business_settings b where singleton
  ), windows as (
    select (requested_date+r.start_time) at time zone cfg.timezone as a,(requested_date+r.end_time) at time zone cfg.timezone as b
      from cfg join public.availability_rules r on r.specialty_id=specialty and r.weekday=extract(dow from requested_date)::smallint and r.is_active
    union all select e.starts_at,e.ends_at from public.availability_exceptions e cross join cfg
      where e.specialty_id=specialty and e.kind='open' and (e.starts_at at time zone cfg.timezone)::date=requested_date
  ), candidates as (
    select s,s+make_interval(mins=>occupied) as ending from windows w
    cross join lateral generate_series(w.a,w.b-make_interval(mins=>occupied),make_interval(mins=>frequency)) s
  )
  select distinct c.s,c.ending from candidates c cross join cfg
  where c.s>=now()+make_interval(mins=>cfg.minimum_notice_minutes)
    and requested_date<=(now() at time zone cfg.timezone)::date+cfg.maximum_advance_days
    and not exists(select 1 from public.availability_exceptions e where e.specialty_id=specialty and e.kind='blocked'
      and tstzrange(e.starts_at,e.ends_at,'[)')&&tstzrange(c.s,c.ending,'[)'))
    and public.find_available_professional_for_booking(t,c.s,c.ending,null) is not null
  order by c.s;
end $function$;

create or replace function public.get_available_slots_for_booking_order_v2(
  payload text,
  signature text,
  requested_date date
)
returns table(starts_at timestamptz, ends_at timestamptz)
language plpgsql
security definer
set search_path = ''
as $$
declare
  verified jsonb;
  selected_treatment_id uuid;
  selected_specialty_id uuid;
  occupied_minutes integer;
  interval_minutes integer;
  requires_professional boolean;
begin
  perform public.expire_pending_bookings();
  verified := private.verify_booking_order_quote_v2(payload, signature);
  selected_treatment_id := (verified->'context'->>'treatmentId')::uuid;
  selected_specialty_id := (verified->'context'->>'specialtyId')::uuid;
  occupied_minutes := (verified->'order'->>'durationMinutes')::integer
    + (verified->'context'->>'bufferMinutes')::integer;
  interval_minutes := booking_interval_engine_v1.effective_minutes(selected_treatment_id, (verified->'context'->>'startIntervalMinutes')::integer);
  requires_professional := (verified->'context'->>'requiresProfessionalAssignment')::boolean;

  if requested_date is null or not public.is_treatment_offered_on_date(selected_treatment_id, requested_date) then
    return;
  end if;

  return query
  with config as (
    select settings.timezone, settings.minimum_notice_minutes, settings.maximum_advance_days
    from public.business_settings settings where settings.singleton
  ), windows as (
    select
      (requested_date + rule.start_time) at time zone config.timezone as window_start,
      (requested_date + rule.end_time) at time zone config.timezone as window_end
    from config
    join public.availability_rules rule
      on rule.specialty_id = selected_specialty_id
      and rule.weekday = extract(dow from requested_date)::smallint
      and rule.is_active
    union all
    select exception.starts_at, exception.ends_at
    from public.availability_exceptions exception
    cross join config
    where exception.specialty_id = selected_specialty_id
      and exception.kind = 'open'
      and (exception.starts_at at time zone config.timezone)::date = requested_date
  ), candidates as (
    select
      candidate_start,
      candidate_start + make_interval(mins => occupied_minutes) as candidate_end
    from windows
    cross join lateral generate_series(
      windows.window_start,
      windows.window_end - make_interval(mins => occupied_minutes),
      make_interval(mins => interval_minutes)
    ) as candidate_start
  )
  select distinct candidates.candidate_start, candidates.candidate_end
  from candidates
  cross join config
  where candidates.candidate_start >= now() + make_interval(mins => config.minimum_notice_minutes)
    and requested_date <= (now() at time zone config.timezone)::date + config.maximum_advance_days
    and not exists (
      select 1 from public.availability_exceptions exception
      where exception.specialty_id = selected_specialty_id
        and exception.kind = 'blocked'
        and tstzrange(exception.starts_at, exception.ends_at, '[)')
          && tstzrange(candidates.candidate_start, candidates.candidate_end, '[)')
    )
    and (
      not requires_professional
      or public.find_available_professional_for_booking(
        selected_treatment_id, candidates.candidate_start, candidates.candidate_end, null
      ) is not null
    )
  order by candidates.candidate_start;
end;
$$;

create or replace function private.get_snapshot_slots(
  treatment_id uuid, specialty_id uuid, requested_date date, occupied_minutes integer,
  interval_minutes integer, preferred_id uuid default null,
  excluded_booking_id uuid default null, expires_at timestamptz default null
)
returns table(starts_at timestamptz, ends_at timestamptz)
language sql stable security definer set search_path = '' as $$
  with cfg as (select * from public.business_settings where singleton), windows as (
    select ($3 + r.start_time) at time zone cfg.timezone as start_at,
      ($3 + r.end_time) at time zone cfg.timezone as end_at
    from cfg join public.availability_rules r on r.specialty_id = $2
      and r.weekday = extract(dow from $3)::smallint and r.is_active
    union all
    select e.starts_at,e.ends_at from public.availability_exceptions e cross join cfg
    where e.specialty_id = $2 and e.kind = 'open'
      and e.starts_at < (($3 + 1)::timestamp at time zone cfg.timezone)
      and e.ends_at > ($3::timestamp at time zone cfg.timezone)
  ), candidates as (
    select slot_start, slot_start + make_interval(mins => $4) as slot_end
    from windows cross join lateral generate_series(start_at,
      end_at - make_interval(mins => $4),make_interval(mins => booking_interval_engine_v1.effective_minutes($1, $5))) slot_start
    where $4 > 0 and $5 in (15,30,60)
  )
  select distinct c.slot_start,c.slot_end from candidates c cross join cfg
  where (c.slot_start at time zone cfg.timezone)::date = $3
    and c.slot_start >= now() + make_interval(mins => cfg.minimum_notice_minutes)
    and $3 <= (now() at time zone cfg.timezone)::date + cfg.maximum_advance_days
    and ($8 is null or c.slot_end <= $8)
    and not exists (
      select 1 from public.availability_exceptions e where e.specialty_id = $2 and e.kind = 'blocked'
        and tstzrange(e.starts_at,e.ends_at,'[)') && tstzrange(c.slot_start,c.slot_end,'[)')
    )
    and private.find_booking_professional($1,c.slot_start,c.slot_end,$6,$7) is not null
  order by c.slot_start;
$$;

-- Abort atomically on unexpected bodies, permissions model or owner.
do $check$
declare
  spec record;
begin
  if to_regnamespace('booking_interval_engine_v1_retired') is not null then
    raise exception 'Previous engine rollback detected';
  end if;
  for spec in select * from (values
    ('public.get_available_slots_for_selection(uuid,uuid,date)', '145753628973a1aebb8019dfd481740fd3ba65e36f923d5d5a2389dd84cd1d5b'),
    ('public.get_available_slots_for_selection_v2(uuid,uuid,date,uuid[])', 'cd99787842662336d24c0573795120e4915c5aebe8eb86229790fede81916a69'),
    ('public.get_admin_available_slots_for_selection(uuid,uuid,date,uuid[],uuid)', '5648c0c9169a3eed800d4a31e4f8b1f0ff10468ef5468290a256750f54e67c84'),
    ('public.get_available_slots_for_zone_order(text,text,date)', 'a4fe42fe8f43998cdcd1dd14156731f1d4c397c9a1f64e0d36075916e0e5ef7f'),
    ('public.get_available_slots_for_booking_order_v2(text,text,date)', '8bebb0fd22c4b29e52af5ed4dc7cd840f36d45c6001d88df24b4225c690c22a1'),
    ('private.get_snapshot_slots(uuid,uuid,date,integer,integer,uuid,uuid,timestamptz)', '75cd3f6e4f9803e9b381ee834d2ea7928a1b2cba40484e2ca52c1a6c26caae5b'),
    ('booking_interval_engine_v1.effective_minutes(uuid,integer)', '6d2e571468eccee2f09522f91918b7d25e13b6cd5b3721ce299585ad0b17697a'),
    ('public.get_admin_start_interval(uuid)', '530acdaab3667aa1043f8025ade6f42c80fc77ba655e63d7cbef5dbf34ce5ca9')
  ) expected(signature, fingerprint)
  loop
    if not exists (
      select 1 from pg_proc p
      where p.oid = to_regprocedure(spec.signature)
        and p.proowner = (select oid from pg_roles where rolname = current_user)
        and p.prosecdef = (spec.signature <> 'booking_interval_engine_v1.effective_minutes(uuid,integer)')
        and encode(sha256(convert_to(replace(p.prosrc, E'\r', ''), 'UTF8')), 'hex') = spec.fingerprint
    ) then
      raise exception 'Unexpected function: %', spec.signature;
    end if;
  end loop;
end;
$check$;

commit;
