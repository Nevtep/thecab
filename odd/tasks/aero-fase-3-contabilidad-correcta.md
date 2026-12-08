# Aero migration — Phase 3: correct accounting
Objective: fix the existing accounting in place so results are correct and reconcile across screens. Plan: `docs/aero-migration/fases/fase-3-contabilidad-correcta.md`, `01-informe-calculos-the-cab-vs-cryptorange.md` (B-1…B-16), `specs/017-aero-protocol-support/spec.md`, product spec §2.7–§2.8.
Branch: `aero/fase-3-contabilidad-correcta` (PR → `aero-migration`, never `main`). Delivery: feature-branch-chain (D12). Method: `.claude/skills/aero-phase-delivery/SKILL.md`. Checks: its `references/checks.md`.

## Specs
- S0 (F3-T0, critical, first) "no puede haber dos tablas de precios. Una sola tabla (`engine_v2_price_points`), un solo camino de escritura y todos los procesos leyendo de ahí." `price_points` is dropped by a migration; no double read remains. Eight-step order in the phase doc.
- S1 (F3-T1) "cada hipótesis queda como \"confirmado\" (con test RED) o \"descartado\" (con evidencia)." Hypotheses B-4 and B-9.
- S2 (F3-T2, B-1…B-3) "`currentValueUsd = Σ depósitos abiertos (LiveSnapshot) + Σ estrategias activas (snapshot, por shares) + Σ residuales abiertos`." "Depósito abierto: valor actual del snapshot, nunca el último retiro."
- S3 (F3-T3, if B-4 confirmed) Closed table `eventType → efecto`; "Stake/unstake = cambio de custodia"; "cerrado solo si `liquidity_after == 0`".
- S4 (F3-T4, B-6, REW-6) Collected fees, collected emissions and governance separated from pending; "Cero explícito (hay evidencia de que no hubo) vs. `unresolved`."
- S5 (F3-T5, B-11…B-14) `investedDays`, time-weighted average capital, APR `unavailable` with reason when coverage is not `full`; IL and price effect with a closing identity test.
- S6 (F3-T6, B-8, OVR-2) Residuals and rebalancing exactly as product spec §2.7–§2.8: "este plan no agrega condiciones". No time windows.
- S7 (F3-T7, GOV-2, 3, 5, 6, 7) Lock amount and veAERO from the snapshot, votes per epoch, real units, evidenced attribution.
- S8 (F3-T8, B-5) "Sumas monetarias sin `Number` sobre strings".
- S9 (F3-T9) `accounting:reconcile <wallet>` command and test with the four invariants of the phase doc.
- S10 (Pendientes 2026-12-07) Moving a stake to Autopilot is not a withdrawal; transferred strategy shares leave no exposure in the source and no negative shares in the destination; review manual deposits shown open that the wallet no longer owns; reconcile residual inventory up to the snapshot block.
- S11 (acceptance) RED→GREEN per confirmed bug; the four invariants pass or fail with a documented reason; differences against the baseline explained by bug ID; independent verifier (needs the user's authorization to spawn it).

## Tasks
- [x] T0 One price table — S0 — inline — done, migrated and tested locally (L10), request fetch removed (L11); deviation: deposit one-price-per-day
- [ ] T1 Verify B-4 and B-9 — S1
- [ ] T2 Current value of pools and strategies — S2
- [ ] T3 Event effect table — S3
- [ ] T4 Rewards and pending — S4
- [ ] T5 Derived metrics — S5
- [ ] T6 Residuals and rebalancing — S6
- [ ] T7 Governance — S7
- [ ] T8 Decimal arithmetic — S8
- [ ] T9 Reconciliation — S9
- [ ] T10 Pending items — S10
- [ ] T11 Audit, PR, review cycles — S11

## Log
- L1 (2026-12-07, user, verbatim): "Convertí la metodologia de desarrollo que venimos usando para cada fase en un skill que aplique la metodologia que venis usando [...] Luego ejecutalo para continuar la fase 3". Method steps given: "tomar el plan de la fase y tareas y hacer odd", "completar todas las tareas de la fase y auditar los requerimientos especificados contra el código desarrollado", "pushear la rama y abrir el pr", "realizar hasta 5 ciclos de revision con copilot [...]". Skill committed in 1c9bdb4. PR #4 merged before branching (9982905).
- L2 (2026-12-07, evidence): reference trace from app routes, Trigger tasks and scripts. Live writers of `price_points`: `upsertOverviewPricePoint`, `backfillWalletDailyPrices`, `hydrateHistoricalPoolPrices`. Live readers: `overview.repository.ts` (including the SQL in `readOverviewRealizedRewardEvents`), `backfill-wallet-daily-prices.ts`, `deposit-read-models.ts`, `pool-read-models.ts`, `priced-tokens.repository.ts`. No caller: `classifyRunLedgerEvents` (`enginePersistence.ts`). Only a manual script: `computeSnapshots` (`rebuild-analysis-snapshots.ts`). Request path `GET /api/wallet/overview/chart` → `getRecentOverview` → `hydrateCurrentPriceLookup` calls the price provider and writes `price_points`, against AGENTS.md "Explorers and prices stay out of request paths."
- L3 (2026-12-07): pending user decision: the read rule over the single table. Copied rows do not collide (`daily` and `spot` stay distinct from `historical`), so precedence is a read-time rule. Proposed: the resolved price closest in time to the valued moment, whatever its resolution.
- L4 (2026-12-07, carried from `aero-overview-pools-fixes.md`): strategy return is inflated because shares received by transfer carry no cost (the whole withdrawal shows as return). Added to the phase pending list.
- L5 (2026-12-07, user, verbatim): "si usá tu propuesta" (read rule of L3).
- L6 (2026-12-07, evidence): one store (`server/prices/price-store.ts`), rule in `closest-price.ts` (RED then GREEN). Migrations 0018 (confidence column, working unique index, dedupe, copy) and 0019 (drop `price_points`), rehearsed on a throwaway Postgres 16: 5582 rows copied, 1404 → 420 engine rows (984 exact duplicates), 49 tokens. Dead `classifyRunLedgerEvents`, `persistResolvedRewardEvents` removed. Behavior change: a daily point values the day at its close (next midnight price). 1048 tests, tsc, i18n clean; lint at base. Not run: the migrations on the dev database, a Trigger worker, the screens. Deviation: `deposit-read-models.ts` keeps one price per day. Open: the chart request still fetches prices from the provider.
- Risk: item 1 (migration that deletes duplicate rows and drops a table).
- L7 (2026-12-07, user, verbatim): "Sí, lanzalo" (independent verifier). Result on 430c671: one blocker (the chart spread an isolated price of another resolution over the whole range) and four notes. Fixed with a RED test: the cached chart series now needs prices of the range's resolution; `computeSnapshots` series follows the read rule; same-instant ties ordered by resolution; stale comment. Left as noted: 0018 `ON CONFLICT DO NOTHING` could drop rows only with data no writer produces; specs 008/010/016 data models still name `price_points`. Verifier confirmed on a copy of the dev prices that no `price_points` row is lost or altered.
- L8 (2026-12-07, user): "detuve el server local, aplicaria todas las mgraciones sobre la base local y pasaria a esta rama y testearia todo local, avisame cuando quieras que haga la prueba."
- L9 (2026-12-07, verification): recheck on cf5ec64 confirms the blocker fixed (real Postgres, provider mocked). Remaining pre-existing advisory: `fillMissingBucketPrices` still backfills days before the first stored price of a series. Verifier scratch removed. Waiting for the user's local test (migrate, analysis, screens).
- L10 (2026-12-07, user, verbatim): "creo que está bien, no se de dondete estas confundendo los rangos temporales el grafico de evolucion muesrtra 30 dias, 90 dias, y full" / "me parece que los numeros estan correctos". The chart ranges are 30d, 90d and full history; my 24h/7d request was wrong. Evidence: migrations applied to the dev DB; incremental run complete; read models compared with the pre-migration dump: same row counts, same 1187 transactions, same valued-field counts, sums differ by under 0.01%. Observed, pre-existing: net portfolio card includes governance locks, chart does not.
- L11 (2026-12-07, user, verbatim): "Sí, va así", to: current prices are still fetched on load with a short cache and AGENTS.md is amended to allow only that; historical chart prices move to the analysis and the screen only reads stored ones. Done with a RED test. Coverage: the analysis backfills daily prices for moved tokens with a known price; on the dev DB 14 of 15 such tokens have daily rows. A token without a series keeps the value its analysis snapshot stored and marks the chart partial. Not run: the screens after this change.

