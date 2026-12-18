# Feature Spec 023: Operation Result With Real Costs

**Status**: Draft (2026-12-18). **Depends on**: spec 010 (FR-011 return attribution, FR-011b impermanent-loss accounting), spec 016 (engine v2 cash flows and read models), spec 017 (Aero protocol support), spec 018 (AERO break-even), spec 019 (unified positions view), Aero migration phase 7 (gas booking) and phase 8 (rebalance).

## Goal

Show, for every Aero concentrated-liquidity position the wallet opened, what that position earned and what it cost, from opening to close:

- what was put in and what came out;
- fees and AERO earned;
- impermanent loss;
- real costs: gas (with the Base L1 fee) and the cost of the swaps that prepared the position;
- the net result, and the result against what was put in.

The same numbers then group into rebalance chains, so the user can see whether rebalancing a pool paid for itself.

## Motivation

- The Cab shows results per pool and per wallet, but not per operation. A user who rebalances often cannot tell which operations made money and which lost it.
- The net result ignores what rebalancing costs. Gas is booked as a cash flow with no USD value and no link to a position (`engine_v2_cash_flows`, `gas_fee` rows). Swap costs are never computed.
- CryptoRange already shows this per operation (`docs/aero-migration/08-informe-cryptorange-2026-12-16.md`, items 1 and 2). The Cab has the events to compute it exactly, without CryptoRange's limit of only counting swaps in the same transaction.

## Definitions

- **Operation**: one deposit, that is, one position NFT keyed `chainId:positionManager:tokenId` (`accounting/deposit-identity.ts`). A deposit linked by `migrated_from` (legacy to Aero) continues the same operation, as the deposits materializer already does. Basic pools (`chainId:basic_amm:pool`) and strategies are out of scope (see "Out of scope").
- **Rebalance chain**: operations in one pool linked by the engine's rebalance projection (`EngineV2RebalanceProjection`): a withdrawal of operation A whose tokens a later deposit opening operation B consumes. The link comes from `withdrawalEventId` and `depositEventId`. It is never inferred from pool and time alone.
- **Entry basket**: the token quantities added to the position (create and increase events), each valued at its event's stored price.
- **Liquidity share** of a withdrawal: the liquidity it removed divided by the liquidity the position held just before it, both from the NPM `DecreaseLiquidity` and `IncreaseLiquidity` events.
- **Stored price**: the closest valid price in `engine_v2_price_points` under the existing read rule (`prices/closest-price.ts`). Request paths never fetch historical prices (`AGENTS.md`).

## Requirements

### Per operation

- **FR-001 Put in and taken out.** For each operation, show the amounts put in and taken out per token and in USD at each event's stored price. Withdrawn principal and fees are separated by the existing Collect-minus-DecreaseLiquidity split (`aero-classifier.ts`). A collect whose split is unresolved (`position_collect_split_unresolved`) makes the operation `partial`, and its amounts are never booked as fees.
- **FR-002 Earned.**
  - Fees: `manual_position_fee_claim` amounts, in tokens and in USD at claim.
  - AERO: gauge claims whose owner resolves to this deposit (`reward-accounting.ts`, by `tokenId` and the staked-gauge map). Claims with an `unresolved` or `excluded` owner are never counted, and they make the operation `partial`.
  - Open operations add pending AERO from the live read under spec 018 FR-004: pending AERO shared across gauge positions is never split, and the operation is `partial` with `earned_shared_across_gauge_positions`.
- **FR-003 Impermanent loss at each withdrawal.** This applies spec 010 FR-011b, which spec 018 FR-003 left out for partial and multiple exits:
  - At each `decrease_liquidity`, withdraw or close event, IL = USD value of the withdrawn principal − (liquidity share × entry basket still held) valued at the same event's stored prices.
  - The entry basket still held shrinks by the same liquidity share after each withdrawal, and grows with each increase.
  - The operation's IL is the sum over its withdrawals. For an open operation, the part still held adds the live IL of `server/live/overlay.ts`, labeled as unrealized.
  - A later swap of the withdrawn tokens never changes IL (spec 010 FR-011b). Its cost goes to FR-005.
  - A missing price, an unknown liquidity amount or a `transfer_in` opening makes IL `unavailable` with its reason, never estimated.
- **FR-004 Gas.** Every transaction the wallet sent (`canonical_transactions.fromAddress` = wallet) is valued in USD: `transactionFeeNative` (gas used × effective gas price + L1 fee, in the chain's native coin) × the stored price of that chain's `nativePriceTokenAddress` (`chains/chains.ts`) at that transaction. The native coin is not assumed to be ETH: a chain with no configured native price token leaves gas USD `unavailable` with `gas_price_missing`.
  - A transaction whose events all belong to one operation is that operation's gas. A swap owned by an operation under FR-005 counts as that operation's event.
  - A transaction that touches several operations, a one-transaction rebalance that closes operation A and opens operation B included, is split equally among them (user decision, 2026-12-18). Each share carries `gas_shared_split_equal`, and the operation detail lists those transactions, so the split stays visible. It does not lower the operation's coverage.
  - A transaction that touches no operation (a transfer, a governance vote, a swap no operation owns) stays at wallet level.
  - The wallet-level `gas_fee` cash flow rows get their USD value from the same rule, so the wallet total and the per-operation totals agree.
- **FR-005 Swap cost.** A swap's cost belongs to an operation only when the engine's swap-proceeds assignment (`assignSwapProceeds`, `cash-residual-accounting.ts`) sends all of the swap's proceeds into that operation's opening deposit. Sharing a transaction with the opening is not enough evidence.
  - A swap whose proceeds fund several deposits, or are only partly redeployed, is not split: its cost stays at wallet level with `swap_cost_shared_unresolved`, and each operation it funded is `partial`. Total swap cost is conserved: per-operation costs plus wallet-level costs equal the sum over all swaps.
  - Cost of one pool swap = value given − value received, both at the pool's `slot0` price at the previous block, read by a worker and stored with the swap's evidence (approved by the user, 2026-12-18).
  - This is a **previous-block benchmark**, not an exact measure: earlier transactions in the same block can move the pool before the swap. It is shown labeled `swap_cost_previous_block_benchmark`, and a negative value is shown as it is, never clipped to zero. It still avoids the noise of an hourly or daily USD price.
  - A multi-hop route adds the cost of each pool it crosses, from the pool `Swap` logs already stored in `canonical_transaction_logs`.
  - The cost in the output token is converted to USD at the stored price of that token.
  - A swap that no operation owns stays at wallet level and is not shown per operation.
  - A missing previous-block price or an undecodable route makes the cost `unavailable` with its reason, and the operation `partial`.
- **FR-006 Net and result.** Following spec 010 FR-011, for each operation:
  - **Net** = fees + AERO + IL − gas − swap cost. This is what providing liquidity added or lost compared with holding the entry basket.
  - **Price effect** = Σ over withdrawals of (that withdrawal's liquidity share × entry basket still held, at that withdrawal's prices) + entry basket still held at current prices (open operations) − entry basket at its own entry prices. Each withdrawn portion is valued at its own withdrawal, never repriced at the final exit.
  - **Result against what was put in** = net + price effect. In USD, and in units of the pair's volatile token (entry basket converted at entry prices), like spec 022's units.
  - **Net per $1,000 per day** = net / USD put in / days open × 1,000, shown only when the operation lasted a full day or more.
  - The components must add up to the result. A gap is shown as an explicit `unattributed` residual (spec 010 FR-011a), never absorbed into another figure.

### Chains and lists

- **FR-007 Rebalance chain.** For each pool, operations linked as a rebalance chain (see Definitions) form a chain. The chain shows the sum of its operations' FR-006 figures, the number of rebalances, and gas and swap costs as a share of what the chain earned.
- **FR-008 Operations list.** A list of the wallet's operations, open and closed, with: pool, dates, days open, put in, earned, IL, costs, net, net per $1,000 per day, and status. It can be filtered by pool, status and period (7, 30 and 90 days, and full history).

### Data and coverage

- **FR-009 Coverage.** Every figure carries a coverage state and reason codes, following the Strategies invariants in `AGENTS.md`. An operation is `full` only when every input above is resolved. Reason codes added by this spec: `gas_shared_split_equal`, `gas_price_missing`, `swap_cost_shared_unresolved`, `swap_cost_previous_block_benchmark`, `swap_pre_price_missing`, `swap_route_unresolved`, `il_liquidity_unknown`, `operation_reward_owner_unresolved`.
- **FR-010 Storage.** A new read model surface `operations` in `engine_v2_read_model_rows`, rebuilt by every analysis like the other surfaces (no migration): one row per operation and one per rebalance chain, each with `chainId`. Request paths read only this surface plus the live current-state read allowed for open positions (`AGENTS.md`, current-state amendment).

## Layout

- **FR-011** The position detail of spec 019 (FR-015, section 3, deposit) gets a "Resultado de la operación" block with FR-001 to FR-006. The performance decomposition already there shows the same numbers, not a second computation.
- **FR-012** The Positions screen gets an "Operaciones" view with the FR-008 list, and each pool shows its FR-007 chain summary.

## Out of scope

- Basic pools and strategies. Basic pools have no NFT; strategy costs are inside the vault (spec 021 out of scope).
- Cumulative profit chart with drawdown, entry signals and range-pay estimates. They build on this spec and come later (report items A4, A3 and B).
- Fixing gas for Moralis-era rows: they keep Moralis's `transaction_fee` as stored.

## Acceptance

- For a closed operation with a single exit, FR-003 IL equals the IL already persisted by the deposits materializer for the same deposit.
- For the USDC/cbBTC rebalances of the reference wallet (three transactions each: withdraw, swap, new position; phase 8 F8-T2), the swap cost lands on the new operation when its proceeds all went into it, and the gas of the three transactions lands on the old operation (withdraw) and the new one (swap and new position).
- The sum of per-operation gas plus wallet-level gas equals the sum of all `gas_fee` rows in USD for the same range.
- Each operation's components add up to its result, or the gap shows as `unattributed`.
- A one-sided position funded with 1 token at $100 and withdrawn half at $200 and half at $300 shows IL 0, price effect $150 and result $150.
- Per-operation swap costs plus wallet-level swap costs equal the sum over all swaps.
- Pool totals of earned rewards equal the sum of their operations plus strategy rewards, without double counting (`AGENTS.md`, regression checks).

## Open questions

1. **Shared gas.** *Decided (user, 2026-12-18)*: a transaction that touches several operations, for example one claim for several positions, is split equally among them, labeled `gas_shared_split_equal` (FR-004). It is a heuristic the user approved; CryptoRange uses the same split.
2. **Previous-block pool price.** *Decided (user, 2026-12-18)*: approved; a worker reads the pool's `slot0` at the previous block and stores it. Request paths still never read the chain for history. Original question: FR-005 needs a historical on-chain read (`slot0` at the previous block) in a worker. Spec 022 left this kind of read as an open question. This spec proposes it as the closest available measure of swap cost. It is a previous-block benchmark, not exact, because earlier transactions in the same block can move the pool (FR-005). Without it, FR-005 is `unavailable` and nothing is estimated.
