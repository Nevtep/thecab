# Feature Spec 022: Wallet Result In Underlying Assets

**Status**: Implemented (2026-12-11; see "Implementation notes"). The stored daily quantity history closed open question 2 the same day; its limits are listed under "Quantity history (engine task)". **Depends on**: spec 016 (engine v2 cash flows and read models), spec 017 (FR-012 underlying asset quantity accounting), spec 018 (AERO break-even, FR-011 portfolio break-even), Aero migration phase 6 (F6-T5 bridges).

## Goal

Let each user judge the strategy in the assets they hold, not only in USD. This restates product spec §1.2 ("Underlying asset quantity accounting") for the wallet as a whole. The Cab must show, month by month:

- whether each underlying asset's quantity rose, fell or held;
- whether the withdrawals came out of what the strategy earned or out of capital;
- the strategy result measured in one reference asset the user chooses, with the market effect separated out;
- the AERO price at which selling the earned AERO pays for the impermanent loss.

Nothing is fixed to particular tokens. Every figure comes from the pools and tokens each wallet actually holds.

## Motivation

A profitability review of the reference wallet (July to December 2026) gave opposite answers depending on how it was measured:

- In USD, the wallet looked like it was losing capital, because its underlying assets (BTC and ETH) fell sharply in the period.
- In BTC equivalents, the wallet kept its units while the withdrawals were paid from rewards.

That user's underlying assets are BTC and ETH. Another user, with other pools, has other underlying assets, so the metric must follow each wallet's own assets.

Two data problems also distorted the first answer:

- The Base to Ethereum and back bridge of 2026-11-12 is booked as a contribution. That inflated contributed capital and flipped the comparison against holding (`docs/aero-migration/fases/fase-6-multichain.md`, "Impacto contable observado").
- `portfolio_snapshots` holds two value series that disagree on the same day: the daily historical series and the live series. The live series excludes hidden and unpriced assets. Mixing them produced a fake drop.

The reference wallet's figures stay out of this repository at the user's request (2026-12-10).

## Definitions

- **Underlying asset**: an asset the wallet holds directly or through Aero positions, as tracked by spec 017 FR-012. Wrapped and native forms count as one asset only when the mapping is explicit (product spec §1.2), for example WETH and ETH as ETH, cbBTC as BTC exposure, and listed stablecoins as USD. Unmapped tokens are shown as themselves. Treating cbBTC as BTC is an assumption and is labeled as one.
- **Reference asset**: the single unit the wallet result is measured in. It is USD or one of the wallet's own underlying assets.
  - Default: the volatile underlying asset with the largest share of the wallet value at the end of the selected range. Stablecoins are not volatile.
  - The user can change it. The choice is stored per wallet.
- **Units** of a USD value at time *t* = value USD / reference asset price at *t*, using stored prices from `engine_v2_price_points`.
- **Wallet value**: the daily historical series in `portfolio_snapshots`. The live series is never mixed into one comparison with the historical series.
- **External flows**: `cash_in` and `cash_out` rows in `engine_v2_cash_flows`, valued at their event date. Swaps are internal and are left out.
- **Rewards**: rows on the `rewards` read-model surface, valued at claim (`usdValueAtClaim`), in all reward tokens.
- **Strategy result** for a period, in units = units at the end + units withdrawn − units contributed − units at the start. Each flow is converted at its own event date.
- **Shadow portfolio**: the wallet's token quantities at the start of the period, held without providing liquidity. It applies the same external flows on the same dates: withdrawals sell its tokens at that day's price, and contributions add the contributed tokens.

## Requirements

### Layer 1: quantity per underlying asset

- **FR-001 Asset quantities.** For each underlying asset, show the quantity held today and its daily series over the selected range, with the change over the range (up, down or flat). This answers "did I gain, keep or lose quantity of each asset?", separately from USD value.
  - Quantities come from the engine's existing per-asset quantity accounting (spec 017 FR-012). This spec adds no new quantity rule.
  - Inside an LP, quantities shift between the pair's assets as the price moves. That shift is shown as it is, not netted away.

### Layer 2: result in the reference asset

- **FR-002 Holdings in units.** Show the wallet value in the reference asset: today, and as a daily series over the selected range.
- **FR-003 Rewards against withdrawals.** A monthly table shows rewards earned and withdrawals made, in USD and in the reference asset. A month where withdrawals exceed rewards is marked "retiro de capital".
- **FR-004 Strategy result in units.** For the selected range, show the strategy result in the reference asset, split into:
  - units at the start and at the end;
  - units contributed and units withdrawn.
- **FR-005 Strategy against the shadow portfolio.** For the selected range, show the wallet value, the shadow portfolio value and their difference, in the reference asset and in USD. The difference is the value the strategy added on top of holding the same tokens. The market cancels out because both portfolios carry it, and the withdrawals cancel out because both make them.
  - The start quantities come from the engine's existing per-token quantity accounting. No new reconstruction rule is introduced.
  - If the start quantities or a price are missing, the comparison is `unavailable` with its reason. It is never estimated.
- **FR-006 AERO sell price.** The same card shows the portfolio break-even AERO price from spec 018 FR-011, under its label "a cuánto tendría que vender mi AERO para compensar la impermanencia?", next to the current AERO price. This spec adds no new break-even rule; it only places that figure here.

### Data and coverage

- **FR-007 Coverage.** Every figure carries a coverage state and reason codes, following the Strategies invariants in `AGENTS.md`.
  - A `cash_in` from a transaction the wallet did not sign (`third_party_transaction`) that has no explicit evidence of being external capital is flagged, never silently counted as a contribution.
  - While F6-T5 is open, the 2026-11-12 bridge round trip is a known distortion and is shown as such.
  - An `unresolved` cash flow makes the affected periods `partial`.
  - An underlying asset or a reference asset with no stored price for a date makes that date `unavailable` for figures that need the price. Layer 1 quantities stay visible.
- **FR-008 Data sources.** Request paths read only stored data: `portfolio_snapshots`, `engine_v2_cash_flows`, the rewards read model, the per-asset quantity accounting and stored price history (`server/prices/price-store.ts`). Historical prices are never fetched during a request (`AGENTS.md`, current-state amendment). Current prices may be fetched live under the 2026-12-07 amendment.

## Layout

- **FR-009** (user decision, 2026-12-10) The Overview shows one card that links to a detail screen.
  - The card shows the wallet in the reference asset today (FR-002), the strategy result in units for the selected range (FR-004), the AERO sell price next to the current AERO price (FR-006), and a "retiro de capital" mark if any month in the range has one (FR-003).
  - The detail screen shows the quantity per underlying asset (FR-001), the daily series in the reference asset (FR-002), the monthly rewards-against-withdrawals table (FR-003), the unit breakdown (FR-004) and the shadow portfolio comparison (FR-005).
  - The reference asset selector is on the detail screen. The card uses the stored choice.

## Out of scope

- Fixing the bridge classification. That is F6-T5.
- Explaining the gap between the historical and live value series. That needs its own bug investigation.
- Projections such as an asset reaching a given price by a given year. The Cab shows measured results, not forecasts.

## Acceptance

- In the reference wallet (BTC and ETH as underlying assets, plus stablecoins and AERO), the default reference asset is the volatile asset with the largest share at the end of the range.
- Once the bridge round trip is no longer counted as a contribution, FR-004 with BTC as reference asset, for 2026-07-09 to 2026-12-08, matches the manual calculation from the same tables: start units, end units, units withdrawn and zero units contributed.
- Each month's FR-003 row matches the monthly sums of the rewards read model and of `cash_out`.
- A wallet whose pools hold none of BTC or ETH shows its own underlying assets in FR-001 and defaults the reference asset to one of them.
- Changing the reference asset changes FR-002 to FR-005 only. FR-001 quantities stay the same.
- With the bridge still misclassified, the affected periods show the FR-007 flag instead of a confident figure.
- FR-006 shows the same price as spec 018 FR-011 for the same wallet.

## Implementation notes (2026-12-11)

- API: `GET /api/wallet/overview/wallet-result?walletAddress=&chainId=&range=` and `POST /api/wallet/overview/wallet-result/reference-asset` (session wallet only). Server code in `apps/web/src/server/overview/wallet-result/`; UI in `apps/web/src/features/overview/wallet-result/` and `/overview/wallet-result`.
- The reference asset choice is stored in `user_preferences` with key `walletResultReferenceAsset`, per wallet and chain, with one `insert ... on conflict` on `user_preferences_scope_key_uidx`. No migration. The stored reference prices are read from the UTC day start of the range.
- Explicit mappings come from the chain configuration only: the native coin and the chain's wrapped token as ETH when the native coin is ETH, and the configured `cbBTC` as BTC, labeled `cbbtc_as_btc_assumption`. Every other token, stablecoins included, is shown as itself.
- FR-001 today's quantities come from the shared live read (open positions, basic pools, idle wallet balances and locks). The shared reader also loads decimals and the current price of idle-only tokens (and of the native coin's price token). Balances carried from an earlier read date the quantities with the oldest read and are flagged `wallet_result_live_stale`; the detail screen shows the read time. Pending fees and emissions are not held yet and are left out. Legacy AERO and new AERO are shown as separate tokens, because no explicit quantity mapping merges them.
- FR-001 daily series and range change: served from the stored quantity history (next section). Without stored rows they are `unavailable` (`asset_quantity_history_missing`), and today's quantities stay visible.
- FR-002 "today" is the last day of the daily historical series, so it is never mixed with the live series.
- FR-003 compares withdrawals and rewards in USD. Rewards keep the rewards read model's owner and coverage: excluded rewards are shown apart and not counted, rewards with an unresolved or unavailable owner are not counted and flag the month (`wallet_result_reward_owner_unresolved`), and partial rewards flag it (`wallet_result_reward_partial`). When an unpriced or unresolved amount could change the answer, the mark is not asserted. An unpublished rewards surface is unknown, not zero (`wallet_result_rewards_unavailable`). The calendar runs from the start of the requested range (for full history, the earliest snapshot or activity) through today.
- A daily snapshot whose metadata keeps a balance with `valueUsd: null` (`underlyingTokenBalances` or `idleTokens`) is not a full valuation: its units are unavailable (`wallet_result_snapshot_unpriced`). Follow-up outside this spec: the daily snapshot writer stores an unpriced idle balance as `valueUsd: 0` (`computeSnapshots.ts`, idle tokens) and a day without deployed prices falls back to the current deployed value, so that evidence is lost before it reaches this screen; fixing it is an engine change that needs a re-analysis.
- FR-004 boundary (assumption): a daily snapshot is taken as the value at the end of its UTC day, so a flow on the start day is already inside the start value and a flow on the end day is counted.
- FR-005: computed from the stored start quantities (next section). Without them it is `unavailable` (`shadow_start_quantities_missing`). It is never estimated.
- FR-006 shows `averageBreakEvenPriceUsd` of the spec 018 portfolio view (FR-011), next to its current AERO price.
- FR-007 flags: `wallet_result_contribution_unsigned` (a `cash_in` with `third_party_transaction`, still counted in "units contributed" and shown apart), `wallet_result_unresolved_cash_flow`, `wallet_result_bridge_pending` (a bridge leg whose coverage is not `full`), `wallet_result_reference_price_missing`, `wallet_result_flow_value_missing` and `wallet_result_reward_value_missing`. The 2026-11-12 round trip shows up through the first two, with no transaction-specific rule.

## Quantity history (engine task, 2026-12-11)

Decision of the product owner's delegate: open question 2 is a new engine task, and it is done. Reasons are in the PR and in `odd/tasks/aero-s022-quantity-history.md`.

- **Storage.** A new read model surface `asset_quantities` in `engine_v2_read_model_rows` (no migration), rebuilt by every analysis together with the other surfaces of the wallet (`engine-v2-account-chronological`), like `balance_check`. One `asset_quantities:summary` row and one `asset_quantities:<tokenAddress>` row per token, each with `chainId`, a coverage state and reason codes. A token row keeps its quantity only on the days it changes; a day without a point holds the previous quantity. A run that cannot read the history keeps the previous rows.
- **Quantity of a token on a day** (end of the UTC day) = the wallet balance rebuilt from the observed movements (the rebuild the balance check compares with the chain, fees included) + the principal held inside open positions (`position-quantities.ts`, shared with the overview history builder). No price is read: a quantity is known when its value is not, and an unpriced idle balance is never turned into a value of 0.
- **Known limits, flagged and never netted away or estimated.**
  - `asset_quantity_position_basis`: inside an open pool or strategy the quantity is the one of the position's last recorded event. How the pool shifted the pair since is not stored (it needs a historical on-chain read, which is not a request path and was not approved). Today's live quantities do show the shift.
  - `asset_quantity_lock_excluded`: AERO locked in a governance lock leaves the wallet balance and is not counted.
  - `asset_quantity_native_fee_missing`, `asset_quantity_unconfirmed_receipts`, `asset_quantity_wallet_differs_from_chain`, `asset_quantity_decimals_unknown`: as named. A token with unknown decimals is listed in the summary and left out.
  - Strategy share tokens and basic pool LP tokens stand for a position, not for an asset: they are not rows.
- **FR-001 series and change.** Tokens are grouped by the same explicit mapping as today's quantities. Assets listed: the ones held now and the ones a position held on a day of the range. The series stops at the last stored day (`asset_quantity_history_not_current` when the range goes past it); the change compares the first and the last day of the series (flat only for rounding noise).
- **FR-005 shadow portfolio.** Start quantities are the stored quantities at the end of the first day of the daily series (the same boundary as FR-004). Each `cash_in` after that day adds the token and amount its cash flow row records; each `cash_out` removes them. Value = quantities at the last day's stored prices (the native coin at its price token). Wallet value is the last day of the daily historical series. `unavailable` with a reason when: no start quantities, a flow with no token or amount (`shadow_flow_token_missing`), a withdrawal of a token the shadow does not hold (`shadow_withdrawal_exceeds_holdings`), a held token with no stored price (`shadow_token_price_missing`), or an unpriced wallet day. Flags of the quantities and of the cash flows make it `partial`.
- **Assumption to confirm.** "Withdrawals sell its tokens" is read as: the shadow gives up the token the wallet paid out, in that quantity. The spec does not say which token the shadow would sell when it did not hold the paid token; choosing one would be a heuristic, so that case stays `unavailable`.

## Open questions

1. **Stablecoin list per chain** (spec 018 open decision 6). *Decided*: on Base, USDC, USDT and DAI are USD stablecoins, so the default reference asset is the volatile asset with the largest value. Chains without a list keep USD with `stablecoin_list_unconfigured`.
2. **Per-asset quantity history.** *Decided and done (2026-12-11)*: a new engine task stores a daily quantity per asset (section "Quantity history"). It needs one analysis run per wallet to publish; until then the figures stay `unavailable` with `asset_quantity_history_missing`.
3. **Quantity inside open pools between events.** The history keeps the quantity of the last recorded event. Showing the shift day by day needs historical on-chain position reads in a worker. Is that wanted?
4. **Which token the shadow sells** when a withdrawal is paid in a token it did not hold (see the assumption above).
