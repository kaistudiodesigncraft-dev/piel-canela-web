-- Dedicated local preview only. Create the disposable Auth user first and pass its UUID as qa_user.
\set ON_ERROR_STOP on
begin;

insert into public.profiles(user_id,full_name,role,is_active)
values (:'qa_user'::uuid,'QA publicación','manager',true)
on conflict (user_id) do update set role='manager',is_active=true;

insert into public.treatment_categories(id,name,slug,short_description,icon_name,is_active)
values ('4e000000-0000-4000-8000-000000000001','QA publicación','qa-publication-browser','Fixture local','UserFocus',true);
insert into public.specialties(id,name,slug,is_active)
values ('4e000000-0000-4000-8000-000000000002','QA publicación','qa-publication-browser',true);
insert into public.professionals(id,specialty_id,full_name,public_name,is_active)
values ('4e000000-0000-4000-8000-000000000003','4e000000-0000-4000-8000-000000000002','QA profesional','QA profesional',true);
insert into public.professional_specialties(professional_id,specialty_id)
values ('4e000000-0000-4000-8000-000000000003','4e000000-0000-4000-8000-000000000002')
on conflict do nothing;
insert into public.availability_rules(specialty_id,weekday,start_time,end_time,is_active)
select '4e000000-0000-4000-8000-000000000002', day, '09:00', '17:00', true
from generate_series(1,5) day;

insert into public.treatments(
  id,category_id,specialty_id,professional_id,name,slug,short_description,description,
  duration_minutes,buffer_minutes,start_interval_minutes,price_cents,selection_mode,
  is_active,requires_professional_assignment,booking_config
) values (
  '4e000000-0000-4000-8000-000000000004','4e000000-0000-4000-8000-000000000001',
  '4e000000-0000-4000-8000-000000000002','4e000000-0000-4000-8000-000000000003',
  'QA HIFU configurable','qa-publication-browser','Descripción de prueba',
  'Tratamiento local para probar publicación y vista previa.',30,0,30,0,'closed_combo',
  false,true,
  '{"version":1,"mode":"closed_combos","optionsLabel":{"singular":"combo","plural":"combos"},"selectionMode":"single","minSelections":0,"maxSelections":0,"allowLooseOptions":false,"allowCombos":true,"allowAddons":false,"priceRule":{"type":"combo_price"},"durationRule":{"type":"sum_of_options"}}'
);
insert into public.treatment_professionals(treatment_id,professional_id,is_active)
values ('4e000000-0000-4000-8000-000000000004','4e000000-0000-4000-8000-000000000003',true);
insert into public.treatment_options(id,treatment_id,name,price_cents,duration_minutes,is_active)
values ('4e000000-0000-4000-8000-000000000005','4e000000-0000-4000-8000-000000000004','Rostro QA',100,25,true);
insert into public.treatment_option_combos(id,treatment_id,name,price_cents,duration_minutes,is_active)
values ('4e000000-0000-4000-8000-000000000006','4e000000-0000-4000-8000-000000000004','Combo facial QA',7500000,35,true);
insert into public.treatment_option_combo_items(treatment_id,combo_id,option_id,role)
values ('4e000000-0000-4000-8000-000000000004','4e000000-0000-4000-8000-000000000006','4e000000-0000-4000-8000-000000000005','included');
update public.treatments set config_enabled=true where id='4e000000-0000-4000-8000-000000000004';

commit;
