-- Continuation of the isolated H3 fixture, never a standalone production script.
insert into auth.users(id) values ('1a000000-0000-4000-8000-000000000001');
insert into public.profiles(user_id,full_name,role,is_active)
values('1a000000-0000-4000-8000-000000000001','Test recepción','manager',true);
insert into booking_intervals_v1.business_policy(business_id,local_installation,enabled)
values ('00000000-0000-4000-a000-000000000001',true,true);
insert into booking_intervals_v1.allowed_interval
select business_id,n from booking_intervals_v1.business_policy cross join generate_series(5,120,5) n;
insert into booking_intervals_v1.treatment_override
select business_id,'5a000000-0000-4000-8000-000000000002',5 from booking_intervals_v1.business_policy;
set constraints all immediate;

do $checks$
declare
  t uuid := '5a000000-0000-4000-8000-000000000002';
  d date := current_date+14;
  n integer;
  starts timestamptz[];
begin
  assert not has_function_privilege('anon','public.get_admin_start_interval(uuid)','execute');
  assert not has_function_privilege('authenticated','booking_interval_engine_v1.effective_minutes(uuid,integer)','execute');
  for n in select generate_series(5,120,5) loop
    update booking_intervals_v1.treatment_override set minutes=n where treatment_id=t;
    select array_agg(starts_at order by starts_at) into starts from public.get_available_slots(t,d);
    assert starts = array(select generate_series((d+time '09:00') at time zone 'America/Argentina/Cordoba',
      (d+time '17:30') at time zone 'America/Argentina/Cordoba', make_interval(mins=>n)));
    assert starts = array(select starts_at from public.get_available_slots_for_selection_v2(t,null,d,'{}') order by starts_at);
  end loop;
  update booking_intervals_v1.treatment_override set minutes=5 where treatment_id=t;
end;
$checks$;

set local role anon;
do $test$
declare
  t uuid := '5a000000-0000-4000-8000-000000000002';
  d date := current_date+14;
  s timestamptz := (d+time '09:05') at time zone 'America/Argentina/Cordoba';
  b record;
begin
  assert exists(select 1 from public.get_available_dates_for_selection_v2(t,null,d,d,'{}') where available_date=d);
  assert exists(select 1 from public.get_available_slots(t,d) where starts_at=s);
  begin
    perform public.create_booking_for_selection_v2(t,null,null,s+interval '1 minute',gen_random_uuid(),
      'Test página','3510000000',null,null,gen_random_uuid(),repeat('f',64),repeat('q',64),'{}');
    raise exception 'off grid accepted';
  exception when exclusion_violation then null; end;
  select * into strict b from public.create_booking_for_selection_v2(t,null,null,s,gen_random_uuid(),
    'Test página','3510000000',null,null,gen_random_uuid(),repeat('f',64),repeat('q',64),'{}');
  assert b.booking_id is not null;
  assert not exists(select 1 from public.get_available_slots(t,d) where starts_at=s);
end;
$test$;
reset role;
set local role authenticated;
do $test$
begin
  begin
    perform public.get_admin_start_interval('5a000000-0000-4000-8000-000000000002');
    raise exception 'non-admin accepted';
  exception when insufficient_privilege then null; end;
end;
$test$;
set local request.jwt.claim.sub='1a000000-0000-4000-8000-000000000001';
do $test$
declare
  t uuid := '5a000000-0000-4000-8000-000000000002';
  d date := current_date+14;
  s timestamptz := (d+time '09:35') at time zone 'America/Argentina/Cordoba';
  b record;
begin
  assert public.get_admin_start_interval(t)=5;
  assert exists(select 1 from public.get_admin_available_slots_for_selection(t,null,d,'{}',null) where starts_at=s);
  select * into strict b from public.create_admin_booking_for_selection(t,null,null,s,'confirmed',gen_random_uuid(),
    'Test panel','3510000001','','','','{}',null);
  assert b.booking_id is not null;
  assert (select count(*) from public.bookings where treatment_id=t and starts_at in (s,s-interval '30 minutes')
    and ends_at=starts_at+interval '30 minutes' and applied_price_snapshot_cents=100000
    and duration_snapshot_minutes=30 and professional_id='4a000000-0000-4000-8000-000000000001')=2;
  assert (select start_interval_minutes from public.treatments where id=t)=30;
end;
$test$;
reset role;
rollback;
\echo OK simple + manual + 24 steps + permissions
