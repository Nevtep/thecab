# Spec 020 decisions delegated by the product owner (2026-12-11)

Objective: implement the delegated decisions of `specs/020-out-of-range-decision/spec.md`. Branch `aero/s020-decisions` (from `upgrades`), one PR against `upgrades`. Runner: `cd apps/web && npm run -s test:unit`.

## Specs

- S1 (Q7, FR-002, FR-006) "Replace the `unavailable` + `break_even_price_not_implemented` with the real figures wherever the decision panel shows capital/asset break-even. Keep their statuses and reason codes (ahead/behind, covered_at_any_price, unreachable, not_price_dependent, volatile_asset_is_aero) and show them without rewording meaning."
- S2 (Q3, FR-012) "apply the row for \"24 h volatility at or above σ*\" regardless of the 7-day value ... mark the case so the UI can say the 7-day window disagrees (a note, not a new badge). Record it as a spec amendment."
- S3 (Q5, FR-003) "a window whose newest stored hour is older than 6 hours counts as missing (`volatility_window_stale`)".
- S4 (Q2, Q6, Q4, Q8-Q12) Q2 keep dividing by time open, fees and non-AERO rewards stay out, document. Q4 keep 24 h only. Q6 keep claimed + pending, label the difference vs the spec 018 block in the UI note. Q8 keep Exit/Claim disabled (`action_not_in_rebalance_plan`), document as deferred. Q9, Q11 keep. Q10 keep 2%. Q12 not verifiable.

## Tasks

| ID | S# | Route | Status | Commit |
|---|---|---|---|---|
| T1 | S3 | inline | done (RED: stale window still ok; GREEN market tests 7) | see git log |
| T2 | S2 | inline | done (RED: badge unavailable `status_rule_not_defined`; GREEN options tests 21) | see git log |
| T3 | S1 | inline | done (service, mapper and pure-function tests) | see git log |
| T4 | S1-S4 (spec text, notes, i18n) | inline | done | see git log |

## Log

- L1 2026-12-11: the owner delegated Q2-Q12; decisions and reasons are recorded in the spec's decision list.
- L2: the "where you stand" capital break-even was already wired to the deposit figures; what was still unimplemented was the per-option new capital break-even (hardcoded `break_even_price_not_implemented`) and the asset tile. Spec 019 had the same stale sentence.
- L3: T3 pure function was written before its RED run (module-level helper); service and mapper tests were run RED first.
- Risk: none for T1-T4 beyond the DecisionView shape (`capitalBreakEven`/`assetBreakEven` gained fields, `newCapitalBreakEven` added); both consumers are in this repo and typed.
