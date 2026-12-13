# Feature Spec 018: AERO Break-Even Price

**Status**: Draft. **Depends on**: spec 010 (deposit lifecycle, FR-011b), spec 016 (engine v2 read models), spec 017 (Aero support, FR-006 live reads, FR-009 AERO pricing).

## Goal

For each liquidity deposit and each pool, show the AERO price at which the AERO earned by that deposit exactly pays for its impermanent loss (the LP-vs-HODL difference). Comparing that price with the current AERO price tells the user whether, at the current price, providing liquidity has beaten simply holding the deposited tokens.

## Motivation

On-chain review of three consecutive USDC/cbBTC positions on Base (tokenIds 6338802, 6730644, 7199926) showed this:

- Impermanent loss totaled about $6,075.
- The AERO earned (13,217 AERO, worth $4,452 at the claim blocks) covered it only for one position.
- The positions needed AERO at $0.843, $0.323 and $0.518 respectively to break even.

That comparison is not visible in The Cab today. The deposit screen shows rewards in USD at claim time and a "Rebalance / IL effect" in USD, but it never relates the two through the AERO quantity.

## Definitions

- **Impermanent loss (IL)**: the deposit's existing `rebalanceEffectUsd` (`apps/web/src/server/deposits/depositReturn.ts` `depositDecomposition`). It equals the value change minus the asset-price effect, that is, the LP value minus the HODL value of the deposited quantities. A negative value is a loss.
- **AERO earned**: the quantity of AERO owned by the deposit. It is the sum of the claimed AERO attributed to the deposit (claims resolved by explicit identity, spec 017 FR-005, `reward-accounting.ts` owner resolution) plus, for open deposits, the pending AERO read live (`server/live/pending.ts` `depositPending`). Legacy AERO and new AERO count as one asset only as spec 017 FR-009 allows. Quantities follow the deposit's migration chain the same way rewards USD already do. Claimed AERO stays earned by the deposit even if it is later locked, used to vote, sold or moved: ownership is set at the claim (user decision, 2026-12-10). Every earned AERO carries a break-even basis from the deposit that claimed it; moving it into a lock does not change that basis or its attribution (user decision, 2026-12-11, see open decision 8).
- **Other income (USD)**: rewards and fees owned by the deposit that are not AERO, valued as today.
- **Break-even AERO price** = `(−IL − otherIncomeUsd) / aeroEarned`, in USD per AERO.

## Requirements

- **FR-001** Each deposit view exposes `aeroBreakEven` with these fields:
  - `ilUsd`, `aeroEarned` (claimed and pending, as separate fields), `otherIncomeUsd`
  - `breakEvenPriceUsd`, `currentAeroPriceUsd`
  - `status`, `reasonCodes`
- **FR-002** `status` is one of:
  - `covered_by_other_income`: IL ≥ 0, or IL is fully paid by other income. No break-even price is shown, because any AERO price covers it.
  - `covered`: the current AERO price ≥ the break-even price.
  - `not_covered`: the current AERO price < the break-even price.
  - `no_aero`: the deposit has IL to cover but earned no AERO.
  - `unavailable`: an input is missing.
- **FR-003** IL is used only where the engine already computes it with spec-backed confidence:
  - closed deposits with a single withdrawal, valued at exit-implied prices;
  - open deposits with no withdrawal, valued live (`server/live/overlay.ts` `withLiveReturn`).
  Partial withdrawals, multiple exits, `transfer_in` and non-full coverage give `unavailable` with the existing reason codes. No new IL method is introduced (see `AGENTS.md`, "No Invented Heuristics").
- **FR-004** Pending AERO that the gauge reports only per wallet and shares across several positions (`earned_shared_across_gauge_positions`) is never split between deposits.
  - For an open deposit, the result is `unavailable` with that reason code.
  - The claimed-only figure may be shown as a separately labeled lower bound only if the UI marks it as partial.
- **FR-005** The current AERO price comes from the live snapshot (`snapshot.tokenInfo`, about 45 s cache, spec 017 FR-006). If that price is missing, `status` is `unavailable`. A stale or invented price is never used.
- **FR-006** Persisted accounting stays DB-only. The claimed AERO quantity per deposit is materialized by the engine v2 deposits read model. The pending AERO, the current price and the open-deposit IL are added at request time in the live overlay. Neither of them writes accounting.
- **FR-007** Each pool view exposes the same block, aggregated over its manual deposits:
  - Σ IL, Σ AERO, Σ other income, and the break-even computed from those sums.
  - If any included deposit is `unavailable`, the pool shows `unavailable` (or `partial` with the included count), never a confident total. Strategy-owned rewards and deposits are excluded, as in today's pool IL.
- **FR-008** The deposit detail and the pool detail show:
  - the break-even price next to the current AERO price;
  - the status;
  - the margin, `(currentPrice / breakEven − 1)` as a percentage.
  - Closed deposits are labeled "realized"; open ones are labeled "at current price, changes with the market".
  - The strings live in `i18n/locales/{en,es}/deposits.json` and `pools.json`.
- **FR-009** The copy states that for a closed deposit the break-even price is a reference, not advice to sell or hold AERO. The IL is already realized, and keeping the AERO is a separate bet on its price.
- **FR-011 (portfolio break-even)** The Overview dashboard, the main cockpit, shows the wallet-wide average break-even AERO price, next to the portfolio impermanent loss (user decision, 2026-12-10; it was first placed in the Pools summary header, `PoolsMetricRail`). Per-position figures stay on each position (FR-001, spec 019 FR-010).
  - It is the AERO-weighted average of the deposits' break-even prices, which equals `Σ(−IL − otherIncomeUsd) / Σ aeroEarned` over every deposit included. Example: 1,000 AERO at $0.8 plus 1,000 AERO at $0.4 average $0.6 over 2,000 AERO.
  - Its label answers the user's question "a cuánto tendría que vender mi AERO para compensar la impermanencia?" (en: "AERO price needed to offset impermanent loss").
  - It is shown with the total AERO earned, the current AERO price and the same `status` values as FR-002.
- **FR-012 (sold vs held AERO, portfolio level)** The portfolio figure in FR-011 separates the earned AERO by what happened to it after the claim (user decision, 2026-12-10). Each AERO outflow from the wallet is matched to earned AERO with the engine's existing arrival-order consumption (`cash-residual-accounting.ts` `consumeResidualLots`, oldest first). No new matching rule is introduced.
  - **Sold**: earned AERO consumed by a swap. It counts at its real swap proceeds in USD, not at the current price.
  - **Withdrawn from the wallet**: earned AERO sent to another address by a plain transfer (the books' `cash_out`). Any token that leaves the wallet is a withdrawal of that token, whatever it was for (gift, payment, bet): the reason is irrelevant to the accounting (user decision, 2026-12-11). For the break-even it counts as sold at the AERO price stored for the moment of the transfer (proceeds = amount × that price, from the price store, never a provider call), consuming earned AERO by claim in arrival order exactly like a swap. The transaction is shown as a withdrawal of AERO from the wallet ("Cash out · AERO" in the Activity), not as a sale. The AERO that stays keeps its break-even: remaining IL is reduced by the proceeds, so the rest is worth the same per AERO only when the transfer price equals the break-even. With no stored price at or near the transfer, that AERO is unresolved (`earned_aero_withdrawal_price_missing`), the figure is `partial`, and the deposit's capital break-even is `unavailable`; a price is never guessed. Staking AERO (a lock) is a state change, not a withdrawal; a bridge to the same wallet on another chain is not a withdrawal either (below).
  - **Held**: earned AERO still in the wallet. This is the only AERO the user can still sell.
  - **Locked**: earned AERO in an identified lock (created, increased or deposited into an existing lock). A lock is a holding state, not a sale and not a loss of identity (user decision, 2026-12-11): the AERO keeps the claim that paid it, so its deposit and its break-even basis, it is valued at the current AERO price like the held AERO, it takes part in the divisor, and it is shown separately. When the lock is withdrawn the AERO is still that deposit's AERO and returns to the order of arrival it had. A lock that cannot be resolved with spec-backed evidence (merged, split, managed or relay, migrated, transferred, identity unknown) leaves its AERO unresolved (`earned_aero_lock_unresolved`), never guessed.
  - **Not sellable**: earned AERO bridged to another chain. It still counts as earned (FR definitions), but it is shown separately and is excluded from the break-even divisor (*assumption*, open decision 2).
  - Remaining impermanent loss = `Σ(−IL − otherIncomeUsd) − soldProceedsUsd − withdrawnProceedsUsd`.
  - Portfolio break-even = `remainingIL / (heldAero + lockedAero)` (plus pending AERO, open decision 1). If the remaining IL is ≤ 0, the status is `covered` (already offset by sales). If the remaining IL is > 0 and no AERO is held or locked, the status is `no_aero` and the uncovered USD amount is shown.
  - If an AERO outflow cannot be classified, the figure is `partial` with a reason code, never a guess.
  - Per-deposit blocks (FR-001) keep valuing all earned AERO at the current price and are labeled that way, because sold AERO cannot be traced back to one deposit without a new rule.
  - Deposits with `covered_by_other_income` take part with their surplus, which lowers the average. This is because the figure answers whether the AERO earned as a whole pays for the impermanent loss as a whole.
  - Deposits with `unavailable` are left out. The header then shows `partial` with the counts of included and excluded deposits, never a confident total.
- **FR-013 (net LP result)** Wherever rewards are shown for a deposit, a pool or the portfolio, the impermanent loss is shown next to them, together with their sum. The sum is labeled "difference vs holding" (es: "diferencia con holdear"), never "loss". Example: rewards +$47,000, impermanent loss −$20,000, difference vs holding +$27,000.
- **FR-014 (asset break-even price)** For a closed deposit in a pair with one USD-stablecoin leg and one volatile leg, the deposit shows the volatile asset's price at which the withdrawn basket plus the rewards equals the HODL basket. The withdrawn basket and the HODL basket hold different quantities of the volatile asset, so the difference vs holding moves with its price after the exit.
  - Formula: `p* = (hodlStable − withdrawnStable − rewardsUsd) / (withdrawnVolatile − hodlVolatile)`.
  - Above `p*` the LP is ahead of holding when the deposit holds more of the volatile asset than HODL (exits below the range). Below `p*` it is ahead when the deposit holds less (exits above the range).
  - It is shown with the current price and the difference vs holding at that price.
  - The portfolio shows the same figure aggregated over closed deposits that share the same volatile asset on the same chain.
  - This is a forward-looking comparison of baskets. It does not change the accounting impermanent loss, which stays fixed at withdrawal-block prices (spec 010 FR-011b).
  - Stablecoin legs are recognized from chain-scoped configuration only. Other pairs, and open or partially withdrawn deposits, give `unavailable`.
- **FR-015 (capital break-even price, per position)** For each deposit in a pair with one USD-stablecoin leg and one volatile leg, the deposit shows the volatile asset's price at which the position plus its rewards equals the capital put in. This is the price at which the position stops showing a loss against the user's own capital, regardless of holding (user decision, 2026-12-10).
  - Closed deposit: `p = (entryUsd − withdrawnStable − rewardsUsd) / withdrawnVolatile`, where `entryUsd` is the deposit's net capital in USD at the deposit events. Example from the on-chain review: tokenId 6338802 gives about $50,721, and tokenId 7199926 gives about $49,542.
  - Closed deposit with no volatile asset withdrawn (an exit above the range): the price of the volatile asset no longer changes the result. The status is `not_price_dependent`, and the result in USD is shown instead.
  - Open deposit: `p` solves `positionValue(p) + rewardsUsd = entryUsd` on the position's own concentrated-liquidity value curve (liquidity and ticks, no estimate). If no price solves it, the status is `unreachable`, for example when the value above the range is fixed in the stablecoin.
  - It is shown with the current price and the percentage move needed.
  - Rewards are valued as in FR-012: sold AERO at the swap proceeds, held AERO at the current price.
  - Other pairs, and deposits with partial coverage, give `unavailable`.
- **FR-016 (capital break-even price, Overview)** The Overview shows, for each volatile asset the wallet holds, the price at which the whole wallet's value equals the net capital the user brought in.
  - Net capital = Σ cash-in − Σ cash-out, in USD at the event prices (spec 017 FR-011). Recycling capital from one position into the next is not counted twice, because only cash entering or leaving the wallet counts.
  - Wallet value = idle assets + open positions + held AERO + locks, as in `calculateNetPortfolioValueUsd` (`server/overview/net-portfolio-value.ts`).
  - The price is solved for one asset while every other asset stays at its current price. *Assumption*: this one-asset-at-a-time view is the only one shown, because a single break-even does not exist when several volatile assets move together.
  - Staked AERO (sAERO) counts at the current AERO price, and its row says so.
  - If the net capital or any value is not fully covered, the figure is `partial` or `unavailable` with its reason codes, never a confident price.
  - *Implementation notes (2026-12-11)*: the figure is built into the current-state Overview response (`capitalBreakEven`) from the Overview's own visible idle assets and protocol rows, the live read for each open concentrated position's liquidity, ticks and pool price, and the stored `engine_v2_cash_flows`. Only `cash_in` and `cash_out` count; swaps, gas and bridge legs do not. The solved asset's price moves every token of that asset together (legacy and new AERO; native and wrapped ETH; cbBTC counts as BTC with the spec 022 assumption). The value follows the exact curve (liquidity and ticks, or `x*y=k` for a full-range pool anchored at today's pool) and is solved exactly when linear and by bisection otherwise. Statuses per asset: `covered`, `not_covered`, `covered_at_any_price`, `unreachable`, `unavailable`.
- **FR-017 (one source for every screen)** The same AERO is never counted differently on two screens (user decision, 2026-12-11). Every screen reads one of these sources:
  - the engine's earned-AERO projection (`accounting/earned-aero.ts`: held, staked (locked), unresolved, sold and withdrawn AERO by claim) feeds both the per-deposit fate and the portfolio `earned_aero` row, so the AERO the deposits lock adds up with the AERO the portfolio reports as locked;
  - the deposit view (`aeroBreakEven`, `assetBreakEven`, `capitalBreakEven`) feeds the Deposits list and detail, the pool block, the Positions list and detail, and the decision panel, which read each figure through one helper (`breakEvenPriceFigure`) and never recompute it;
  - the portfolio view feeds the Overview block and the wallet result.
  The governance and Overview lock figures are the locks' own amounts (all AERO in them, earned or not) and the FR-016 wallet value counts locks at the current AERO price; they are not earned-AERO figures and are not changed here.
- **FR-010** All identities carry `chainId`. The deposit key is `chainId:positionManager:tokenId`.

## Out of scope

- Hedging (delta-neutral) simulation.
- Recommending when to sell AERO.
- Re-pricing past claims per block. Claim USD stays as materialized, and only the quantity is new.
- Redefining IL for partial withdrawals, which needs its own spec decision.

## Success criteria

On the reference wallet, the three positions above reproduce the on-chain review within rounding: break-even about $0.843 (6338802), $0.323 (6730644) and $0.518 (7199926), with the claimed AERO equal to 2,939.58, 8,849.18 and 1,427.65.

## Open decisions

The portfolio-level total is FR-011 (user decision, 2026-12-10). Questions found during implementation (2026-12-11), each implemented as stated below until decided:

1. **FR-012, pending AERO in the divisor.** Pending AERO of open deposits can still be claimed and sold, but FR-012 names only held AERO as the divisor. Should the portfolio divisor be `heldAero` or `heldAero + pendingAero`? *Implemented*: `heldAero + lockedAero + pendingAero`, all shown (locked AERO joined with decision 8).
2. **FR-012, bridged earned AERO.** Earned AERO bridged to the same wallet on another chain is not followed there. Is it held (sellable) or not sellable? *Implemented*: not sellable, figure `partial` with `earned_aero_bridged`.
3. **FR-012, AERO deployed into a pool or swapped for several tokens.** Earned AERO added to an LP, or spent in a swap that received several or unpriced tokens, has no proceeds per earned AERO. *Implemented*: shown apart, figure `partial` (`earned_aero_outflow_unclassified`, `earned_aero_swap_proceeds_unknown`).
4. **FR-001, FR-012, legacy AERO.** *Decided by the user*: legacy AERO and new AERO are the same token for the break-even. An unsold legacy AERO becomes new AERO 1:1 and keeps the break-even it had; it is settled as sold at a loss or a gain only when it is sold. Legacy claims, pending legacy AERO and held legacy AERO count as AERO with no `LiquidMigrated` evidence required. This supersedes the spec 017 FR-009 reading used until now. The reason codes `legacy_aero_unresolved` and `earned_aero_legacy_unmigrated` are gone.
5. **FR-015 vs FR-012.** *Decided by the user (2026-12-11)*: the earned AERO the books follow (`accounting/earned-aero.ts`, `cash-residual-accounting.ts`) is consumed in order of arrival, by claim. Each sale's USD proceeds is assigned to the deposits whose claimed AERO it consumed, in that order; held AERO counts at the current price. *Implemented*: every earned AERO outflow and holding carries the claim event that paid it (`claimEventId`), a claim belongs to the deposit that owns its reward (`depositEarnedAeroFates`), and the deposit row stores `sold / proceeds / held / unresolved` AERO. What the books cannot attribute stays unresolved with a reason code and makes that deposit's capital break-even `unavailable` (see 8-11).
6. **FR-014, FR-015, FR-016, stablecoin legs.** *Decided by the user*: on Base, USDC, USDT and DAI count as US dollars. The list is chain-scoped configuration (`usdStablecoins` in `chains.ts`, verified by `symbol()` on chain); EURC is a euro token and is not on it, and no other chain has a list yet. The list only says what is a dollar leg: values use the real price, so a depeg shows. *Implemented*: the configuration, its use in spec 022, and FR-014 and FR-015 for deposits (strategies are not covered). FR-016 is implemented (decisions 13-18).
7. **FR-012, earned AERO in locks.** *Decided (2026-12-11, with 8 and 10)*: earned AERO in an identified lock keeps its claim and its deposit while locked, and is that deposit's held AERO again, in its original order of arrival, when the lock is withdrawn. *Implemented*: the books keep each piece of locked AERO with its claim and arrival position per lock identity (create, increase, deposit into an existing lock); when the lock was merged, split, managed, migrated or moved, or its identity is unknown (including a withdrawal whose lock is not identified), its AERO is unresolved by claim and the figure is partial (`earned_aero_lock_unresolved`).
8. **FR-015, locked or sent AERO.** *Both decided by the user (2026-12-11).* Staked (locked): every AERO received as a reward has a break-even basis from the deposit it came from, and staking it does not change it. Staked AERO is the deposit's AERO, valued at the current AERO price in FR-015 and in the portfolio figure, like held AERO. `earned_aero_locked` is no longer emitted. Sent: any token sent out of the wallet is a withdrawal of that token, whatever it was for. Earned AERO withdrawn that way counts as sold at the AERO price stored for the transfer time (the user's example: deposit A earns 100 AERO whose break-even is 0.3 USD; 50 AERO leave the wallet; they count as sold at the price of that moment, the transaction is marked as a withdrawal of AERO from the wallet, and the other 50 keep their break-even). *Implemented*: `earned_aero_sent` is gone; the withdrawal's proceeds are the transfer movement's value from the stored price (accounting valuation, hourly rows excluded as everywhere else), and the AERO is assigned to deposits by claim in arrival order like a swap's. With no stored price it is unresolved (`earned_aero_withdrawal_price_missing`). Portfolio row `earned_aero`: `withdrawnAero`, `withdrawnProceedsUsd` and `unpricedWithdrawnAero` replace `sentAero`; a row stored before this is read as outdated until the wallet is analyzed again. *Note*: as FR-012 reduces the remaining IL by the proceeds, the remaining AERO keeps exactly its break-even only when the transfer price equals it.
9. **FR-015, a claim paid to several deposits.** A claim event that paid AERO to more than one deposit has no order between them, and the books consume it as one lot. *Implemented*: that AERO is unresolved for each deposit (`earned_aero_claim_shared_by_deposits`). Question: is there an evidence-backed order inside one claim?
10. **FR-015, AERO that comes back from a lock.** *Decided by the user (2026-12-11)*: AERO that comes back from a lock is still the deposit's AERO. *Implemented*: it returns with the claim and the arrival position it had when it was locked. If the lock cannot be resolved, it has no origin and stays unresolved (decision 7).
11. **FR-014, FR-015, pairs with AERO as the volatile asset.** Rewards in AERO would move with the volatile price itself, and no rule says how to solve both. *Implemented*: FR-015 is `unavailable` (`volatile_asset_is_aero`); FR-014 does not value AERO and still applies.
12. **FR-014, FR-015, details the spec leaves open.** *Implemented, each to be confirmed*: FR-014 uses the rewards the deposit shows (claim-time USD, as FR-013) and the exit-implied prices of the engine's IL, so it exists only where the IL exists; FR-015 also covers closed deposits with several exits (it sums what came out), but not migrated positions (`break_even_migrated_position`), transferred-in or partially covered ones; an open deposit's FR-015 uses the live position's liquidity and ticks and the live stablecoin price, and counts claimed and pending AERO, not pending non-AERO fees; statuses for the cases the spec does not name are `ahead`/`behind` (FR-014), `covered_at_any_price` (FR-015, capital already recovered at any positive price) and `unreachable` (FR-014, no positive price). The Overview groups FR-014 by volatile asset and chain over closed deposits and shows `partial` with counts when some are left out.
13. **FR-016, locked AERO.** *Decided by the user (2026-12-11)*: locked AERO is still valued at the current AERO price, and its break-even basis stays that of its origin. *Implemented*: it stays at the current price at every solved price, including in the AERO row, which says so.
14. **FR-016, pending rewards.** `calculateNetPortfolioValueUsd` counts idle assets, positions and locks, not pending fees or emissions. *Decided by the user (2026-12-11)*: unclaimed AERO emissions and fees count in the wallet value, shown apart from it. *Implemented*: the wallet value includes them (`pendingUsd` says how much) and the figure is also given without them (`withoutPending`: wallet value, result and each asset's break-even price). A reward shared by N positions counts once (each row carries its 1/N share). A reward that could not be read or has no price is left out and makes the figure `partial` (`capital_pending_rewards_unread`, `capital_pending_rewards_unpriced`), never zero-filled.
15. **FR-016, scope per chain and bridges.** The Overview and the cash flows are per chain, and a bridge leg is not new capital but moves value between chains. *Implemented*: net capital is Σ `cash_in` − Σ `cash_out` of the chain; any `bridge_in` or `bridge_out` makes it `partial` (`capital_net_capital_bridge_legs`). Question: should the figure span the wallet's chains (net capital and value together)?
16. **FR-016, what makes the figure partial or unavailable.** *Implemented*: no stored cash flow, a cash flow without a USD value, or a chain with no stablecoin list is `unavailable`; unresolved, partial or unsigned cash flows, bridge legs, an unpriced visible asset or position, unknown decimals, a stale or missing live read, and a position held fixed because its value curve is unknown are `partial`, and an asset inside such a position has no price (`capital_position_curve_unavailable`).
17. **FR-016, wallet value source.** *Implemented*: the wallet value follows the Overview's rows (visible idle assets at the Overview's own price; hidden assets left out as in the Overview value), not an independent snapshot, so it matches the Overview cards up to the live read's own prices. Question: should hidden (trust-filtered) assets that have value make the figure partial?
18. **FR-016, which assets get a row.** *Implemented*: every non-stablecoin asset with a positive value exposure in the wallet, with no minimum amount, so dust that passes the Overview's own trust filter also appears. USD stablecoins are the chain's configured list (decision 6) and keep their current price.
