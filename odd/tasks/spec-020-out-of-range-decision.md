# Spec 020 — Out-of-range decision panel (position cockpit)
Objective: implement `specs/020-out-of-range-decision/spec.md`. Branch `feat/spec-020-out-of-range-decision` from origin/upgrades; PR → `upgrades`.
Delivery: single PR, work-unit commits. Test runner: `pnpm test:unit` in `apps/web`.

## Specs
- S1 (FR-001) "The panel opens on any open position whose live tick is outside its range. It is also available on demand for in-range positions. It shows the side of the exit, the distance to the nearest edge in percent, and the time since the exit."
- S2 (FR-002) "The panel shows, from spec 018: the result against the capital put in (with and without AERO); the net LP result (rewards minus impermanent loss, labeled "difference vs holding"); the capital break-even price (FR-015) and the asset break-even price (FR-014), each with the percentage move needed; the pending AERO and its USD value at the current price."
- S3 (FR-003) "The panel shows the pair's chart with: the position's range overlaid; the entry price marked as "zero impermanent loss" […]; Bollinger (20, 2) and MA and EMA 7/30/99 on three timeframes, 1D, 4h and 1h, with a switch […]; the realized volatility over 24 h and 7 days. Candles come from the price history that workers store (`AGENTS.md`). Requests only read it. The current price may be read live."
- S4 (FR-004) "Return probabilities and expected days in range use a driftless model with the realized volatility of FR-003. Both windows (24 h and 7 days […]) are shown, never only the more favorable one. The model and its assumptions are named in the UI. Technical indicators are displayed as context only. They do not enter any computed recommendation […]."
- S5 (FR-005) "The panel shows the pool's break-even volatility `σ*` for the position's actual reward rate. It compares `σ*` with both realized volatility windows, using three states: below, near (within ±10%) and above. […] Reference case: `σ*` is about 79%, against 81% (24 h) and 125% (7 days)."
- S6 (FR-006) Options Wait, Re-range centered, Re-range widened toward the exit side, Re-range on a band (1h or 4h Bollinger), Exit. "For every re-range option the panel shows: the swap amount and its cost (pool fee, quoted slippage and gas); the resulting token exposure; the expected reward rate, scaled by the liquidity per dollar against the current position's measured rate; the impermanent loss at each edge and the days needed to cover each one; the expected days in range; the coverage ratio, for both volatility windows; the new capital break-even price."
- S7 (FR-007) "The panel ranks the options by coverage ratio and states the deciding numbers in one sentence. […] It never labels an option as "recommended" without the numbers that support it. The copy states that the panel is not financial advice."
- S8 (FR-008) "Every action is one Metarouter `execute` transaction as defined in phase 8." Buttons "Re-range" (one per option), "Widen range", "Exit and keep tokens", "Claim AERO", "Wait"; "Before signing, the plan is rebuilt with fresh state and simulated."; "A toggle lets the claimed AERO be swapped into the new position inside the same transaction, as an option. It is off by default".
- S9 (FR-009) "The panel shows how the user's own closed positions in the same pool and pair compare to the chosen option: their width, duration, volatility at entry, coverage ratio achieved and net LP result. […] With fewer than 10 closed positions, the copy says the comparison is a hint, not a rule."
- S10 (FR-011) "The analysis is the detail screen of a position: the position cockpit. […] Every number in it has a tooltip that states its formula, its inputs and the model assumption behind it."
- S11 (FR-012) Badge "In range" / "Near the range" (≥ 70% to touch within 24 h) / "Re-range covers" (24 h vol below `σ*`) / "Volatility above break-even" (24 h and 7 d above `σ*`) / "Unavailable" (reason code); "computed only from the numbers of this spec, never from technical indicators"; "The badge links to the matching section of the position cockpit."
- S12 (FR-010) "All identities carry `chainId`. Live reads follow spec 017 FR-006. If the price, volatility or reward rate is missing, the affected numbers show `unavailable` and their buttons are disabled."
- S13 (success) "For position 7203233, the panel reproduces the reference-case numbers within rounding."

## Tasks
| ID | Specs | Route | Status | Commit |
|---|---|---|---|---|
| T1 model: E[T], exit and touch probabilities, edge IL, coverage, σ*, realized vol, indicators | S4 S5 S13 | inline | pending | |
| T2 options, ranking sentence, badge rule | S6 S7 S11 S13 | inline | pending | |
| T3 hourly price history worker (stored, resolution `hourly`) | S3 | inline | pending | |
| T4 decision service + `GET /api/rebalance/decision` | S1 S2 S3 S9 S12 | inline | pending | |
| T5 cockpit UI in deposit detail, badge in lists, actions via phase 8 panel, i18n | S1–S12 | inline | pending | |
| T6 spec open decisions, docs, PR | all | inline | pending | |

## Log
- L1 (2026-12-11, user) "Implement specs/020-out-of-range-decision/spec.md completely and open a PR against upgrades."
- L2 Exploration: no stored hourly prices exist (only daily backfill and event prices), so 24 h / 7 d volatility and 1h/4h candles need a worker (T3). Spec 019 (`/positions`) is not built on this branch: the cockpit lives in the deposit detail, the badge in the deposits table and Overview positions. Phase 8 plan route builds rebalance only (no exit-only, no claim-only, no AERO swap). Spec 018 FR-014/FR-015 are not implemented (no stablecoin config).
- L3 Reference check (scratch script): measured rate = earned AERO USD / days open ($383 / 1.3 d = $294/d); centered re-range gives coverage 0.955 at 81% and 0.401 at 125%, σ* 79.2%; entry E[T] 1.33 d; touch within 24 h 90.8%. Matches the spec.
