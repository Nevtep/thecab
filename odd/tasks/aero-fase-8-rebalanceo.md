# Aero fase 8: position rebalance

Objective: rebalance a concentrated Aero position from The Cab in one Metarouter transaction: pick the new range on a chart, optionally add free wallet balances, and sign manually in the user's own wallet.
Branch: `aero/fase-8-rebalanceo` from `origin/upgrades`. Delivery: one PR to `upgrades`. Runner: `node --experimental-test-module-mocks --import tsx --test` (from `apps/web`). Signing and sending are the user's; The Cab only builds, simulates and shows.

## Specs

Quoted verbatim from `docs/aero-migration/fases/fase-8-rebalanceo.md`.

- S1 (F8-T1): "Confirmar con el código verificado y con una simulación sobre un fork: que `UNSTAKE_GAUGE` paga el AERO; qué significan los booleanos finales de `UNSTAKE_GAUGE` y `DECREASE_CL_LIQUIDITY`; que el router devuelve el sobrante y revierte si queda un NFT en él; que `STAKE_GAUGE` con id 0 usa la posición recién creada." and "Confirmar la dirección del Quoter de Slipstream en Base."
- S2 (F8-T2): "Comprobar que el historial clasifica bien los rebalanceos ya hechos con CryptoRange (CryptoRange cuenta 4 en la posición USDC/cbBTC). Cierre de la posición vieja, AERO cobrado, swaps, posición nueva y stake. Sin capital aportado ni retirado. Si falla, corregirlo antes de habilitar la firma."
- S3 (F8-T3): "Conversión precio ⇄ tick, cantidades y proporción, cálculo del swap y plan de comandos. Tests con valores conocidos y con la ida y vuelta por el decodificador."
- S4 (F8-T4): "Lectura del estado y cotización, armado del plan, permisos necesarios y simulación desde la wallet."
- S5 (F8-T5): "Componente del design system con su página de muestra. Datos: liquidez por tick del pool (fuente a definir: Sugar o TickLens) e historial de precio de la tabla de precios."
- S6 (F8-T6): "Panel, fondos, vista previa, permisos y firma con wagmi; manejo de errores con mensajes traducidos. La configuración de wagmi se genera desde la lista de cadenas."
- S7 (F8-T7): "Rebalancear una posición chica en Base y comparar contra la cadena: posición nueva, stake, sobrante en la wallet y la clasificación después del análisis."
- S8 (Diseño): "Codificación: el calldata se codifica con el mismo `METAROUTER_COMMANDS` que usa el clasificador." / "Prueba de ida y vuelta: cada plan se decodifica con el decodificador existente y debe dar la misma secuencia. Si falla, no se firma." / "Swap: Cálculo en dos pasos: el modelo de liquidez en rango da el monto; el Quoter de Slipstream da la salida real y el `minOut`. No se usan precios externos para fijar el `minOut`." / "Lista blanca: el cliente solo firma transacciones dirigidas a contratos del registro de esa cadena, con comandos de una lista cerrada."
- S9 (Experiencia): "Entrada: botón \"Rebalancear\" en la tarjeta de cada posición, en Overview y Pools, que abre un panel lateral." / Selector de rango, Fondos, Vista previa, Firma, Después, Estilo as written in the phase doc ("Antes de firmar se reconstruye el plan con el estado del momento." / "Si el precio cambió más que el slippage elegido, se avisa y no se firma." / "Muestra el saldo disponible y nunca asume gastar todo.").
- S10 (Preparado para multichain): "Configuración: todo lo específico de una cadena vive en una entrada por `chainId`." / "Agregar una cadena es agregar esa entrada y un test que verifique cada dirección on-chain." / "Gauges: se leen de `pool.gauge()` y se validan con `gauge.pool()`, como hace CryptoRange; nunca se fijan en el código." / "Toda identidad (posición, plan, consulta) lleva `chainId`." / "Red de la wallet: la UI muestra en qué cadena está la posición y pide cambiar de red si la wallet está en otra."
- S11 (Riesgos): "Penalidad de Aero por retiro temprano del gauge: se lee y bloquea; no se firma con `allowPenalty`." / "Pools con poca liquidez: el impacto del swap se muestra, y si supera el límite elegido no se firma."
- S12 (Criterios de salida): "Rebalanceo en Base en una sola firma, más los permisos que falten, verificado contra la cadena." / "La simulación falla antes de firmar cuando el precio se movió más que el slippage." / "El rango se elige en el gráfico y cae siempre en ticks válidos." / "El historial clasifica el rebalanceo sin capital aportado ni retirado." / "Agregar una cadena requiere solo su configuración y la verificación de sus contratos."

## Tasks

| ID | Specs | Route | Status | Commit |
|---|---|---|---|---|
| T1 | S1 | inline | done (source + eth_call/eth_simulateV1, no fork) | 20af56b |
| T2 | S2 | inline | partial: 3-tx rebalances classify right; single-tx form waits for T7 | doc |
| T3 | S3, S8, S11 | inline | done | b91252c, a3d98e4 |
| T4 | S4, S8, S10, S11 | inline | done | 6237d2d, a3d98e4 |
| T5 | S5 | inline | done (not reviewed in a browser) | 4e55962, ba3ce8a |
| T6 | S6, S9, S10 | inline | done (not reviewed in a browser) | cd75f84, a3d98e4 |
| T7 | S7, S12 | user (manual signing) | not run: signing is the user's | |

Route evidence: no Writer trigger reason (units are sequential and depend on each other); all inline.

## Log

- L1 (user, 2026-12-10): "Deliver phase 8 rebalance (user roadmap, 2026-12-10); signing is manual by the user"
- L2 (2026-12-11): T1 semantics confirmed from verified Metarouter source and slipstream repo; Metaquoter 0x1ddf…7868 verified on chain (`8453: ok`). eth_call/eth_simulateV1 from the wallet: all three live positions simulate ok; without STAKE_GAUGE the batch reverts NftNotCleared.
- L3 (2026-12-11): T2 read-only DB check: 0 of 151 Metarouter txs are single-tx rebalances; 3-tx USDC/cbBTC rebalances classify as withdraw+unstake+reward claim / swap / create+stake with no capital flows.
- L4 (2026-12-11): independent verifier (risk: moves funds) found B1, impact understated because the quote includes the position's own liquidity; fixed in a3d98e4 with guard binding (position, pool, spacing, exact fund amounts) and a browser-side guard run.
- L5 (2026-12-11): open user questions recorded in the phase doc: stake policy of the new position, definition of the typical daily move, which 4 CryptoRange rebalances.
- L6 (2026-12-11): Copilot cycle 1 (18 threads) fixed in a27ae29, 06b59db, 2ef27fb: significant-digit formatting, calendar-consecutive daily move (null without pairs), shortcuts and rangeFromPrices inside usable ticks, duplicate FUND_ERC20 refused by the guard, stale previews dropped and signing rebuilt from the reviewed request, exit/quote/batch simulated with eth_simulateV1 pinned to the state block (permissions first; router balance and fees from the simulated exit; approvedForClaim read; post-exit Metaquoter quote sets minOut and impact). Live: the three Base positions simulate ok.
- L7 (2026-12-11): independent verifier on 536e022..b65e6b3 found the browser guard reading its context from the server DTO it checks (blocker) and a command-type-only whitelist; fixed in 4a71522 (context from the reviewed request; one swap and one mint; mint ticks = reviewed range; exact plan minimums) and d300985 (AERO destination shown, not measured when paid to the router). Probes A, A2 and B committed as tests.
- L8 (2026-12-11): Copilot cycle 2 (6 threads on b65e6b3) fixed in 0c0dc68 (executable pips share for quote/preview/mint, per Sourcify-verified FundsLib mulDiv; no-swap tolerance only with every needed token; NO_PRICE_PROTECTION blocker) and a75d5d6 (browser guard bound to the opened position's loaded state; preview phase reset on edit; submitted hash kept when the receipt is unknown). Live: 7485519 and 7506091 simulate ok with no blockers; 6339882 with a 50-tick range at 0.5 % slippage is now blocked by NO_PRICE_PROTECTION, as intended.
- L9 (2026-12-11): Copilot cycle 3 (last, 6 threads on 8da4a50) fixed in fe52f6c (guard requires closing commands, one mint and planned stakes; swap bound to token and encoded share; mint spends all; minimums without the 0.1% haircut; price-insensitive no-swap batches blocked) and e15ab54 (sender checked and passed before each transaction). Live: the three Base positions simulate ok with no blockers (6339882 with a 300-tick range).
