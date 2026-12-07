# Fase 1: Lectura on-chain del estado actual

**Objetivo**: que valor, rango, AERO pendiente, fees pendientes, locks y estrategias "ahora" salgan de la cadena y sean correctos.
**Depende de**: F0 (registro y verdad on-chain). **Resuelve**: B-2, B-3 (parte "actual"), B-6, B-7, B-9, B-15.
**Ubicación**: `apps/web/src/server/live/` (nuevo). Reemplaza progresivamente `server/protocol-positions/`. Precios: **Alchemy actual**, sin cambios.

## Tareas

### F1-T1 Utilidades mínimas
- Multicall3 (`aggregate3`, `allowFailure`) por tramos sobre el cliente RPC existente (`providers/alchemy/rpc.ts`); un revert no tumba el lote. Cada lectura recibe `blockNumber | "latest"` explícito.
- Matemática de liquidez en `bigint` (Q64.96): `getSqrtRatioAtTick` y `getAmountsForLiquidity`, en lugar de `Math.pow(1.0001, tick/2)` y `Number(liquidity)` (`readAerodromeManualPositions.ts` ~239–290). Documentar la diferencia contra la versión de doble precisión; no asumirla.
- **Tests**: vectores oficiales de Uniswap V3 (ticks mín/máx/0), 20 posiciones del set de verdad, tokens de 6 y 18 decimales.

### F1-T2 Enumeración exacta de posiciones
- En wallet: `balanceOf` + `tokenOfOwnerByIndex`. Stakeadas: `gauge.stakedValues(wallet)` sobre los gauges del registro (cubre posiciones creadas por zap que nunca pasaron por la wallet).
- Quitar la dependencia de `promoteReconstructedStakedRows` y el tope `MAX_ENUMERATED_POSITIONS = 50` (o hacerlo configurable con aviso de cobertura).
- **Tests**: NFT en wallet, stakeado, transferido, wallet vacía, más de 50.

### F1-T3 Lectura de una posición CL
- Un multicall: `positions`, `slot0`, `feeGrowthGlobal0/1X128`, `ticks(lower/upper)`, `gauge.earned(wallet, tokenId)` si está stakeada.
- Cantidades exactas; fees pendientes por `feeGrowthInside` + `tokensOwed` (solo no stakeadas; confirmar en F0-T1 que en Aero las stakeadas no cobran fees de trading); `inRange`; `closed = liquidity == 0`.
- **Tests**: dentro/fuera por arriba y por abajo, liquidez 0, tickSpacing distintos. Validar fees contra un `collect` simulado con `eth_call` desde el dueño en una posición real sin stake.

### F1-T4 Valuación por dirección de token
- USD = cantidad × precio Alchemy **por dirección** (cierra OVR-1). Falta de precio → valor `unavailable` con `reasonCodes`; nunca 0 ni derivado sin regla escrita.
- **Tests**: ambos precios, uno, ninguno.

### F1-T5 Locks y estrategias
- Locks: `locked(tokenId)`, `balanceOfNFT`, estado normal/locked/managed, votos del epoch. Mantener la regla de BUG-EV2-002/004: `depositManaged` no crea un lock.
- Estrategias (Mellow u otras vigentes): valor actual por shares (no costo depositado) desde `readMellowStrategyPositions.ts` migrado al registro.
- **Tests**: lock normal/expirado/managed/transferido; shares > 0 y = 0.

### F1-T6 Snapshot, caché y exposición
- `getLiveSnapshot(wallet, chainId)` devuelve `{blockNumber, blockTimestamp, positions, locks, strategies, coverage, reasonCodes}`. Caché 15–60 s por clave y deduplicación de peticiones concurrentes.
- Overview y las cabeceras "valor actual" de Pools/Deposits/Strategies leen de aquí; el contrato JSON de las rutas no cambia.
- **Tests**: mappers, rutas, concurrencia, sección parcial sin romper el resto.

### F1-T6 Análisis incremental automático al login
- Al establecerse la sesión, consultar `/api/analysis/status`; si el último análisis completo supera 24 h (umbral configurable; hoy `ANALYSIS_STATUS_STALE_DAYS=7`), llamar `POST /api/analysis/start` con `mode: "incremental"`. Ya existen el modo, el endpoint y el estado `stale`; falta el gatillo.
- Requisitos: idempotente (si ya hay un run activo no crea otro), no bloquea la UI (muestra "actualizando" con la edad de los datos), y corto: incremental parte del último bloque procesado.
- **Tests**: login con último análisis de 25 h dispara uno; de 2 h no; con un run activo no duplica.
- **Riesgo**: arranque en frío de Trigger y cuota de Moralis/Alchemy si muchos usuarios entran a la vez; se acota con las colas existentes (`TRIGGER_QUEUE_*`).

## Criterios de aceptación
- [ ] Cantidades coinciden exactamente con la verdad on-chain; USD con el error de precio explicado.
- [x] Posiciones stakeadas aparecen sin depender del historial.
- [x] AERO pendiente visible y distinto de cero donde corresponde.
- [x] Ningún valor "actual" proviene de un evento histórico (si no se puede leer, se muestra el persistido marcado).

## Riesgos
| Riesgo | Mitigación |
|---|---|
| ABI de gauge/pool de Aero distinto | Registro de F0 y tests de vectores |
| Latencia con muchas posiciones | Multicall por tramos, caché corta |

## Pendientes registrados (2026-12-07)
- [x] Stake sAERO: se lee con `staked(tokenId)` (el escrow nuevo no tiene `locked`/`escrowType`); un stake en Autopilot se lee por la participación PT de la wallet en el Relay (`RelayFactory` `0xA528…4B78`).
- [x] F1-T6: las cabeceras de Pools y Strategies toman el valor actual del snapshot; lo que no se puede leer conserva el persistido y queda marcado.
- [x] F1-T5: votos en el snapshot (Aerodrome: pools del epoch; Aero: asignación por cadena). Su presentación es F3-T7.
- [x] F1-T6: `getLiveSnapshot().strategies` trae las exposiciones; el Overview las lee de ahí.
- [ ] Faltó: posiciones de pools básicos/volátiles de Aero en la lectura en vivo (p. ej. AERO/USDC volátil `0xf634058d…`, gauge `0xd424BA8c…`). Detectado en la prueba local de la fase 2; se hace al final (F5-T7).

## Auditoría final (2026-12-07)
- Corregido: los gauges CL nuevos no exponen `rewardToken()`, por lo que el AERO pendiente se leía pero no se mostraba. El token es el AERO nuevo del registro: en las tx `0x53bd1521…` y `0xe6993633…` la wallet recibió exactamente el `earned(wallet)` previo.
- Cantidades: la posición sin stake de la wallet de referencia coincide exactamente con un `decreaseLiquidity` simulado en el mismo bloque. Las dos stakeadas no admiten esa simulación (revierte) y usan el mismo cálculo.
- Abierto: el primer criterio de aceptación; falta contrastar los precios USD contra una fuente externa y los vectores de 20 posiciones del set de verdad (F1-T1).
- Abierto: documentar la diferencia contra el cálculo en doble precisión (F1-T1).
- Abierto: verificación manual en navegador. La primera lectura en frío tarda unos 18 s (se mide en F5-T3).
- Última review (8 hallazgos, corregidos): saldos de estrategias leídos al bloque del snapshot y wrappers oficiales por dirección; lecturas parciales de wrappers y votos informadas; rango independiente del precio; fecha del dato en Pools y Strategies; nota de cobertura reconstruida. Un pool con inventario residual conserva sus valores persistidos y fechados para no contar dos veces el capital (conciliarlo es F3).
