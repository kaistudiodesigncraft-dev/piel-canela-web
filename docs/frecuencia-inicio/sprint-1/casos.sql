-- Only synthetic configuration, discarded at the end.
begin;
set local search_path = booking_intervals_v1, pg_catalog;
do $test$
declare
  a uuid := gen_random_uuid();
  b uuid := gen_random_uuid();
  t uuid := gen_random_uuid();
  n smallint;
begin
  insert into business_policy(business_id,local_installation) values(a,true),(b,false);
  insert into allowed_interval values (a,5),(a,30),(a,120),(b,30);
  set constraints all immediate;
  assert not (select enabled from business_policy where business_id=a);
  insert into treatment_override values (a,t,5);
  foreach n in array array[0,7,125] loop
    begin
      insert into allowed_interval values(a,n);
      raise exception 'invalid step accepted';
    exception when check_violation then null; end;
  end loop;
  begin
    insert into business_policy(business_id,local_installation) values(gen_random_uuid(),true);
    raise exception 'second business';
  exception when unique_violation then null; end;
  begin
    insert into treatment_override values(a,t,120);
    raise exception 'duplicate override';
  exception when unique_violation then null; end;
  begin
    insert into treatment_override values(b,t,5);
    raise exception 'cross-business step';
  exception when foreign_key_violation then null; end;
  begin
    update business_policy set suggested_minutes=25 where business_id=a;
    raise exception 'unlisted suggestion';
  exception when foreign_key_violation then null; end;
  begin
    update allowed_interval set minutes=10 where business_id=a and minutes=5;
    raise exception 'assigned step removed';
  exception when foreign_key_violation then null; end;
end;
$test$;
rollback;
select 'OK: synthetic policies and overrides';
