-- Run on the isolated local database. Writes are rolled back.
\set ON_ERROR_STOP on
\echo 1..1
begin;

insert into public.treatment_categories(id,name,slug,short_description,icon_name,is_active)
values ('4d000000-0000-4000-8000-000000000001','QA publication','qa-publication','QA publication','UserFocus',true);
insert into public.specialties(id,name,slug,is_active)
values ('4d000000-0000-4000-8000-000000000002','QA publication','qa-publication',true);
insert into auth.users(id,aud,role,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data)
values ('4d000000-0000-4000-8000-000000000003','authenticated','authenticated','publication-transaction@example.invalid','',now(),'{}','{}');
insert into public.profiles(user_id,full_name,role,is_active)
values ('4d000000-0000-4000-8000-000000000003','QA publication','admin',true);

insert into public.treatments(
  id,category_id,specialty_id,name,slug,short_description,description,
  duration_minutes,price_cents,selection_mode,is_active,requires_professional_assignment,booking_config
)
select id,'4d000000-0000-4000-8000-000000000001','4d000000-0000-4000-8000-000000000002',
  name,slug,'Descripción de prueba','Tratamiento de prueba de publicación.',
  30,0,'closed_combo',false,false,config
from (values
  ('4d000000-0000-4000-8000-000000000004'::uuid,'QA configurable','qa-publication-configurable',
   '{"version":1,"mode":"closed_combos","optionsLabel":{"singular":"zona","plural":"zonas"},"selectionMode":"single","minSelections":0,"maxSelections":0,"allowLooseOptions":false,"allowCombos":true,"allowAddons":false,"priceRule":{"type":"combo_price"},"durationRule":{"type":"sum_of_options"}}'::jsonb),
  ('4d000000-0000-4000-8000-000000000005'::uuid,'QA histórico','qa-publication-legacy',null)
) fixtures(id,name,slug,config);

insert into public.treatment_options(id,treatment_id,name,price_cents,duration_minutes,is_active)
values ('4d000000-0000-4000-8000-000000000006','4d000000-0000-4000-8000-000000000004','Zona QA',100,25,true);
insert into public.treatment_option_combos(id,treatment_id,name,price_cents,duration_minutes,is_active)
values ('4d000000-0000-4000-8000-000000000007','4d000000-0000-4000-8000-000000000004','Combo QA',850000,35,true);
insert into public.treatment_option_combo_items(treatment_id,combo_id,option_id,role)
values ('4d000000-0000-4000-8000-000000000004','4d000000-0000-4000-8000-000000000007','4d000000-0000-4000-8000-000000000006','included');
update public.treatments set config_enabled=true where slug='qa-publication-configurable';

select set_config('request.jwt.claims','{"sub":"4d000000-0000-4000-8000-000000000003","role":"authenticated"}',true);
select set_config('request.jwt.claim.sub','4d000000-0000-4000-8000-000000000003',true);
set local role authenticated;

do $$
declare
  configured_id constant uuid := '4d000000-0000-4000-8000-000000000004';
  legacy_id constant uuid := '4d000000-0000-4000-8000-000000000005';
  combo_id constant uuid := '4d000000-0000-4000-8000-000000000007';
  current_version timestamptz;
begin
  -- The final combo might be paused after the configuration was enabled.
  update public.treatment_option_combos set is_active=false where id=combo_id;
  select updated_at into strict current_version from public.treatments where id=configured_id;
  begin
    perform public.save_admin_treatment(configured_id,'{"is_active":true}',array[]::uuid[],false,current_version);
    raise exception 'publication without available configured combos unexpectedly succeeded';
  exception when check_violation then
    if sqlerrm <> 'closed_combos_requires_active_combination' then raise; end if;
  end;
  if (select is_active from public.treatments where id=configured_id) then
    raise exception 'failed publication was not rolled back';
  end if;

  update public.treatment_option_combos set is_active=true where id=combo_id;
  perform public.save_admin_treatment(configured_id,'{"is_active":true}',array[]::uuid[],false,current_version);
  if not (select is_active from public.treatments where id=configured_id) then
    raise exception 'configured treatment was not published';
  end if;

  select updated_at into strict current_version from public.treatments where id=legacy_id;
  begin
    perform public.save_admin_treatment(legacy_id,'{"is_active":true}',array[]::uuid[],false,current_version);
    raise exception 'legacy publication without a legacy combo unexpectedly succeeded';
  exception when check_violation then
    if sqlerrm <> 'published_treatment_requires_active_combo' then raise; end if;
  end;
end;
$$;

reset role;
set local role anon;
do $$
begin
  if not exists (select 1 from public.treatment_option_combos where id='4d000000-0000-4000-8000-000000000007' and price_cents=850000 and duration_minutes=35) then
    raise exception 'anonymous visitor cannot read published combo';
  end if;
end;
$$;
reset role;
rollback;
\echo ok 1 - configured draft publication and legacy isolation
