-- Local only: continue the H3 synthetic transaction, discard every fixture.
insert into auth.users(id) values ('1a000000-0000-4000-8000-000000000001');
insert into public.profiles(user_id,full_name,role,is_active)
values ('1a000000-0000-4000-8000-000000000001','Recepción local','manager',true);
do $priv$
declare r regprocedure;
begin
  assert current_setting('plpgsql.check_asserts')='on';
  for r in select oid::regprocedure from pg_proc where pronamespace='public'::regnamespace
    and proname in ('admin_interval_settings','save_admin_interval_settings','save_treatment_with_interval')
  loop
    assert has_function_privilege('authenticated',r,'execute');
    assert not has_function_privilege('anon',r,'execute');
    assert not has_function_privilege('service_role',r,'execute');
  end loop;
end;
$priv$;
set local role authenticated;
do $deny$
begin
  begin
    perform public.admin_interval_settings(null);
    raise exception 'unauthorized access';
  exception when insufficient_privilege then null; end;
  begin
    perform public.save_admin_interval_settings(true,array[5],5,'bad');
    raise exception 'unauthorized save';
  exception when insufficient_privilege then null; end;
  begin
    perform public.save_treatment_with_interval(null,null,null,false,null,5,'bad');
    raise exception 'unauthorized assignment';
  exception when insufficient_privilege then null; end;
end;
$deny$;
set local request.jwt.claim.sub='1a000000-0000-4000-8000-000000000001';
do $test$
declare
  t uuid := '5a000000-0000-4000-8000-000000000002';
  prof uuid[] := array['4a000000-0000-4000-8000-000000000001']::uuid[];
  stamp timestamptz;
  settings jsonb;
  oldversion text;
begin
  settings:=public.admin_interval_settings(null);
  assert settings->>'enabled'='false';
  oldversion:=settings->>'version';
  settings:=public.save_admin_interval_settings(true,array[5,10,120],10,oldversion);
  assert settings->>'suggested'='10' and public.get_admin_start_interval(t)=30;
  begin
    perform public.save_admin_interval_settings(false,array[5,10],5,oldversion);
    raise exception 'stale version accepted';
  exception when sqlstate 'PT409' then null; end;
  begin
    perform public.save_admin_interval_settings(false,array[5,7],5,settings->>'version');
    raise exception 'invalid step accepted';
  exception when invalid_parameter_value then null; end;
  select updated_at into strict stamp from public.treatments where id=t;
  perform public.save_treatment_with_interval(t,'{"start_interval_minutes":60}',prof,false,stamp,5,
    public.admin_interval_settings(t)->>'version');
  assert public.get_admin_start_interval(t)=5;
  assert (select start_interval_minutes from public.treatments where id=t)=30;
  settings:=public.admin_interval_settings(null);
  assert settings->'assignments'->0->>'id'=t::text;
  begin
    perform public.save_admin_interval_settings(true,array[10],10,settings->>'version');
    raise exception 'used interval removed';
  exception when check_violation then assert sqlerrm='interval_in_use'; end;
  begin
    perform public.save_treatment_with_interval(t,'{}',prof,false,stamp,10,oldversion);
    raise exception 'stale assignment accepted';
  exception when sqlstate 'PT409' then null; end;
  settings:=public.save_admin_interval_settings(false,array[5,10],10,settings->>'version');
  assert public.get_admin_start_interval(t)=30;
  settings:=public.save_admin_interval_settings(true,array[5,10],10,settings->>'version');
  assert public.get_admin_start_interval(t)=5;
  select updated_at into strict stamp from public.treatments where id=t;
  perform public.save_treatment_with_interval(t,'{}',prof,false,stamp,null,public.admin_interval_settings(t)->>'version');
  assert public.get_admin_start_interval(t)=30;
  assert public.admin_interval_settings(null)->'used'='[]'::jsonb;
end;
$test$;
reset role;
do $audit$
begin
  assert (select count(*) from public.audit_log where table_name='booking_interval_assignment')=2;
  assert (select count(*) from public.audit_log where table_name='booking_interval_policy')=3;
end;
$audit$;
rollback;
\echo OK S3 permissions + settings + stale writes + pause + restore + audit
