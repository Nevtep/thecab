# Aero migration — Phase 3 open items
Objective: close the items phase 3 left open (`docs/aero-migration/fases/fase-3-contabilidad-correcta.md`, "Pendientes registrados (2026-12-07)", F3-T7, invariants) or leave each one partial with a visible reason.
Branch: `aero/fase-3-pendientes` from `origin/upgrades` (PR → `upgrades`). Delivery: single-pr. Method: `.claude/skills/aero-phase-delivery/SKILL.md`. Test runner: `npm run test:unit` in `apps/web`.

## Specs
- S1 "Mover un stake a Autopilot no es un retiro: los AERO pasan del sAERO de la wallet al del Relay a cambio de PT/YT."
- S2 "Revisar depósitos manuales que figuran abiertos y la wallet ya no posee (pool `0x70acdf…` en `0x0eCD…0954`)."
- S3 "Conciliar el consumo del inventario residual hasta el bloque del snapshot; mientras tanto, un pool con residual no muestra valor actual en vivo (Fase 1 lo deja persistido y fechado)."
- S4 "Las tarjetas de epoch no muestran los pools votados (F3-T7)." F3-T7: "Lock con monto y veAERO del snapshot, votos por epoch, unidades reales, atribución evidenciada, retorno estimado con base definida."
- S5 "Los 4 invariantes pasan en las wallets de referencia o fallan con motivo documentado."
- S0 (rules) No invented heuristics (`AGENTS.md`): missing evidence stays unresolved or partial. Unit/service/regression tests only. One conventional commit per task with tests and docs.

## Tasks
- [x] T1 — S1 — inline — met, pinned by tests (no RED: already met) — bacdfad
- [x] T2 — S2 — inline — partial (screen flag; closing needs a new analysis of that wallet) — 5985078
- [x] T3 — S3 — inline — partial (needs a user decision) — 168920a
- [x] T4 — S4 — inline — partial (current week live; past Relay weeks have no data) — d629d95
- [x] T5 — S5 — inline — partial (live check not run) — see L6

## Log
- L1 (user) "desarrollá todo el roadmap fase por fase con la metodología ODD; no te detengas hasta completar todo el roadmap"
- L2 (2026-12-10) T1/S1. The stored analysis of the reference wallet books the Autopilot join `0xf29a981d…` as `relay_joined` of lock 10137 with no quantity change and the lock not withdrawn; the live read skips the emptied NFT #10137 and the Relay stake #20366 absorbs its history. Already met by phase 2 T9 and phase 3 T12, so no RED; two pin tests added (governance accounting, lock series).
- L3 (2026-12-10) T2/S2. Public RPC (contract and token id only): `ownerOf` of 71663333 and 71663509 on position manager `0x8279…5b72` reverts "nonexistent token"; the stored history of `0x0eCD…0954` ends 2026-06-02 (collection run of 2026-06-02), and a reanalysis does not collect new history. RED then GREEN: a complete live read that does not find an open deposit adds `live_position_not_held` (deposits and pools), keeping the dated last analyzed value. Closing the two deposits needs a new collection of that wallet (user-run).
- L4 (2026-12-10) T3/S3. The "meanwhile" half is resolved by phase 4 U4. Consuming idle balances up to the snapshot block needs live wallet token balances, outside the live-read exception of `AGENTS.md` (positions and locks only). Open user decision recorded in the phase 3 doc.
- L5 (2026-12-10) T4/S4. Stored weeks with a wallet vote already carry `votedPools` (7 of 9 weeks of the reference wallet). RED then GREEN: the current week takes the live ballot of each lock; Aero gauges are named by the pool the `FactoryRegistry` registered them for (stored catalog, DB read); an unnamed gauge gets no pool and the card stays partial. Checked with the real LeafVoter allocations of Relay stake #20366 (7 gauges, all named). Past Relay weeks still have no pools.
- L6 (2026-12-10) T5/S5. Re-analyzed both reference wallets in process on the local DB (runs e3fd072f and 200cde0e; reanalysis, no recollection). `reconcileAccounting` database checks, 6 of 6 PASS on both; before the re-analysis the second wallet failed 7 (1 pool value, 6 pool rewards) from read models materialized with older code. The live check "pools match the live positions Overview shows" was not run (sends the wallet address to the RPC provider).
- L7 (2026-12-10) Checks: unit 1290/1290, tsc clean, eslint clean on changed files, i18n parity. Risk: item 3 (governance response epochs gain a live current-week card; coverage reason added to deposits and pools), item 6 (screens not seen).
