# Spec 022: wallet result in underlying assets

Objective: implement `specs/022-wallet-result-in-underlying-assets/spec.md`. Branch `feat/spec-022-wallet-result-underlying` (from `upgrades`), one PR against `upgrades`. Runner: `cd apps/web && pnpm test:unit`.

## Specs

- S1 (FR-001) "For each underlying asset, show the quantity held today and its daily series over the selected range, with the change over the range (up, down or flat)." "Quantities come from the engine's existing per-asset quantity accounting (spec 017 FR-012). This spec adds no new quantity rule." "Inside an LP, quantities shift between the pair's assets as the price moves. That shift is shown as it is, not netted away."
- S2 (FR-002) "Show the wallet value in the reference asset: today, and as a daily series over the selected range."
- S3 (FR-003) "A monthly table shows rewards earned and withdrawals made, in USD and in the reference asset. A month where withdrawals exceed rewards is marked \"retiro de capital\"."
- S4 (FR-004) "For the selected range, show the strategy result in the reference asset, split into: units at the start and at the end; units contributed and units withdrawn."
- S5 (FR-005) "For the selected range, show the wallet value, the shadow portfolio value and their difference, in the reference asset and in USD." "If the start quantities or a price are missing, the comparison is `unavailable` with its reason. It is never estimated."
- S6 (FR-006) "The same card shows the portfolio break-even AERO price from spec 018 FR-011, under its label \"a cuánto tendría que vender mi AERO para compensar la impermanencia?\", next to the current AERO price."
- S7 (FR-007) "Every figure carries a coverage state and reason codes" — third-party `cash_in` flagged; bridge round trip shown as a known distortion; "An `unresolved` cash flow makes the affected periods `partial`."; missing price makes that date `unavailable`, "Layer 1 quantities stay visible."
- S8 (FR-008) "Request paths read only stored data" (plus current state and current prices under the amendments).
- S9 (FR-009) "The Overview shows one card that links to a detail screen." "The reference asset selector is on the detail screen. The card uses the stored choice."
- S10 (Definitions) Reference asset: "USD or one of the wallet's own underlying assets." "Default: the volatile underlying asset with the largest share of the wallet value at the end of the selected range. Stablecoins are not volatile." "The choice is stored per wallet." Units use "stored prices from `engine_v2_price_points`". Mappings only when explicit; "Treating cbBTC as BTC is an assumption and is labeled as one."

## Tasks

| ID | S# | Route | Status | Commit |
|---|---|---|---|---|
| T1 | S1, S7, S10 | inline | done (RED module missing, GREEN 20 tests) | b2c0914 |
| T2 | S2-S5, S7, S8, S10 | inline | done (RED module missing, GREEN 11 tests) | 67f3898 |
| T3 | S6, S8, S9 | inline | done (service and route tests) | 67f3898 |
| T4 | S9 (UI card, detail, selector, i18n) | inline | done (mapper and query-key tests; UI not run in a browser) | 5b7b1ea |
| T5 | docs (spec open questions, implementation notes) | inline | done | 0d9da42 |
| T6 | Copilot cycle 1 (10 findings) | inline | done | see L5 |

## Log

- L1 (2026-12-11) "Implement specs/022-wallet-result-in-underlying-assets/spec.md completely and open a PR against upgrades."
- L2 Exploration: no stored per-asset quantity series exists (spec 017 FR-012 is not persisted; only current live amounts and idle tokens in daily snapshots). No chain-scoped USD-stablecoin list exists (spec 018 open decision 6). No request-time reader of `engine_v2_cash_flows` exists. Decision under "No invented heuristics": FR-001 today quantities come from the shared live read; the daily series and range change are `unavailable` (`asset_quantity_history_not_stored`). FR-005 is `unavailable` (`shadow_start_quantities_not_stored`). The default reference asset cannot tell stablecoins apart, so it falls back to USD with `stablecoin_list_unconfigured` until the list exists; the user can pick any asset and the choice is stored.
- L3 Checks (2026-12-11): `pnpm test:unit` 1827 pass, 0 fail; `npx tsc --noEmit -p .` clean; eslint on changed files clean; `pnpm i18n:check` parity; `pnpm ds:check` pass. Not run: the auth-gated UI in a browser (manual signoff), the acceptance comparisons against the reference wallet (they need a database read and a re-analysis after F6-T5).
- L4 Verdict per S#: S1 partial (today only; series and change unavailable by design), S2 done, S3 done, S4 done, S5 unavailable by design (never estimated), S6 done, S7 done, S8 done, S9 done, S10 partial (stored choice works; default falls back to USD until a stablecoin list exists).
- L5 (2026-12-11) Copilot cycle 1 on PR #31, 10 findings, all fixed with RED first: placeholder kept only within the same wallet and chain; unpriced snapshot balances (`valueUsd: null` in metadata) make the day unavailable in units; rewards keep owner and coverage (excluded apart, unresolved and partial flag the month); an unpublished rewards surface is unknown, not zero; the detail shows the quantity read time; the shared live reader loads idle-only token metadata and prices (existing consumers unchanged, test added); carried balances use the oldest read time and are flagged stale; the preference write is one atomic upsert; prices are read from the UTC day start; the monthly calendar follows the requested range. Checks: `pnpm test:unit` 1840 pass, tsc clean, eslint on changed files clean, i18n parity, ds:check pass. Not verified: the upsert against a real Postgres (unit test checks the statement).
