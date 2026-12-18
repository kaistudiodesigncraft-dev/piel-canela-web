-- Documento para revisión. NO está en la cola de migraciones.
-- Sprint 1: estructura privada vacía, sin permisos para el panel ni la web.
begin;
set local lock_timeout = '2s';
set local statement_timeout = '10s';
set local search_path = pg_catalog;

-- No reutilizar ni mezclar un esquema preexistente.
do $preflight$
begin
  if to_regnamespace('booking_intervals_v1_retired') is not null then
    raise exception 'Existe una reversión anterior. Revisar antes de continuar.';
  end if;
end;
$preflight$;

create schema booking_intervals_v1;
revoke all on schema booking_intervals_v1 from public, anon, authenticated, service_role;

-- Cada negocio tiene una lista propia. El mínimo es MIN(minutes) de su lista.
-- Sólo un negocio podrá vincularse a esta instalación mononegocio.
create table booking_intervals_v1.business_policy (
  business_id uuid primary key,
  local_installation boolean not null default false,
  enabled boolean not null default false,
  suggested_minutes smallint not null default 30
    check (suggested_minutes between 5 and 120 and suggested_minutes % 5 = 0)
);
create unique index one_local_business
  on booking_intervals_v1.business_policy (local_installation)
  where local_installation;

create table booking_intervals_v1.allowed_interval (
  business_id uuid not null references booking_intervals_v1.business_policy (business_id),
  minutes smallint not null check (minutes between 5 and 120 and minutes % 5 = 0),
  primary key (business_id, minutes)
);

-- Se podrá registrar la política y luego sus valores en una sola transacción.
-- Al confirmar, la lista debe contener la sugerencia para altas nuevas.
alter table booking_intervals_v1.business_policy
  add constraint suggestion_is_allowed
  foreign key (business_id, suggested_minutes)
  references booking_intervals_v1.allowed_interval (business_id, minutes)
  deferrable initially deferred;

-- No instalar FK, triggers ni bloqueos DDL en public.treatments.
-- La futura escritura controlada verificará propiedad y existencia del UUID.
create table booking_intervals_v1.treatment_override (
  business_id uuid not null,
  treatment_id uuid not null,
  minutes smallint not null,
  primary key (business_id, treatment_id),
  foreign key (business_id, minutes)
    references booking_intervals_v1.allowed_interval (business_id, minutes)
);
create index assigned_intervals
  on booking_intervals_v1.treatment_override (business_id, minutes);

alter table booking_intervals_v1.business_policy enable row level security;
alter table booking_intervals_v1.allowed_interval enable row level security;
alter table booking_intervals_v1.treatment_override enable row level security;
revoke all on all tables in schema booking_intervals_v1
  from public, anon, authenticated, service_role;
commit;
