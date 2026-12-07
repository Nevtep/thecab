# Aero migration — Phase 2: Aero protocol support in the pipeline
Objective: the existing pipeline classifies Aero transactions, keeps Aerodrome history unchanged and links identities across both only with evidence. Plan: `docs/aero-migration/fases/fase-2-soporte-protocolo-aero.md`, `contratos-y-tx-aero.md`, `02-decision-estado-actual-en-vivo.md`, `specs/017-aero-protocol-support/spec.md`.
Branch: `aero/fase-2-protocolo-aero` (PR → `aero-migration`, never `main`). Delivery: feature-branch-chain (D12). Tests (from `apps/web`): `npm run -s test:unit`, `npx tsc --noEmit`, `npm run -s i18n:check`, `npm run -s lint` (3 errors already on the base).

## Specs
- S1 (F2-T0, F2-T1) "Cargar los ABIs verificados en F0-T1 al `abi-registry` (DB-first, ya existente) con `protocolVersion` y rango de bloques." "Tests: decodificación de las tx de F0-T1 (input + logs) sin ABIs descargados en runtime para esos contratos." Unverified contracts (4 CLGauge, V2Gauge, `0x5b14d6D1…`) get no invented ABI. Metarouter source is licence-restricted: copy ABIs and command ids only, never source code.
- S2 (F2-T2) "`classifyBaseTransaction` y clasificadores de gobernanza/depósito/estrategia despachan por `(dirección, protocolVersion)`." "Cada `DomainEvent` guarda `protocolVersion` en metadata y evidencia." Existing taxonomy is reused; new types only where evidence shows them.
- S3 (FR-004) Metarouter `execute` is classified by logs and the verified command table; "unknown commands stay `unresolved`". A batch keeps every operation it contains. A protocol call is never turned into capital out by a fallback.
- S4 (FR-005) "`claimEmissions` rewards count only AERO received by the user's wallet; the Splitter share is excluded." xAERO is an intermediate step.
- S5 (F2-T3, FR-003) "Con evidencia: crear vínculo `entity_link` `migrated_from` … el accounting trata el cambio como **traslado** (hereda costo base y rewards históricos). Sin evidencia: la entidad nueva queda con cobertura `partial` y motivo `migration_link_unresolved`, visible en pantalla. No se enlaza por pool + ventana de tiempo." Migrations are neutral events; leftovers returned are principal withdrawals, not rewards; fees = `Collect − Decrease`.
- S6 (F2-T4, FR-002) "los eventos con `protocolVersion = aerodrome` se calculan y muestran igual que hoy". Gate: per-transaction snapshot of the Aerodrome fixture, not only totals.
- S7 (F2-T5, FR-009) "Workers de pool/token/lock-state/estrategia usan el registro versionado (no direcciones fijas de Aerodrome)." Legacy AERO and new AERO are priced by their own token; one economic asset only from `LiquidMigrated`.
- S8 (Pendientes) "`accountManualDeposits` identifica depósitos conocidos solo por `tokenId`; debe incluir el position manager antes de contabilizar el NPM nuevo."
- S9 (Pendientes) "Autopilot: recompensas reclamables (`Relay.claimable(wallet, token)` sobre `rewardTokens()`), delegación y clasificación de los movimientos (`Rebalance` del escrow sAERO, depósitos y retiros del Relay)." The Relay `Rebalance` event is not the user rebalancing procedure.
- S10 (Pendientes) "Pools básicos/volátiles de Aero." "Votos por pool en Aero: viven en el LeafVoter de cada cadena (en Base `0x382409fa…`)".
- S11 No invented heuristics (AGENTS.md): no ownership by pool and time window; every identity carries `chainId`; a rebalance is a user procedure, not a protocol operation (product spec §2.7–§2.8, accounted in Phase 3). Wallets are analyzed one address at a time. No Playwright/E2E.
- Out of scope: F2-T6 direct NPM/gauge interactions (user decision 2026-12-06: nice to have, outside the plan).

## Tasks
- [x] T1 Per-transaction classification snapshot of the Aerodrome fixture, taken before any change — S6 — delegated (context backstop) — commit ebb17fc
- [ ] T2 Verified Aero ABIs, Metarouter command table and real decodable tx fixtures — S1 — delegated — commit 29e53db; pending: real Metarouter log fixtures
- [x] T3 ABI loading with `protocolVersion`, no runtime download for registry contracts — S1 — delegated — commit f035d6f
- [x] T4 Deposit identity includes the position manager everywhere — S8 — delegated — commits 2f63961, d3fc93d
- [ ] T5 Versioned dispatch and `protocolVersion` on events; two VotingEscrows resolved by address — S2 — delegated
- [ ] T6 Metarouter and `claimEmissions` classification, several events per tx — S3, S4 — delegated
- [ ] T7 Migration events and `migrated_from` links — S5 — delegated
- [ ] T8 Enrichment, materialization filters and core tokens by versioned registry — S7 — delegated
- [ ] T9 Autopilot, basic pools, LeafVoter votes — S9, S10 — delegated
- [ ] T10 Docs, acceptance criteria and audit per S# — all — inline

## Log
- L1 (2026-12-07): user request, verbatim: "si, corregí eso para que siga el spec porque no existe una transaccion de rebalanceo, es un procedimiento no una operacion de la plataforma, incluso no necesariamente se queda todo en un solo activo, a veces mi analisis puede ser \"conviene mover el rango\" y decidir rebalancear, lo que importa es la operatoria que ya describia el spec. Corregilo, commitealo pushealo directo a aero-migration y arrancá la fase 2. Para la fase 2 seguí la misma dinamica de fases anteriores, con odd, completa todas las tareas, audita contra los requerimientos, crea el pr y hacé 5 ciclos con copilot de review, trieage contra el spec fixes y resolver comentarios, auditoria extra y repetir."
- L2 (2026-12-07): F3-T6 aligned with the product spec and pushed to `aero-migration` (1ed73cd).
- L3 (2026-12-07, evidence): Blockscout answers automated clients with a Cloudflare challenge; verified sources come from Sourcify (public, contract addresses only). Verified: Metarouter, NPM, VotingEscrow, AERO, AerodromeMigration, LpMigrator, Splitter, xAERO. Not verified: the 4 CLGauges and the V2Gauge. Metarouter `Commands.sol` gives the full command table.
- L4 (2026-12-07, evidence, mapping): ABIs are fetched at runtime and nothing seeds the repo JSON into the DB; one domain event per tx today although `txEventIndex` exists; `votingEscrowAddressFromRegistry` takes the first escrow; deposit identity keyed by tokenId alone in deposit, reward and materialization code; the 534-tx regression checks totals only. The "queued run never expires" pending item is already fixed by PR #3.
- L5 (2026-12-07, evidence): T1 snapshot covers 534 transactions. T2: 19 tests; real fixtures exist for claimEmissions and migrations, none for Metarouter mint/swap because `https://mainnet.base.org` answered `eth_getLogs` with HTTP 429, so "decoder matches real logs" is not met yet. T3: 704 tests pass, tsc clean; Trigger bundle build not run. T4/T4b: Risk items 1, 3, 6; independent verification pending.
- L6 (2026-12-07, for T5-T10): `votingEscrowAddressFromRegistry` still takes the first escrow; governance lock lookups keyed by tokenId alone (`load-materialization-context.ts`, `dataview-materializers.ts`, `accounting.repository.ts`); new deposit reason codes have no i18n labels; `resolveBasicDepositAtEventTime` attributes by pool and time (S11); docs to fix in T10: Splitter share is 1/20 of the wallet mint in real claims, `0x09902477` is `claimEmissions(address,address,uint256[])`, unverified gauges with observed claims are now registered.
