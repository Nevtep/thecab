# Spec 022 — stored daily quantity per underlying asset (engine task)
Objective: close spec 022 open question 2 (decision: yes, new engine task). Branch: `aero/s022-quantity-history` (PR to `upgrades`, never `main`). Delivery: single PR, work-unit commits. Runner: `node --test` with tsx (`npm run -s test:unit` from `apps/web`).

## Specs
- S1 (task) "FR-001's daily series and change, and FR-005's start quantities, need the engine to store a daily quantity per asset (spec 017 FR-012). Should that be a new engine task? Until then those figures stay `unavailable`." Decision taken: yes.
- S2 (task) "materialize a daily quantity per underlying asset per wallet and chain from the analysis, with `chainId` in every identity, coverage state and reason codes when partial".
- S3 (task) "the read model/API that serves it" (request paths DB-only).
- S4 (spec 022 FR-001) "show the quantity held today and its daily series over the selected range, with the change over the range (up, down or flat)" and "Inside an LP, quantities shift between the pair's assets as the price moves. That shift is shown as it is, not netted away."
- S5 (spec 022 FR-005) "The start quantities come from the engine's existing per-token quantity accounting. No new reconstruction rule is introduced. If the start quantities or a price are missing, the comparison is `unavailable` with its reason. It is never estimated."
- S6 (task) "Idle unpriced balances must not become value 0: quantity is known even when price is not."
- S7 (AGENTS.md) "Prefer visible uncertainty over fabricated values"; "Request-time ... APIs must read from normalized tables or read models only".

## Tasks
- [ ] T1 Extract the pure position-quantity history from the overview builder (shared state, one implementation) — S4 — inline
- [ ] T2 Engine: wallet balances by day + daily asset quantity builder (pure) — S2, S6 — inline
- [ ] T3 Materializer surface `asset_quantities` wired in the wallet recompute — S2, S3 — inline
- [ ] T4 Read model reader + FR-001 series and change in the wallet-result service — S3, S4 — inline
- [ ] T5 FR-005 shadow portfolio from the stored start quantities — S5 — inline
- [ ] T6 Mapper, UI, i18n, spec 022/017 docs — S4, S5 — inline

## Log
- L1 (2026-12-11, user, verbatim in task): the task text above.
