-- Solo lectura. Antes: sin filas. Después: 3 tablas de v1. Retiro: 3 de v1_retired.
select n.nspname, c.relname, c.relrowsecurity as rls,
       (select count(*) from pg_catalog.pg_policy p where p.polrelid=c.oid) as politicas,
       exists (
         select 1 from (values ('anon'),('authenticated'),('service_role')) roles(nombre)
         where pg_catalog.has_schema_privilege(roles.nombre, n.oid, 'USAGE, CREATE')
            or pg_catalog.has_table_privilege(roles.nombre, c.oid,
              'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER')
       ) as acceso_directo
from pg_catalog.pg_class c join pg_catalog.pg_namespace n on n.oid=c.relnamespace
where n.nspname in ('booking_intervals_v1','booking_intervals_v1_retired')
  and c.relkind='r'
order by 1,2;
