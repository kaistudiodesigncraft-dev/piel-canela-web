-- Solo lectura. Usar el mismo rol y zona UTC para comparar ambas lecturas.
select now() as utc, 'intervalos' as objeto, count(*) as filas,
       encode(sha256(convert_to(string_agg(id::text||':'||start_interval_minutes::text,',' order by id),'UTF8')),'hex') as sha256
from public.treatments
union all
select now(), 'treatments', count(*),
       encode(sha256(convert_to(coalesce(string_agg(to_jsonb(r)::text,E'\n' order by to_jsonb(r)::text collate "C"),''),'UTF8')),'hex')
from public.treatments r
union all
select now(), 'bookings', count(*),
       encode(sha256(convert_to(coalesce(string_agg(to_jsonb(r)::text,E'\n' order by to_jsonb(r)::text collate "C"),''),'UTF8')),'hex')
from public.bookings r
union all
select now(), 'availability_rules', count(*),
       encode(sha256(convert_to(coalesce(string_agg(to_jsonb(r)::text,E'\n' order by to_jsonb(r)::text collate "C"),''),'UTF8')),'hex')
from public.availability_rules r
union all
select now(), 'availability_exceptions', count(*),
       encode(sha256(convert_to(coalesce(string_agg(to_jsonb(r)::text,E'\n' order by to_jsonb(r)::text collate "C"),''),'UTF8')),'hex')
from public.availability_exceptions r
union all
select now(), 'professional_availability_rules', count(*),
       encode(sha256(convert_to(coalesce(string_agg(to_jsonb(r)::text,E'\n' order by to_jsonb(r)::text collate "C"),''),'UTF8')),'hex')
from public.professional_availability_rules r
union all
select now(), 'professional_availability_exceptions', count(*),
       encode(sha256(convert_to(coalesce(string_agg(to_jsonb(r)::text,E'\n' order by to_jsonb(r)::text collate "C"),''),'UTF8')),'hex')
from public.professional_availability_exceptions r
union all
select now(), 'treatment_professionals', count(*),
       encode(sha256(convert_to(coalesce(string_agg(to_jsonb(r)::text,E'\n' order by to_jsonb(r)::text collate "C"),''),'UTF8')),'hex')
from public.treatment_professionals r
union all
select now(), 'business_settings', count(*),
       encode(sha256(convert_to(coalesce(string_agg(to_jsonb(r)::text,E'\n' order by to_jsonb(r)::text collate "C"),''),'UTF8')),'hex')
from public.business_settings r;
