# Aero migration — Phases 1 and 2: open items
Objective: close or document with evidence every open item of `docs/aero-migration/fases/fase-1-lectura-onchain-estado-actual.md` and `fase-2-soporte-protocolo-aero.md`.
Branch: `aero/fase-1-2-pendientes` (PR → `upgrades`, never `main`). Method: `.claude/skills/aero-phase-delivery/SKILL.md`. Runner: `node --test` with tsx (`pnpm test:unit` from `apps/web`).

## Specs
Phase 1 (`fase-1-lectura-onchain-estado-actual.md`):
- S1 (acceptance) "Cantidades coinciden exactamente con la verdad on-chain; USD con el error de precio explicado."
- S2 (final audit) "Abierto: el primer criterio de aceptación; falta contrastar los precios USD contra una fuente externa y los vectores de 20 posiciones del set de verdad (F1-T1)."
- S3 (final audit) "Abierto: documentar la diferencia contra el cálculo en doble precisión (F1-T1)."
- S4 (final audit) "Abierto: verificación manual en navegador. La primera lectura en frío tarda unos 18 s (se mide en F5-T3)."
- S5 (F1-T6) "Al establecerse la sesión, consultar `/api/analysis/status`; si el último análisis completo supera 24 h [...] llamar `POST /api/analysis/start` con `mode: \"incremental\"`."

Phase 2 (`fase-2-soporte-protocolo-aero.md`):
- S6 (acceptance) "Todas las tx de F0-T1 se clasifican con su categoría y versión. *Parcial: claims, migraciones y Metarouter (mint, swap, retiro) probados con logs reales; increase, pools básicos y Relay solo con transacciones sintéticas.*" and "Fixtures reales del Metarouter: hay mint, swap y retiro; faltan add/remove de pools básicos y depósitos en Relay."
- S7 (pending) "Autopilot: recompensas reclamables (`Relay.claimable(wallet, token)` sobre `rewardTokens()`), delegación y clasificación de los movimientos (`Rebalance` del escrow sAERO, depósitos y retiros del Relay)." and "Autopilot: los Relays son una foto de 9 direcciones; el estado en vivo (`relayRewards`, `delegateTokenId`, votos por gauge) todavía no lo consume ninguna pantalla."
- S8 (pending) "Pools básicos/volátiles de Aero."
- S9 (pending) "Votos por pool en Aero: viven en el LeafVoter de cada cadena (en Base `0x382409fa…`), sin ABI cargada; el Voter raíz solo expone la asignación por cadena." and "LeafVoter: hay votos por gauge, falta el vínculo gauge → pool; los votos no se clasifican en el historial."
- S10 (open) "sAERO `createStake`, `increaseStakeAmount`, `increaseStakingPeriod` y `delegate` quedan sin clasificar."
- S11 (open) "`claimEmissions` se reconoce en todo gauge del catálogo (ver abajo); sin evidencia de stake propio el reward queda sin dueño y no suma."
- S12 (open) "Locks: `engine_v2_managed_lock_links` y los items de claims de gobernanza no guardan el escrow (requiere cambio de esquema)."
- S13 (open) "Aero: una posición solo se cierra por burn o retiro total; sin la apertura en el historial queda `unknown` (se muestra como abierta, cobertura parcial). Aerodrome sigue cerrando ante un decrease parcial (lo cubre F3, B-4)."
- S14 (open) "Las filas de depósito no suman fees en `totalRewardsUsd` y los totales de pool sí (comportamiento previo; requiere decisión)."
- S15 (open) "Para la dirección que migra: el capital y los rewards pasan a la posición nueva, así que el pool anterior muestra capital 0 y retorno vacío."
- S16 (F2-T6 limit) "Mint o increase pagados en ETH nativo quedan parciales (sin probar)."
- S17 (F2-T6 limit) "Pre-existente (Aerodrome): 9 retiros de gauge del fixture envían AERO que no se cuenta como reward."
- S18 (catalog) "Los logs del registro en los tests son sintéticos (codificados con las firmas verificadas): falta una prueba con logs reales y contra HyperSync."
- S19 (catalog limit) "Los needs de definición de pool ya marcados sin resolver no se reintentan solos (sin probar contra una base)." and "como en cualquier fallo de clasificación, una corrida incremental posterior no vuelve a leer esas páginas (sin probar contra un worker)."
- S20 (data) "Las filas ya guardadas no se limpian solas: los eventos Aero previos requieren reclasificación y las tablas contables `engine_v2_*` solo agregan filas." and "No se probó contra una base ni un worker de Trigger.dev, y no se corrió el build del bundle."
- S21 (data) "Pre-existente (Aerodrome): quedan lotes residuales de NFTs de posición y los rewards sin precio figuran como `full`."

## Tasks
(filled per task: ID — S# — route — status — commit)

## Log
- L1 Deliver every open item of phases 1 and 2 (user roadmap, 2026-12-10)
- L2 2026-12-11 Mapping (read-only explorer) of S1–S21 against the code and later phase docs: S5, S8, S13, S17 already met; S4 user-only; S14, S21 user decisions; implementation candidates S2/S3, S6, S7 (static relay list), S9, S10, S18, S19.
