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
- [x] T1 Extract the pure position-quantity history from the overview builder (shared state, one implementation) — S4 — inline
- [x] T2 Engine: wallet balances by day + daily asset quantity builder (pure) — S2, S6 — inline
- [x] T3 Materializer surface `asset_quantities` wired in the wallet recompute — S2, S3 — inline
- [x] T4 Read model reader + FR-001 series and change in the wallet-result service — S3, S4 — inline
- [x] T5 FR-005 shadow portfolio from the stored start quantities — S5 — inline
- [x] T6 Mapper, UI, i18n, spec 022/017 docs — S4, S5 — inline

## Log
- L1 (2026-12-11, user, verbatim in task): the task text above.
- L2 Design decisions (all by the specs, no heuristic added):
  - Storage: read model surface `asset_quantities` in `engine_v2_read_model_rows` instead of a new table. Reason: it is the existing pattern for derived wallet data (`balance_check`), is atomically replaced with the other surfaces, already carries chainId, coverage and evidence, and needs no migration. A token row keeps only change days, so size stays small; the reader expands days.
  - Source of quantity: wallet balance from the rebuild the balance check already validates against the chain (reused through `applyTransactionToBalances`), plus position principal from the same pure builder the overview uses (extracted to `position-quantities.ts`, one implementation). No price input at all, so an unpriced idle balance keeps its quantity.
  - LP shift: not reconstructed. The position part is its last recorded event quantity and is flagged `asset_quantity_position_basis`. Reconstructing the shift between events would be a new quantity rule (FR-001 forbids it) and needs historical RPC; recorded as open question 3.
  - Locks: excluded and flagged (`asset_quantity_lock_excluded`), because lock amounts over time are not in a read model; dropping AERO into a lock would otherwise look like a loss.
  - Failure: a run that cannot load the history keeps the previous rows (surface not in the recompute scope), unlike balance_check which is cleared; losing a history to a transient read error is worse than a stale one, and `asOfDay` shows its age.
  - Series end: no carry-forward past the stored day; the range past it is `partial` (`asset_quantity_history_not_current`).
  - Shadow: same-token flows; unavailable when it would need a rule about which token to sell (open question 4).
  - Assets listed: held now, plus assets a position held in the range, so a spam airdrop in the idle ledger never becomes an "underlying asset".
- L3 Checks: unit suite 2046 pass (baseline 2013), tsc clean, i18n parity passed, ds:check unchanged (2 pre-existing files). Not run: browser, real wallet, a database migration (none needed), a Trigger run.
