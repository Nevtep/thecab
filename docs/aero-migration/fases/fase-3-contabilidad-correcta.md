# Fase 3: Contabilidad correcta

**Objetivo**: corregir el accounting existente, in-place, para que los resultados sean correctos y concilien entre pantallas.
**Depende de**: F1 (estado actual) y F2 (eventos de Aero). **Resuelve**: B-1…B-16.
**Método**: por cada bug, (1) test que reproduce el error y **falla**, (2) fix mínimo, (3) test en verde. Sin reescritura. Ubicación: `engine-v2/accounting/*` y `engine-v2/materializers/*`.
**Riesgo**: alto (un error de valores no se detecta sin tests). Verificación independiente al cierre.

## Orden de trabajo (de mayor impacto a menor)

### F3-T0 CRÍTICO: una sola tabla de precios (antes F7-T4)
Se hace antes que el resto de la fase.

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

Relevado (2026-12-07, por referencias desde rutas, tareas de Trigger y scripts):
- Escriben `price_points` y siguen en uso: `upsertOverviewPricePoint`, `backfillWalletDailyPrices`, `hydrateHistoricalPoolPrices`.
- Sin quién lo llame: `classifyRunLedgerEvents` (`enginePersistence.ts`). Solo desde un script manual: `computeSnapshots`.
- Incumplimiento detectado (resuelto con la enmienda del 2026-12-07): `GET /api/wallet/overview/chart` consultaba el proveedor de precios y escribe `price_points` durante el request, y `AGENTS.md` deja los precios fuera de los requests.
- Al copiar los datos no hay choques: `daily` y `spot` son resoluciones distintas de `historical`. La precedencia es una regla de lectura.

**Regla de lectura** (aprobada 2026-12-07): se usa el precio válido más cercano en el tiempo al momento que se valúa, sin importar su resolución. Donde un lector arrastra el último precio anterior, uno posterior gana solo si está más cerca, y antes del primer precio no hay valor.

**Estado (2026-12-07)**: código y migraciones `0018` y `0019` listos; ensayados en un Postgres descartable con una copia de las dos tablas (5582 filas copiadas, 984 repetidas eliminadas). Verificación independiente: un bloqueante (el gráfico extendía un precio suelto a todo el rango), corregido. Observado, previo a este cambio: el gráfico sigue rellenando hacia atrás los días anteriores al primer precio guardado de una serie. Pendiente menor: los `data-model.md` de las specs 008, 010 y 016 todavía describen `price_points`. Migrado y probado en local (2026-12-07): mismas filas y campos con valor en los read models; las sumas cambian menos de 0,01 %; el usuario dio por correctos los números. El gráfico ya no pide precios históricos al proveedor durante el request: los lee de la tabla y los llena el análisis; los precios actuales se siguen pidiendo, con caché (enmienda en `AGENTS.md`). El análisis completa el diario de todo token que la wallet movió y que el proveedor sabe valuar: a los que nunca tuvieron precio les pide además el precio actual en lote, sin depender de que alguien abra Overview. Se pide el historial de todo token que la wallet tuvo; si el proveedor responde que no tiene precio, no se insiste hasta que tenga precio actual. El AERO nuevo toma el precio del AERO anterior hasta su primer precio propio (23-10-2026 en la base local; confirmado por el usuario el 2026-12-08). Quedan fuera los tokens sin ningún movimiento en el historial analizado (2 en la base local, heredados de la lista de tokens anterior). Regla única en series diarias, gráfico y claims (2026-12-07): el precio más cercano partiendo del último anterior; antes del primer precio el activo vale 0; nunca el precio de hoy para un día pasado. El análisis registra los días sin precio: si el proveedor no lo tiene no se vuelve a pedir, y si el pedido falló se reintenta. Cada transacción pide el precio a su hora; si no lo hay, aplica la misma regla que el resto. El ETH nativo se valúa como WETH (antes no se valuaba: 31 movimientos en la base local). Los recibos de LP y las shares de estrategia no cotizan y siguen sin valor propio. El lookup por día de `deposit-read-models.ts` sigue usando un precio por día (el primero), no el más cercano al evento.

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

### F3-T1 Verificar primero las hipótesis
- **B-4** (`includes("stake")` coincide con `unstake`; retiro parcial marca cerrado): construir los dos eventos con las formas reales que produce el clasificador y comprobar si hay doble conteo de capital. Si no se reproduce, se documenta y se cierra sin cambios.
- **B-9** (fees de posiciones sin stake): comparar el cálculo `feeGrowthInside` contra un `collect` simulado en una posición real.
- **Hecho cuando**: cada hipótesis queda como "confirmado" (con test RED) o "descartado" (con evidencia).

### F3-T2 Valor actual de pools y estrategias (B-1, B-2, B-3)
- Pool: `currentValueUsd = Σ depósitos abiertos (LiveSnapshot) + Σ estrategias activas (snapshot, por shares) + Σ residuales abiertos`. Capital entrado y retirado, por separado.
- Depósito abierto: valor actual del snapshot, nunca el último retiro.
- **Tests**: pool con 1 abierto + 5 cerrados suma solo el abierto; estrategia con valor ≠ costo; invariante de `pool.rewards = depósitos + estrategias`.

### F3-T3 Efecto contable por tipo de evento (B-4, si se confirma)
- Reemplazar `includes()` por una tabla cerrada `eventType → efecto` (`capital_in`, `capital_out`, `fee_income`, `reward_income`, `custody_change`, `neutral`) con un test que falle si aparece un tipo sin mapear. Stake/unstake = cambio de custodia.
- Estado por liquidez: cerrado solo si `liquidity_after == 0`.
- **Tests**: mint → stake → unstake → decrease parcial → decrease total.

### F3-T4 Rewards y pendientes (B-6, REW-6)
- Separar: fees de trading cobradas, emisiones cobradas, gobernanza; y **pendientes** (`earned`, fees pendientes del snapshot) rotulados como tales.
- Cero explícito (hay evidencia de que no hubo) vs. `unresolved`.
- **Tests**: claim multi-token; bribe sin pool atribuible queda `unresolved`.

### F3-T5 Métricas derivadas (B-11…B-14)
- `investedDays`; capital medio ponderado por tiempo; `APR = retorno / capital medio / días · 365`, `unavailable` con motivo si la cobertura no es `full` o los días son insuficientes.
- Retorno total con campos separados (cobrado, pendiente, variación de valor).
- IL y efecto precio: `holdValue` = tokens depositados al precio actual de ambos tokens; `ΔValor = fees + rewards + IL + efecto precio` con test de cierre.
- **Tests**: dentro de rango, fuera de rango, token con tendencia, identidad de descomposición.

### F3-T6 Residuales y rebalanceos (B-8, OVR-2)
- El rebalanceo es un **procedimiento del usuario**, no una operación de la plataforma ni una transacción: retiro, swap y nuevo depósito, en una o en varias transacciones. No requiere que la posición haya quedado en un solo activo (también se rebalancea para mover el rango).
- La regla es la de la [spec de producto](../../spec/the-cab-product-technical-spec.md) §2.7 y §2.8; este plan no agrega condiciones:
  - Todo retiro deja saldo atribuido a `(wallet, pool, token)`. No vence y no se usan ventanas de tiempo.
  - Swap por el otro token del par = rebalanceo de ese pool; no exige misma tx ni evidencia de `tokenId` en el swap.
  - Swap a un token ajeno = liquidación; a un token de otro pool seguido = reasignación cuando se pueda sostener; transferencia fuera de la wallet = salida de capital.
  - Si el swap supera el saldo atribuido, el excedente se reparte en este orden: ingresos externos del mismo token, inventario derivado de liquidaciones y, por último, prorrata entre otros residuales del token. Nunca queda atribución negativa.
- Los eventos primitivos (retiro, swap, depósito) siguen visibles; el rebalanceo es una lectura sobre ellos.
- **Tests**: rebalanceo en una tx; en txs separadas y días distintos; con posición aún en ambos activos; swap mayor que el residual (cada paso del orden de reparto); swap a token ajeno; transferencia saliente.

### F3-T7 Gobernanza (GOV-2, 3, 5, 6, 7)
- Lock con monto y veAERO del snapshot, votos por epoch, unidades reales, atribución evidenciada, retorno estimado con base definida.

### F3-T8 Aritmética monetaria (B-5)
- Sumas monetarias sin `Number` sobre strings (BigInt en unidades mínimas o decimal exacto), en `accounting/` y en los agregados de `materializers/`. Conversión a número solo al formatear.
- **Tests**: 10⁶ sumas pequeñas sin deriva.

### F3-T9 Conciliación interna
- Comando `accounting:reconcile <wallet>` y test con los invariantes: (1) Σ valor de pools = valor de posiciones en Overview, (2) rewards de pool = Σ depósitos + Σ estrategias, (3) `capitalIn − capitalOut + Δvalor = valor actual` por depósito con evidencia completa, (4) cada evento con efecto contable está en una sola cuenta.

### F3-T10 Historial de eventos del lock (agregado 2026-12-08)
El historial se arma desde las transacciones del lock, no con fotos diarias: creación, incremento, rebase, merge, ingreso y salida de relay, cobro de rewards del relay, votos, poke, reset y migración. Las cantidades salen de los logs de cada transacción. Un cobro de bribes o fees con varios tokens genera un reward por token. La serie de Overview y el ciclo de vida de Governance usan esos eventos; lo que no tiene evidencia queda parcial.

## Criterios de aceptación
- [x] Los precios se escriben y se leen solo en `engine_v2_price_points`, `price_points` ya no existe y no queda lectura doble.
- [x] Cada bug confirmado tiene su test RED→GREEN; los descartados, evidencia.
- [ ] Los 4 invariantes pasan en las wallets de referencia o fallan con motivo documentado. Parcial (2026-12-10): tras volver a analizar en local las dos wallets de referencia con el código de esta rama, las seis comprobaciones de base de datos de `reconcileAccounting` pasan en ambas (antes de re-analizar, la segunda fallaba 7 por read models materializados con código viejo). La comparación con las posiciones en vivo de Overview (parte del invariante 1) no se corrió: envía la wallet al proveedor RPC. La segunda wallet tiene historial solo hasta el 2026-06-02.
- [ ] Diferencias contra baseline explicadas por ID de bug.
- [x] Verificador independiente ejecutado (una ronda de corrección de bloqueantes).

## Riesgos
| Riesgo | Mitigación |
|---|---|
| Cambian totales que ya conocés | Se explica cada diferencia por ID de bug |
| Un fix rompe otra pantalla | Tests de contrato por ruta + baseline |
| Eventos sin precio | `unavailable` y cobertura parcial, nunca 0 |

## Pendientes registrados (2026-12-07)
- [x] Mover un stake a Autopilot no es un retiro: los AERO pasan del sAERO de la wallet al del Relay a cambio de PT/YT. Verificado 2026-12-10 sobre el análisis guardado: la unión `0xf29a981d…` queda como `relay_joined` del lock 10137, sin cambio de cantidad ni estado retirado; en vivo, el stake del Relay (#20366) absorbe ese historial. Lo fijan los tests "moving a stake to an Autopilot Relay is not a withdrawal" y "joining an Autopilot Relay keeps the locked quantity".
- [x] Shares de estrategia transferidos entre wallets: la wallet de origen sigue con la exposición "activa" y la de destino queda con shares **negativos** y también "activa" (evidencia 2026-12-07: `0x0eCD…0954` y `0xB4cD…7a10`, 4 wrappers Mellow con montos idénticos de signo opuesto y saldo on-chain 0 en ambas; suman ~USD 94k que no existen en esas wallets).
- [ ] Revisar depósitos manuales que figuran abiertos y la wallet ya no posee (pool `0x70acdf…` en `0x0eCD…0954`). Parcial (2026-12-10): las posiciones 71663333 y 71663509 ya no existen on-chain (`ownerOf` revierte "nonexistent token" en el position manager `0x8279…5b72`) y el historial guardado de esa wallet termina el 2026-06-02, así que el análisis no tiene su salida. Una lectura en vivo completa que no las encuentra ahora las marca `live_position_not_held` (depósitos y pools) y muestra el último valor analizado con su fecha, sin inventar cómo salieron. Cerrarlas requiere volver a analizar esa wallet con historial nuevo (lo corre el usuario).
- [x] Conciliar el consumo del inventario residual hasta el bloque del snapshot; mientras tanto, un pool con residual no muestra valor actual en vivo (Fase 1 lo deja persistido y fechado). Parcial (2026-12-10): la segunda mitad está resuelta desde la decisión U4 de la Fase 4 (el pool muestra en vivo sus posiciones y el saldo ocioso aparte; test "a pool with idle balance shows its live positions, with the idle apart"). El consumo hasta el bloque del snapshot no se hace: pide saber qué salió de la wallet después del último análisis, y la excepción de lectura en vivo de `AGENTS.md` cubre posiciones y locks, no saldos de tokens de la wallet; el historial nuevo solo llega con otro análisis. **Decisión del usuario pendiente**: ampliar la lectura en vivo a los saldos de los tokens ociosos (y gastarlos en orden de llegada, la regla ya acordada) o dejar el saldo ocioso fechado al último análisis. **Decidido (2026-12-11)**: "Ampliar lecturas en vivo" ("Se enmienda AGENTS.md para permitir leer en vivo los saldos de tokens de la wallet (cache por bloque, sin escribir contabilidad) y se consume el ocioso FIFO hasta el bloque actual."). Hecho: `AGENTS.md` enmendado; el saldo ocioso de cada pool se gasta en orden de llegada hasta el saldo en vivo de la wallet, solo para mostrar (`server/live/idle.ts`). Verificado en la wallet de referencia: los dos lotes ociosos de cbBTC (saldo en vivo 0) pasan a 0 y el de WETH queda.
- [x] El retorno de una estrategia se infla cuando los shares llegaron por transferencia: no tienen costo y todo el retiro figura como retorno.
- [x] "Valor neto de la cartera" significa dos cosas en Overview: la tarjeta incluye los bloqueos de gobernanza (172.672,98 US$) y el gráfico no (168.685,76 US$ de valor final). Visto el 2026-12-07.

## Estado al 2026-12-08
- **Hecho**: tabla única de precios (T0); tabla cerrada de efectos y unstake como custodia (T3, B-4 confirmado); B-9 resuelto desde la Fase 1; retorno de depósitos con variación de valor; retorno por recompensas de pools ponderado por capital y solo con cobertura completa; valor en vivo de pools básicos y de locks, también en la serie de Overview; sumas exactas en `accounting/`; comando `npm run accounting:reconcile -- <wallet>`.
- **Recompensas realizadas de Overview** (decisión del usuario): incluyen las comisiones de trading cobradas de posiciones, igual que Rewards, y las de governance, con el desglose en la tarjeta. Los cobros sin dueño resuelto o excluidos quedan fuera de ese total.
- **Requiere volver a correr el análisis**: los read models guardados son anteriores a estos cambios.
- **Cierre parcial** (decisión del usuario, 2026-12-08): la fase se cierra sin cumplir todos sus criterios. Los pendientes pasan a la [Fase 4](fase-4-pantallas-y-marca.md#pendientes-heredados-de-la-fase-3) y no se dan por cumplidos.
- **Verificador independiente** (2026-12-08): corrió sobre 638f979, encontró cuatro bloqueantes en los retornos y se corrigieron en 0685f19.

## Costo estimado de shares transferidas (decisión del usuario, 2026-12-08)
Las shares de una estrategia que llegaron por transferencia toman como costo lo que contenían el día de llegada, al precio de ese día. Las cifras que dependen de esa estimación se marcan con ≈. Si una llegada no tiene precio, o salieron shares por transferencia, el retorno queda no disponible. Desde el 2026-12-08 el retorno por pool también usa esta estimación y se marca con ≈.

## Revisión en pantalla del 2026-12-08

Corregido en código, con tests. Revisado en pantalla por el usuario el 2026-12-08: Estrategias, Depósitos y Governance.

- [x] El AERO que paga un retiro de estrategia Mellow no se registra como recompensa: 5 retiros, 8.894,79 AERO (unos USD 8.018).
- [x] El retorno estimado de Rewards sale "No disponible": toma el rango de fechas de filas sin ordenar.
- [x] Un mismo lock aparece como tres: el origen migrado (110971), su sucesor (10137) y el stake en el Relay (20366), con el historial copiado.
- [x] La tarjeta del lock muestra solo los primeros 4 eventos del historial.
- [x] El total de recompensas de Governance (102,32) deja fuera el rebase que Rewards y Overview sí suman (165,30).
- [ ] Las tarjetas de epoch no muestran los pools votados (F3-T7). Parcial (2026-12-10): las semanas con voto de la wallet ya guardan sus pools (`votedPools`, 7 de 9 semanas de la wallet de referencia); la semana en curso ahora toma en vivo los votos del lock (para Aero, `allocatedGauges`/`allocations` del LeafVoter `0x382409fa…`) y nombra cada gauge por el pool con que lo registró el `FactoryRegistry` (catálogo guardado); un gauge que el catálogo no nombra queda sin pool y la tarjeta parcial. Verificado con los votos reales del stake #20366 del Relay: 7 gauges, los 7 con pool. Las semanas pasadas en que votó el Relay siguen sin pools: ningún evento de la wallet registra ese voto y leer votos de bloques pasados en la solicitud no está permitido (haría falta guardarlos desde un worker).
- [x] La línea de vida de una estrategia repite cada cobro, sin formatear cantidades, y compara retiros contra depósitos aunque las participaciones iniciales no tengan costo.
- [x] `engine_v2_cash_flows` y `engine_v2_accounting_lots` suman una copia completa en cada análisis (ninguna pantalla las lee).

## Retornos por pool (decisión del 2026-12-08)

- Depósitos y estrategias muestran ganancia o pérdida porcentual; ya no muestran APR anualizado. Reemplaza el APR por depósito de la especificación de producto.
- El APR es por pool: recompensas y comisiones sobre el capital promedio ponderado por tiempo, contando solo los días con capital en la pool, con un mínimo de 7 de esos días. No incluye la variación de precio.
- Una pool cerrada se describe por su capital promedio, no con valor 0.
- Una pool cerrada cuyo único hueco (propio o de un depósito) es evidencia sin resolver muestra un APR estimado (≈) si cada posición registra su capital entrando y saliendo con valor (decisión del usuario: "Sí, mostralo estimado"). Si una posición se movió antes de registrar una entrada, no hay estimado.
- Los LP de un pool básico que llegan por transferencia toman como costo lo que contenían ese día, leído del pool en el bloque de llegada (decisión del usuario, 2026-12-08: "Sí, estimalo"). El APR se marca con ≈. Solo se asignan si el pool tuvo un único depósito; si salieron LP por transferencia o una llegada no tiene valor, no hay retorno.
- El `Collect` del contrato de posiciones puede declarar una unidad más de lo que el pool transfiere (redondeo). Se acepta esa diferencia y se asienta lo recibido; antes el cobro quedaba sin posición (tx `0xbd84f9c8…`, posición 63488).
