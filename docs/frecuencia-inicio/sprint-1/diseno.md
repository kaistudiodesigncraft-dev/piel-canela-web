# Intervalos de inicio · Sprint 1

**Estado: propuesta para aprobar.** Sin instalación, sin cambios de código operativo. La mejora define cada cuántos minutos se ofrece un inicio dentro de una franja. No cambia la duración, la preparación, los días semanales/mensuales, los horarios de trabajo ni las reservas.

## Lo que verá la administradora cuando se complete la integración

**Configuración → Agenda → Intervalos de inicio**

| Control | Ejemplo de configuración, no aplicado |
|---|---|
| Permitir intervalos personalizados | Apagado inicialmente |
| Intervalos disponibles | 5, 10, 15, 20, 30, 45 y 60 min. Agregar otro de 5 a 120 en pasos de 5 |
| Mínimo permitido | 5 min, calculado a partir de la menor opción marcada |
| Sugerencia para tratamientos nuevos | 30 min, siempre entre los valores habilitados |
| Guardar configuración | «No cambia los tratamientos ya cargados» |

La lista determina el mínimo: para subirlo a 10, se desmarca 5. Si un intervalo ya se usa como sugerencia o asignación, se bloquea su retiro y se explica dónde se usa. No se reemplazan valores automáticamente.

**Catálogo → Editar tratamiento → Agenda y precio**

- «Inicio de turnos»: conservar el intervalo actual (ej. 15 min) o elegir uno personalizado. Mostrar ambos valores cuando difieran. Sin selección explícita no se guarda una asignación.
- Ejemplo al elegir 10 min: «Si abrís a las 17:00, los turnos podrían empezar a las 17:00, 17:10, 17:20… Sólo se muestran los que entran completos». Vista de ejemplo, no una promesa de disponibilidad.
- «Volver al intervalo original» con confirmación y efecto sólo para nuevas búsquedas. La sugerencia del negocio nunca se usa para recalcular tratamientos existentes.
- En un hueco de 10:05 a 10:35 de una franja iniciada a las 10:00, un servicio de 30 minutos sin preparación entra con paso de 5, pero no con 15. Si el hueco dura 25 minutos, no entra con ninguno. La mejora no abre días ni soluciona por sí sola el martes 22.

## Verificación de producción · 17/12/2026, 21:36 UTC

Tres consultas de lectura: catálogo y restricciones, huellas agregadas, UUID e intervalo con extracto de la función. Sin llamar a funciones operativas de reserva.

- 23 de 23 tratamientos a 15 min. Predeterminado de columna 30. CHECK real: `start_interval_minutes = ANY (ARRAY[15,30,60])`.
- `private.get_snapshot_slots`: `make_interval(mins => greatest($5,15))` y `where $4 > 0 and $5 in (15,30,60)`. No bastaría cambiar el desplegable. Pasar 5 directamente al motor actual podría dejar la búsqueda sin resultados.
- 61 reservas, 89 reglas de disponibilidad, 10 excepciones, 30 vínculos profesionales, 0 reglas y 0 excepciones de disponibilidad individuales, 1 configuración de negocio. No hay columna business_id ni tenant_id en treatments ni tablas public.tenants o public.businesses. No se halló ninguno de los dos nombres de esquema propuestos.
- [Control reproducible](control.sql). Copia fuera de Git: `backups/frecuencia-s1/20261217-213628Z/`, intervalos.txt y control.tsv. SHA-256 de los 23 pares UUID:minutos ordenados y unidos por coma: `462c21bb14890f5fa4211cf4fe7df3b3481dc25abd4b1cc796064f545ee7a183` (coincide con origen). Las huellas no restauran filas. No se exportaron datos personales ni se hizo un respaldo integral.

### Puntos a integrar antes de activar

- Selector: src/components/admin/TreatmentEditor.tsx:141,355. Validación: src/app/admin/catalogo/actions.ts:32. Tipos y lectura: src/domain/treatment.ts:114 y src/lib/supabase/public-catalog.ts:111,536. Diagnóstico: src/app/admin/diagnose-availability.ts:98.
- SQL histórico: supabase/migrations/20260824001000_weekly_availability_editor.sql:23 y 20260930000100_booking_integrity.sql:103. No editar migraciones previas.
- Funciones relacionadas encontradas por referencia en producción (no necesariamente todas requieren cambios): private.get_snapshot_slots, private.restore_admin_audit_record; en public: get_admin_available_slots_for_selection, get_available_slots_for_booking_order_v2, get_available_slots_for_package, get_available_slots_for_reschedule, get_available_slots_for_selection, get_available_slots_for_selection_v2, get_available_slots_for_service_package, get_available_slots_for_zone_order, get_booking_order_context_v2, get_depilation_order_context, resolve_booking_selection, resolve_booking_selection_v2 y save_admin_treatment.

## Diseño de datos

[Propuesta SQL](propuesta.sql) fuera de la cola activa. Tres tablas privadas, vacías y con RLS sin políticas de acceso directo. Ninguna escritura, índice, FK o trigger sobre objetos actuales. No se crean cuentas, roles, permisos de API ni funciones públicas.

- business_policy: UUID del negocio, interruptor apagado, sugerencia y vínculo a esta instalación. Como máximo una política local. allowed_interval: lista única y validada por negocio. La sugerencia debe pertenecer a la lista al confirmar la transacción.
- treatment_override: una asignación explícita por par negocio/tratamiento, sólo a un intervalo permitido de ese negocio. Sin FK al catálogo actual para no interferir con su ciclo de vida. No existe escritor en este sprint.
- Resolución futura: leer el tratamiento por UUID desde el servidor. Sin negocio local habilitado o sin asignación, devolver su valor original sin redondear. En caso contrario usar la asignación. Nunca propagar una sugerencia ni escribir un valor nuevo en la columna histórica. Si el servicio desaparece, ignorar la asignación sin recrearlo.
- Antes de habilitar escrituras, validar tratamiento vigente, pertenencia, rol y permisos desde servidor en una transacción y auditar cambios. La clave de negocio prepara el modelo; no constituye aislamiento multitenant. Para compartir base hace falta además vincular negocios, usuarios y tratamientos de forma verificable y probar acceso cruzado denegado. No confiar en un business_id del navegador.

## Validación y reversión

1. Tras aprobación, crear la migración versionada con la CLI y ensayar sólo en local aislado. Usar [control](control.sql) y [comprobación de esquema](comprobar-esquema.sql) antes y después. Cancelar ante diferencias no explicadas. El primer ensayo sustituye el COMMIT por ROLLBACK para comprobar la vuelta exacta.
2. Segundo ensayo local: confirmar, comprobar tres tablas vacías, RLS activo, cero políticas y sin acceso directo de los roles de la app. Probar con datos sintéticos en transacciones descartables: límites 5 y 120, rechazo de 0, 7 y 125, sugerencia ausente, duplicados, cruce de negocios, dos negocios locales y retiro de valor asignado. Validar la FK diferida al confirmar o forzando restricciones inmediatas.
3. [Rollback posterior a la confirmación](rollback.sql): sólo para Sprint 1 vacío, sin integraciones. Retira el esquema con otro nombre sin destruirlo. No equivale a borrar objetos ni a deshacer el historial. Suspender si ya hay datos, dependencias o integraciones posteriores; los consumidores externos por nombre no se detectan sólo con pg_depend. No repetir la migración después de retirarla.
4. Sprint 2: motor nuevo con la misma regla de inicio al consultar, diagnosticar y confirmar, incluidas reprogramaciones, turnos manuales, HIFU, Depilación y paquetes. Conservar anclaje de la franja, duración, preparación, excepciones y control de solapamientos. No ofrecer un inicio que la confirmación rechace. Sprint 3: panel y vista previa. Sprint 4: regresión con todo apagado, concurrencia y rendimiento (paso de 5 frente a 15: hasta 3 veces los inicios candidatos por franja).
5. Producción requiere respaldo integral fresco y verificable con definiciones reales, segunda copia cifrada confirmada, ensayo local aprobado y autorización explícita. No ejecutar manualmente desde el editor SQL. No activar ninguna asignación en este sprint.
