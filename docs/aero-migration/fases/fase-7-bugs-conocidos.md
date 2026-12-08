# Fase 7: Bugs conocidos

**Objetivo**: cerrar los problemas detectados en las pruebas que se dejaron para el final.
**Depende de**: F6. Es la última fase.

## Tareas

### F7-T1 Pools básicos en la lectura en vivo (antes F5-T7)
- Faltó en F1. Mostrar en Overview las posiciones de pools básicos (volátiles y estables) de Aero, en la wallet o en su gauge, incluidas en los totales.

### F7-T2 Locks en una sección propia de Overview
- Hoy el lock aparece como una posición más. Debe salir de la lista de posiciones y mostrarse en una sección de locks.

### F7-T3 Movimientos de tokens fuera de Aero
- Regla de producto: si una transacción no interactúa con Aero pero mueve tokens de la wallet, esos movimientos se asientan. Vale para cualquier contrato o plataforma (Uniswap, 1inch u otro), no solo agregadores.
- Hoy depende de la forma de la transacción: algunas salidas o canjes se registran, y otras quedan como `unclassified_transaction` sin mover saldos (por ejemplo, entran y salen tokens sin un log de `Swap` reconocido, o se paga con ETH).
- Los saldos siguen los movimientos observados aunque no se sepa qué fue la operación. La etiqueta (swap, ingreso, egreso) solo se asigna con evidencia; si no la hay, queda visible como sin clasificar.
- Incluir el ETH nativo, también el recibido por transferencias internas.
- A definir al implementar: el efecto sobre el capital aportado de un movimiento sin clasificar.
- Complemento: conciliar los saldos reconstruidos con los saldos on-chain y mostrar las diferencias, sin inventar su origen.

### F7-T4 CRÍTICO: dos tablas de precios sin un dueño único
Deuda técnica: unos procesos leen de una tabla, otros de la otra, y la escritura está repartida. Un token puede tener precio para un proceso y no para otro.

| Tabla | Escriben | Leen |
|---|---|---|
| `price_points` | `analysis/backfill-wallet-daily-prices.ts`, `analysis/pool-read-models.ts`, `overview/overview.repository.ts` | `backfill-wallet-daily-prices.ts`, `computeSnapshots.ts`, `enginePersistence.ts`, `deposit-read-models.ts`, `pool-read-models.ts`, `overview.repository.ts`, `providers/priced-tokens.repository.ts` |
| `engine_v2_price_points` | `trigger/tasks/engine-v2-enrichment.task.ts` | `engine-v2-enrichment.task.ts`, `engine-v2-materialization.task.ts`, `providers/priced-tokens.repository.ts` |

- Rutas relativas a `apps/web/src/server/`. Relevadas en el commit `552299c`.
- En la base de desarrollo (2026-12-07): 5582 filas y 35 tokens en `price_points`; 1404 filas y 27 tokens en `engine_v2_price_points`; 14 tokens tienen precio solo en la segunda.
- `providers/priced-tokens.repository.ts` lee las dos como paliativo.
- Hoy no hay regla de precedencia: cada proceso usa el precio de su tabla, así que el mismo token puede valer distinto en Overview y en el detalle.

**Regla**: no puede haber dos tablas de precios. Una sola tabla (`engine_v2_price_points`), un solo camino de escritura y todos los procesos leyendo de ahí.

Orden:
1. Confirmar qué lectores y escritores de `price_points` siguen en uso. El código del motor v1 que ya no corre se borra en vez de migrarse.
2. Adaptar `engine_v2_price_points`: resoluciones `daily` y `spot`, qué se hace con `confidence` (no existe en v2 y Overview la lee) y un índice único que no duplique filas con `block_number` nulo.
3. Definir con el usuario qué precio queda cuando las dos tablas se solapan.
4. Copiar los datos. En la base de desarrollo hay 22 tokens y 4465 precios diarios que v2 no tiene.
5. Mover los escritores.
6. Mover los lectores, también las consultas SQL directas. Cada lector filtra por resolución y `status`.
7. Comparar los valores calculados antes y después.
8. Eliminar `price_points` con una migración (`DROP TABLE`) y quitar la lectura doble.
- A auditar junto con esto (observado, sin relevar): las tablas del motor v1 conviven con las de v2, y `persistProtocolPositions` (`enginePersistence.ts`) no tiene quién lo llame desde `04fee0a`.

## Criterios de salida
- [ ] El pool básico de la wallet de referencia aparece en Overview con su valor.
- [ ] Los locks se ven en su sección y no como posiciones.
- [ ] Un swap hecho fuera de Aero mueve los saldos de ambos tokens.
- [ ] Los saldos reconstruidos coinciden con los on-chain en las wallets de referencia, o la diferencia queda visible.
- [ ] Los precios se escriben y se leen solo en `engine_v2_price_points`, `price_points` ya no existe y no queda lectura doble.
