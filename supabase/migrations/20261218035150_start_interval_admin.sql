-- REVIEW ONLY. Requires the S1 store and S2 engine. No activation or data backfill.
begin;
set local lock_timeout = '2s';
set local statement_timeout = '15s';
set local search_path = pg_catalog;
do $check$
begin
  if to_regprocedure('booking_interval_engine_v1.effective_minutes(uuid,integer)') is null
    or to_regnamespace('booking_interval_admin_retired') is not null then
    raise exception 'interval_engine_not_ready';
  end if;
end;
$check$;

-- Never accept a business identifier from the browser. This installation is single-business.
create function public.admin_interval_settings(target_id uuid)
returns jsonb language plpgsql security definer set search_path = '' as $read$
declare
  policy booking_intervals_v1.business_policy%rowtype;
  allowed integer[];
  used integer[];
  assignment integer;
  result jsonb;
begin
  if auth.uid() is null or public.is_admin(auth.uid()) is not true then
    raise exception using errcode='42501', message='admin_required';
  end if;
  select * into policy from booking_intervals_v1.business_policy where local_installation;
  select array_agg(minutes order by minutes) into allowed
    from booking_intervals_v1.allowed_interval where business_id=policy.business_id;
  select array_agg(distinct minutes order by minutes),
         max(minutes) filter (where treatment_id=target_id)
    into used, assignment
    from booking_intervals_v1.treatment_override where business_id=policy.business_id;
  result := jsonb_build_object(
    'enabled',coalesce(policy.enabled,false),
    'allowed',coalesce(allowed,array[5,10,15,20,30,45,60]),
    'suggested',coalesce(policy.suggested_minutes,30),
    'used',coalesce(used,'{}'::integer[]),
    'override',assignment,
    'assignments',case when target_id is null then coalesce((
      select jsonb_agg(jsonb_build_object('id',o.treatment_id,'minutes',o.minutes,'name',t.name)
                       order by o.treatment_id)
      from booking_intervals_v1.treatment_override o
      left join public.treatments t on t.id=o.treatment_id
      where o.business_id=policy.business_id
    ),'[]'::jsonb) else '[]'::jsonb end
  );
  return result || jsonb_build_object('version',md5(result::text));
end;
$read$;

create function public.save_admin_interval_settings(
  enable_custom boolean, permitted integer[], suggestion integer, expected_version text
) returns jsonb language plpgsql security definer set search_path = '' as $save$
declare
  business uuid;
  previous jsonb;
  saved jsonb;
begin
  if auth.uid() is null or public.is_admin(auth.uid()) is not true then
    raise exception using errcode='42501', message='admin_required';
  end if;
  if enable_custom is null or permitted is null or array_ndims(permitted) is distinct from 1
    or cardinality(permitted) not between 1 and 24
    or suggestion is null or not (suggestion=any(permitted))
    or exists(select 1 from unnest(permitted) m where m is null or m not between 5 and 120 or m%5<>0)
    or (select count(distinct m) from unnest(permitted) m)<>cardinality(permitted)
  then raise exception using errcode='22023',message='invalid_interval'; end if;
  perform pg_advisory_xact_lock(hashtextextended('booking-interval-policy:local',0));
  previous := public.admin_interval_settings(null);
  if (previous->>'version') is distinct from expected_version then
    raise exception using errcode='PT409',message='interval_version_conflict';
  end if;
  select business_id into business from booking_intervals_v1.business_policy where local_installation for update;
  if exists(select 1 from booking_intervals_v1.treatment_override
            where business_id=business and not (minutes=any(permitted))) then
    raise exception using errcode='23514',message='interval_in_use';
  end if;
  if business is null then
    business := gen_random_uuid();
    insert into booking_intervals_v1.business_policy(business_id,local_installation,enabled,suggested_minutes)
      values(business,true,enable_custom,suggestion);
  end if;
  insert into booking_intervals_v1.allowed_interval(business_id,minutes)
    select business,m from unnest(permitted) m on conflict do nothing;
  update booking_intervals_v1.business_policy set enabled=enable_custom,suggested_minutes=suggestion
    where business_id=business;
  -- Only deselected, unused interval choices in the new configuration.
  delete from booking_intervals_v1.allowed_interval
    where business_id=business and not (minutes=any(permitted));
  saved := public.admin_interval_settings(null);
  insert into public.audit_log(actor_id,table_name,record_id,action,old_data,new_data)
    values(auth.uid(),'booking_interval_policy',business,'update',previous-'assignments',saved-'assignments');
  return saved;
end;
$save$;

-- Only on explicit submission of the existing treatment form. The original
-- catalog RPC remains the sole writer of the original treatment fields.
create function public.save_treatment_with_interval(
  requested_treatment_id uuid, requested_values jsonb, requested_professional_ids uuid[],
  requested_is_new boolean, expected_updated_at timestamptz,
  selected_minutes integer, expected_version text
) returns uuid language plpgsql security definer set search_path = '' as $assign$
declare
  business uuid;
  settings jsonb;
  original integer;
  saved_id uuid;
begin
  if auth.uid() is null or public.is_admin(auth.uid()) is not true then
    raise exception using errcode='42501',message='admin_required';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('booking-interval-policy:local',0));
  select business_id into business from booking_intervals_v1.business_policy
    where local_installation and enabled;
  settings := public.admin_interval_settings(case when requested_is_new then null else requested_treatment_id end);
  if business is null or (settings->>'version') is distinct from expected_version then
    raise exception using errcode='PT409',message='interval_version_conflict';
  end if;
  if selected_minutes is not null and not exists(
    select 1 from booking_intervals_v1.allowed_interval where business_id=business and minutes=selected_minutes
  ) then raise exception using errcode='22023',message='invalid_interval'; end if;
  if requested_is_new then
    original := 30;
    if selected_minutes is null or exists(select 1 from booking_intervals_v1.treatment_override
      where business_id=business and treatment_id=requested_treatment_id) then
      raise exception using errcode='22023',message='invalid_interval';
    end if;
  else
    select start_interval_minutes into original from public.treatments where id=requested_treatment_id;
    if original is null then raise exception using errcode='P0002',message='treatment_not_found'; end if;
  end if;
  saved_id := public.save_admin_treatment(requested_treatment_id,
    jsonb_set(requested_values,'{start_interval_minutes}',to_jsonb(original)),
    requested_professional_ids,requested_is_new,expected_updated_at);
  if saved_id is null or saved_id is distinct from requested_treatment_id then
    raise exception 'treatment_save_failed';
  end if;
  if (settings->>'override')::integer is distinct from selected_minutes then
    if selected_minutes is null then
      delete from booking_intervals_v1.treatment_override
        where business_id=business and treatment_id=saved_id;
    else
      insert into booking_intervals_v1.treatment_override(business_id,treatment_id,minutes)
        values(business,saved_id,selected_minutes)
        on conflict(business_id,treatment_id) do update set minutes=excluded.minutes;
    end if;
    insert into public.audit_log(actor_id,table_name,record_id,action,old_data,new_data)
      values(auth.uid(),'booking_interval_assignment',saved_id,'update',
        jsonb_build_object('minutes',settings->'override'),jsonb_build_object('minutes',selected_minutes));
  end if;
  return saved_id;
end;
$assign$;

revoke all on function public.admin_interval_settings(uuid) from public, anon, authenticated, service_role;
grant execute on function public.admin_interval_settings(uuid) to authenticated;
revoke all on function public.save_admin_interval_settings(boolean,integer[],integer,text) from public, anon, authenticated, service_role;
grant execute on function public.save_admin_interval_settings(boolean,integer[],integer,text) to authenticated;
revoke all on function public.save_treatment_with_interval(uuid,jsonb,uuid[],boolean,timestamptz,integer,text) from public, anon, authenticated, service_role;
grant execute on function public.save_treatment_with_interval(uuid,jsonb,uuid[],boolean,timestamptz,integer,text) to authenticated;
commit;
