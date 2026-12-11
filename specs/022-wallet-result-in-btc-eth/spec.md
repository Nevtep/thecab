# Feature Spec 022: Wallet Result In BTC And ETH

**Status**: Draft. **Depends on**: spec 016 (engine v2 cash flows and read models), spec 018 (AERO break-even, FR-011 portfolio break-even), Aero migration phase 6 (F6-T5 bridges).

## Goal

Let the user judge the strategy in the units they want to accumulate (BTC and ETH), not only in USD. The user lives on monthly withdrawals and also wants to grow their BTC and ETH holdings by 2029. The Cab must show, month by month:

- whether the withdrawals came out of what the strategy earned or out of capital;
- how many BTC and ETH units the wallet holds, with the market effect separated out;
- the AERO price at which selling the earned AERO pays for the impermanent loss.

## Motivation

A profitability review of the reference wallet (July to December 2026) gave opposite answers depending on how it was measured:

- In USD, the wallet looked like it was losing capital, because BTC and ETH fell sharply in the period.
- In BTC equivalents, the wallet kept its units while the withdrawals were paid from rewards.

Two data problems also distorted the first answer:

- The Base to Ethereum and back bridge of 2026-11-12 is booked as a contribution. That inflated contributed capital and flipped the comparison against holding (`docs/aero-migration/fases/fase-6-multichain.md`, "Impacto contable observado").
- `portfolio_snapshots` holds two value series that disagree on the same day: the daily historical series and the live series. The live series excludes hidden and unpriced assets. Mixing them produced a fake drop.

The reference wallet's figures stay out of this repository at the user's request (2026-12-10).

## Definitions

- **BTC equivalents** of a USD value at time *t* = value USD / BTC price at *t*. **ETH equivalents** use the ETH price the same way. On Base, cbBTC and WETH prices from `engine_v2_price_points` stand in for BTC and ETH. Treating cbBTC as BTC is an assumption and is labeled as one.
- **Wallet value**: the daily historical series in `portfolio_snapshots`. The live series is never mixed into one comparison with the historical series.
- **External flows**: `cash_in` and `cash_out` rows in `engine_v2_cash_flows`, valued at their event date. Swaps are internal and are left out.
- **Rewards**: rows on the `rewards` read-model surface, valued at claim (`usdValueAtClaim`), in all reward tokens.
- **Strategy result** for a period, in units *u* (BTC or ETH equivalents) = units at the end + units withdrawn − units contributed − units at the start. Each flow is converted at its own event date.
- **Shadow portfolio**: the wallet's token quantities at the start of the period, held without providing liquidity. It applies the same external flows on the same dates: withdrawals sell its tokens at that day's price, and contributions add the contributed tokens.

## Requirements

- **FR-001 Holdings in units.** The Overview shows the wallet value in BTC equivalents and in ETH equivalents: today, and as a daily series over the selected range.
- **FR-002 Rewards against withdrawals.** A monthly table shows rewards earned and withdrawals made, in USD and in BTC and ETH equivalents. A month where withdrawals exceed rewards is marked "retiro de capital".
- **FR-003 Strategy result in units.** For the selected range, show the strategy result in BTC and in ETH equivalents, split into:
  - units at the start and at the end;
  - units contributed and units withdrawn.
- **FR-004 Strategy against the shadow portfolio.** For the selected range, show the wallet value, the shadow portfolio value and their difference. The difference is the value the strategy added on top of holding the same tokens. The market cancels out because both portfolios carry it, and the withdrawals cancel out because both make them.
  - The start quantities come from the engine's existing per-token quantity accounting. No new reconstruction rule is introduced.
  - If the start quantities or a price are missing, the comparison is `unavailable` with its reason. It is never estimated.
- **FR-005 AERO sell price.** The same panel shows the portfolio break-even AERO price from spec 018 FR-011, under its label "a cuánto tendría que vender mi AERO para compensar la impermanencia?", next to the current AERO price. This spec adds no new break-even rule; it only places that figure in this panel.
- **FR-006 Coverage.** Every figure carries a coverage state and reason codes, following the Strategies invariants in `AGENTS.md`.
  - A `cash_in` from a transaction the wallet did not sign (`third_party_transaction`) that has no explicit evidence of being external capital is flagged in the table, never silently counted as a contribution.
  - While F6-T5 is open, the 2026-11-12 bridge round trip is a known distortion and is shown as such.
  - An `unresolved` cash flow makes the affected periods `partial`.
- **FR-007 Data sources.** Request paths read only stored data: `portfolio_snapshots`, `engine_v2_cash_flows`, the rewards read model and stored price history (`server/prices/price-store.ts`). Historical prices are never fetched during a request (`AGENTS.md`, current-state amendment). The current BTC and ETH prices may be fetched live under the 2026-12-07 amendment.

## Out of scope

- Fixing the bridge classification. That is F6-T5.
- Explaining the gap between the historical and live value series. That needs its own bug investigation.
- Projections such as "BTC at a given price in 2029". The Cab shows measured results, not forecasts.

## Acceptance

- In the reference wallet, once the bridge round trip is no longer counted as a contribution, FR-003 for 2026-07-09 to 2026-12-08 matches the manual calculation from the same tables: start units, end units, units withdrawn and zero units contributed.
- Each month's FR-002 row matches the monthly sums of the rewards read model and of `cash_out`.
- With the bridge still misclassified, the affected periods show the FR-006 flag instead of a confident figure.
- FR-005 shows the same price as spec 018 FR-011 for the same wallet.

## Layout

- **FR-008** (user decision, 2026-12-10) The Overview shows one card that links to a detail screen.
  - The card shows the wallet in BTC and ETH equivalents today (FR-001), the strategy result in units for the selected range (FR-003), the AERO sell price next to the current AERO price (FR-005), and a "retiro de capital" mark if any month in the range has one (FR-002).
  - The detail screen shows the daily series (FR-001), the monthly rewards-against-withdrawals table (FR-002), the unit breakdown (FR-003) and the shadow portfolio comparison (FR-004).
