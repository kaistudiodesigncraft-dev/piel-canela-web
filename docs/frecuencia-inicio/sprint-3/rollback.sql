-- Retire only the panel endpoints. All assignments, audit entries and S2 behavior survive.
-- Roll back the UI first. Do not retire the S2 engine if active assignments exist.
begin;
set local lock_timeout = '2s';
set local statement_timeout = '15s';
create schema booking_interval_admin_retired;
revoke all on schema booking_interval_admin_retired from public, anon, authenticated, service_role;
revoke all on function public.admin_interval_settings(uuid) from public, anon, authenticated, service_role;
alter function public.admin_interval_settings(uuid) set schema booking_interval_admin_retired;
revoke all on function public.save_admin_interval_settings(boolean,integer[],integer,text) from public, anon, authenticated, service_role;
alter function public.save_admin_interval_settings(boolean,integer[],integer,text) set schema booking_interval_admin_retired;
revoke all on function public.save_treatment_with_interval(uuid,jsonb,uuid[],boolean,timestamptz,integer,text) from public, anon, authenticated, service_role;
alter function public.save_treatment_with_interval(uuid,jsonb,uuid[],boolean,timestamptz,integer,text) set schema booking_interval_admin_retired;
commit;
