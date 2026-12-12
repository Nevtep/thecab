# Spec 021 follow-up: wrapper Withdraw amounts and decisions
Objective: persist the Mellow wrapper `Withdraw.amount0/amount1` so strategy IL works for pools with AERO as a token; close spec 021 open decisions D1-D7. Branch: `aero/s021-withdraw-amounts` (PR to `upgrades`). Runner: `npm run -s test:unit` from `apps/web`. Delivery: single PR, inline (no writer trigger).

## Specs
- S1 (D7) "The engine must persist the wrapper's `Withdraw.amount0/amount1` log amounts so strategy impermanent loss can be computed for pools with AERO as one of their tokens (today those exits are unavailable). Persist them in the engine's normalized data with chainId identity, read them in the strategy IL method, and keep the previous reason code only where the amounts are still missing (rows analyzed before the change read as "needs re-analysis", not as zero)."
- S2 (D1) "use the SAME "Impermanent loss" label as deposits, with the explanatory note the spec describes (the vault's whole result vs holding, including its internal rebalances and fees). Strings in i18n en/es."
- S3 (D2/D3) "strategies stay OUT of the spec 018 pool blocks and the wallet-wide AERO break-even. [...] Make sure the totals say they exclude strategies and nothing else changes."
- S4 (D6) "accepted; document the partial coverage gap in the UI note, do not wait for `full`."
- S5 (D4) "no reference Mellow transactions exist; leave "not verified" in the spec and say so in the PR."
- S6 "Write the reasoning in the spec's decision list (replace the open questions with the decisions) and in the PR body. Tests for engine, mapper and the strategy IL calculation including an AERO-pair case. Report what was not run."

## Tasks
- [ ] T1 Method reads persisted Withdraw amounts (AERO pair) — S1 — inline
- [x] T2 Classifier persists `wrapperWithdraws` in the event evidence; materializer passes it — S1 — inline — RED 2 fail → GREEN (classifier + materializer); the real Mellow withdrawal in the Aerodrome fixture now decodes its Withdraw log (snapshot regenerated, 1 line)
- [x] T3 i18n reason + D6 note; positions mapper check — S2, S3, S4 — inline — i18n parity passes
- [x] T4 Spec decisions D1-D7 — S5, S6 — inline

## Log
- L1 (2026-12-11) Task text above, verbatim in the Specs. Decision: no schema change, the amounts go into the event `evidenceJson` (already keyed by chainId, wallet, tx, event index), so no migration.
