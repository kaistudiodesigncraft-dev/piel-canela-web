# Frecuencia de inicio · Validación local de los Sprints 3 y 4

18/12/2026. Sin conexión a producción. Sin push, deploy ni migraciones en la cola activa. Sólo datos sintéticos en bases descartables construidas a partir de las 71 migraciones del repositorio. No se usó la base habitual de desarrollo ni una copia de datos de clientes.

## Sprint 3

[SQL aprobado](../ensayo/supabase/migrations/20261218035150_start_interval_admin.sql) · [Rollback](rollback.sql) · [Casos SQL](pruebas.sql).

- `node scripts/test-local-start-intervals.mjs`: se ensayaron S1 → S2 → S3 y S3 → S2 → S1. Se verificaron permisos, lista de valores válidos, sugerencia, conservación del intervalo base, rechazo de versiones viejas, retiro de un valor en uso, pausa, reactivación, vuelta al original y auditoría (3 cambios de política y 2 de asignación en la prueba). Sin acceso directo de anónimos a las funciones del panel.
- Antes de S3 y tras su rollback coincidieron 9 huellas y el SHA-256 del esquema activo con S1 y S2 incluidos: `8cc402fdc267e74d84b4c10b9a9880e5f08bb2f464bdf53aeb892ad7ae935cc7`. Excluye los objetos de retiro. Se mueven las tres funciones a un esquema no expuesto, no se destruyen configuraciones ni registros de auditoría. Primer ensayo con escrituras de prueba dentro de una transacción descartada. La reversión del panel no apaga por sí sola la lógica de S2. No revertir S2 con asignaciones activas.
- Tras las tres reversiones, SHA-256 del esquema original excluyendo esquemas nuevos y retirados: `2e2c70ce3275d824f6f2a6c5e1287b5c5456db19577447e9288630a5b0a47052`. Las nueve huellas coinciden en cinco controles. Es una comparación local, no certifica la estructura actual de producción.

### Prueba en navegador

`node scripts/test-local-start-intervals.mjs --browser` · [recorrido](../../../scripts/start-interval-browser.mjs). Docker Desktop, Chrome y Next.js en desarrollo en copia temporal sin archivos .env. PostgreSQL 17, Auth y PostgREST locales; credenciales de prueba por proceso. Playwright sólo admite solicitudes web al origen local y permite la hidratación de desarrollo sin aplicar CSP. No verifica CSP del despliegue ni envía mensajes.

1. En Chrome a 1440 px, iniciar sesión como manager de prueba y habilitar intervalos con sugerencia de 10 min. En la ficha sintética existente de 30 min sigue seleccionado «Original».
2. Elegir 5 min, guardar, volver a abrir y verificar que persiste el 5.
3. En otra sesión anónima de Chrome a 375 px, abrir la ficha, iniciar reserva, elegir 09:05, completar los datos sintéticos, revisar y crear la pre-reserva. Verificar pantalla de éxito, enlace de WhatsApp con texto y persistencia de las 09:05, 30 minutos y 100000 centavos.
4. En el panel restaurar el intervalo original con ambas confirmaciones y recargar. La huella de la fila completa de la reserva no cambió. Volver al calendario público: ya no aparecen 09:05 ni 09:35; las 10:00 sí están disponibles.
5. Resultado final: correcto. En las iteraciones previas se corrigieron únicamente aspectos del entorno de ensayo (cliente SQL, propietario local de Auth, autenticación anónima de PostgREST y botón de una ficha ya publicada). No se cambió el SQL aprobado.

## Sprint 4

`node scripts/test-local-start-intervals.mjs --stress` · [pruebas](../../../scripts/start-interval-stress.mjs). Contenedor desechable sin red. Se comparó la serie ordenada de inicios, finales y fechas públicas de 28 días para 15, 30 y 60 min antes de instalar, con configuración ausente, habilitada sin asignar y pausada con asignación. Sin diferencias en esta muestra.

Dos conexiones por caso; se comprueba en pg_locks que ambas esperan la misma barrera antes de liberarlas. Resultado: una escritura aceptada y la otra rechazada por versión obsoleta (PT409); en las tres carreras de turnos, una sola reserva por par (23P01 para la otra). Casos: misma hora, 11:05 contra 11:10 y web contra recepción a las 14:05. Verificación final: tres reservas y tres clientes; los inicios en conflicto no vuelven a ofrecerse.

### Costo de la grilla

Última corrida sin otras pruebas en paralelo. PostgreSQL local, una franja semanal de 09:00 a 18:00, un profesional y un servicio de 30 min sin preparación. Con datos sintéticos, una consulta de calentamiento por caso y 20 mediciones de ejecución SQL con EXPLAIN ANALYZE, sin tiempos de red o render. P50 y p95 por rango más cercano.

| Consulta | Paso | Resultados | P50 ms | P95 ms |
| --- | ---: | ---: | ---: | ---: |
| Horarios de un día | 15 | 35 | 54,961 | 69,253 |
| Horarios de un día | 5 | 103 | 155,857 | 205,644 |
| Calendario de 28 días | 15 | 4 fechas | 199,194 | 222,176 |
| Calendario de 28 días | 5 | 4 fechas | 537,407 | 652,443 |

Riesgo observado: 2,7 veces la mediana de calendario en esta muestra. Ofrece más inicios, no más capacidad de atención simultánea. No extrapolar a producción ni a todos los tratamientos; no hay umbral acordado. Recomendación: dejar desactivado por defecto, personalizar sólo donde sea útil y medir varias agendas simultáneas antes de una activación amplia. No se alteró el motor para optimizarlo sin aprobación.

Esta validación no autoriza despliegues. Antes de salir: respaldo fresco con definiciones reales, confirmación de segunda copia cifrada, comparación de funciones con las precondiciones del SQL y aprobación explícita del destino y de las versiones.
