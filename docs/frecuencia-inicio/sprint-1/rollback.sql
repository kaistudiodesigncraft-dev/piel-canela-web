-- Sólo para Sprint 1 ya confirmado, antes de integraciones o cargas.
-- Reversión funcional: retirar el esquema vacío sin destruir objetos.
-- En un ensayo aún sin COMMIT basta con ROLLBACK en lugar de COMMIT.
begin;
set local lock_timeout = '2s';
set local statement_timeout = '10s';
set local search_path = pg_catalog;

lock table booking_intervals_v1.business_policy,
           booking_intervals_v1.allowed_interval,
           booking_intervals_v1.treatment_override in access exclusive mode;

do $guard$
declare
  target oid := 'booking_intervals_v1'::regnamespace;
begin
  if to_regnamespace('booking_intervals_v1_retired') is not null
     or exists (select 1 from booking_intervals_v1.business_policy)
     or exists (select 1 from booking_intervals_v1.allowed_interval)
     or exists (select 1 from booking_intervals_v1.treatment_override)
     or exists (select 1 from pg_proc where pronamespace = target)
     or (select count(*) from pg_class where relnamespace = target and relkind <> 'i') <> 3
     or exists (
       select 1 from pg_depend d
       join pg_class r on r.oid = d.refobjid and d.refclassid = 'pg_class'::regclass
       where r.relnamespace = target and d.deptype = 'n'
         and not (
           d.classid = 'pg_constraint'::regclass and exists (
             select 1 from pg_constraint k
             where k.oid = d.objid and k.connamespace = target
               and k.conrelid in ('booking_intervals_v1.business_policy'::regclass,
                                  'booking_intervals_v1.allowed_interval'::regclass,
                                  'booking_intervals_v1.treatment_override'::regclass)
           )
         )
     ) then
    raise exception 'No corresponde al Sprint 1 vacío y aislado. Cancelar y revisar.';
  end if;
end;
$guard$;

alter schema booking_intervals_v1 rename to booking_intervals_v1_retired;
commit;
