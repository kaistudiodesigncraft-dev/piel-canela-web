# Frecuencia de inicio · Ensayo local y revisión del motor

**Estado actual:** [Sprints 3 y 4: ensayo local, navegador, reversión, regresión, concurrencia y tiempos](sprint-3/resultado.md). Las anotaciones de aprobación pendientes que figuran abajo corresponden a etapas anteriores. Sin autorización de producción.

17/12/2026. No se consultó ni modificó producción en el ensayo. No se usó la base local habitual. Sin push ni despliegue. Las dos versiones generadas por CLI están en `docs/frecuencia-inicio/ensayo`, fuera de `supabase/migrations`.

## Sprint 1 · Aprobado y ensayado

[Versión ensayada](ensayo/supabase/migrations/20261217214725_configurable_start_intervals.sql) idéntica a [la propuesta](sprint-1/propuesta.sql). [Reversión](sprint-1/rollback.sql).

- Comando desde la raíz: `node scripts/test-local-start-intervals.mjs`. Requiere Docker Desktop con contexto desktop-linux e imagen local public.ecr.aws/supabase/postgres:17.6.1.158. Cada corrida crea su propio clúster efímero sin red, puertos publicados ni montajes del equipo. PostgreSQL 17, 71 migraciones del repo, roles básicos y simulaciones mínimas de Auth y Storage. Tareas cron desactivadas. No es una restauración de la base de clientes.
- Las nueve huellas de [control](sprint-1/control.sql) coincidieron antes, tras abortar la transacción, tras confirmar el SQL y tras retirar el esquema. Huella SHA-256 del esquema preexistente con pg_dump, excluyendo por nombre el esquema nuevo y su archivo y normalizando las líneas de restricción aleatorias: `060a6815b32f2b329af31c8c3f6ac19364d7c9cf8ff9bb3aaee1cb26939d8388` en los cuatro puntos.
- ROLLBACK antes de confirmar: sin tablas nuevas. Tras COMMIT: tres tablas, RLS activo, sin políticas ni privilegios directos para anon, authenticated o service_role. Reversión posterior: tres tablas vacías en booking_intervals_v1_retired; no implica borrado ni reversión del historial de migraciones. Se verificó el rechazo del guardado de reversión ante una fila o una vista externa de prueba.
- [Pruebas sintéticas](sprint-1/casos.sql): límites, duplicados, segunda instalación local, valor usado, sugerencia fuera de lista y cruce de negocio rechazados cuando corresponde. Todo descartado.

## Sprint 2 · Ensayo local aprobado y ejecutado

Actualización 18/12/2026: [resultado de reservas y reversión, y propuesta del Sprint 3](sprint-2/resultado.md). Las notas siguientes registran la revisión previa.

[SQL completo](ensayo/supabase/migrations/20261217214730_effective_start_interval_engine.sql) y [rollback](sprint-2/rollback.sql). Requiere Sprint 1 en estado activo de esquema, no retirado. No aplicar a mano.

- Dos funciones nuevas: resolución privada y lectura para el diagnóstico con permiso de panel. La asignación sólo prevalece para la instalación local habilitada. El valor sugerido no modifica tratamientos previos. No se agrega escritura desde el panel en este sprint.
- La propuesta reemplaza **una línea del cuerpo de cada una de seis funciones existentes**: selección original, selección V2, turnos manuales, pedido de zonas de Depilación, pedido configurable V2 y generación de turnos por snapshot para paquetes y reprogramaciones. No cambia firmas, contenido de tratamientos, reglas de apertura, bloqueos, reservas ni precios. Conserva las llamadas internas existentes: por ejemplo, algunas RPC de búsqueda expiran pendientes. Por eso no se invocaron sobre datos reales.
- Las seis precondiciones de cuerpo, propietario y modo de seguridad coincidieron en la reconstrucción local. No certifican el estado futuro de producción. El SQL se detiene si no coinciden. El rollback comprueba la versión del motor, restaura los seis cuerpos y retira las dos funciones nuevas sin eliminarlas. Si después se habilitaran intervalos personalizados, revisar su uso y coordinar la vuelta al intervalo original antes de revertir.
- Se probó la expresión SELECT del motor directamente, sin instalar las funciones: 24 pasos de 5 a 120 y tres controles de conservación (15, 30 y 60), con dos negocios sintéticos. Análisis estático de ambos archivos: 36 sentencias y 15 bloques PL/pgSQL. Pendiente: ejecutar el SQL completo y su reversión en contenedor nuevo, verificar permisos y comparar listado, diagnóstico y confirmación con datos sintéticos por circuito. No equivale a una prueba de reserva de extremo a extremo.
- TypeScript: diagnóstico por UUID y cálculo de inicios manteniendo el anclaje de apertura, márgenes y huecos. `vitest run start-interval availability booking zone-order-actions depilation-order --config vitest.config.mts --maxWorkers=3 --pool=forks`: 82 pruebas en 23 archivos correctas. Incluye 264 combinaciones de paso y duración comparadas contra enumeración de referencia.
- Verificación TS sin emitir: 326 entradas del proyecto sin errores excluyendo únicamente backups/ además de las exclusiones habituales. El comando general tsc sigue incluyendo una copia de otro release (backups/production-releases/availability-68c20d9/src/app/admin/page.tsx:266, falta treatment_name_snapshot). Sin tocar la copia ni tsconfig.
- Siguiente decisión: autorizar el ensayo local del SQL del Sprint 3. Antes de cualquier salida se necesita respaldo integral fresco, copia cifrada confirmada, verificación de definiciones y permiso explícito.
