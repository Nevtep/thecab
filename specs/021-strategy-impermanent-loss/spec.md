# Feature Spec 021: Impermanent Loss And Break-Even For Strategy Positions

**Status**: Implemented (2026-12-11), open decisions below still pending. **Depends on**: spec 012 (strategies lifecycle), spec 016 (engine v2 read models), spec 017 (FR-006 live reads, FR-009 AERO pricing), spec 018 (impermanent loss, AERO break-even, net LP result, asset and capital break-even), spec 019 (unified Positions view, FR-010 to FR-014). Spec 020's position cockpit and badge stay deposit-only (spec 019 FR-008b).
**Research**: `docs/spec/the-cab-protocol-mechanics-research-aerodrome-mellow.md` §7 and §8.

## Goal

Show the spec 018 metrics with real values for strategy positions, not only for manual deposits: impermanent loss, the difference vs holding, the AERO break-even price, the asset break-even price and the capital break-even price. Until this spec ships, spec 019 shows them as `unavailable` with `strategy_il_not_computed` (user decision, 2026-12-10).

## Motivation

The user wants to see whether an automated strategy beat simply holding the deposited tokens, the same way spec 018 shows it for manual deposits (user request, 2026-12-10). Two cases matter:

- Mellow strategies on Aerodrome: past activity only, but the user wants to know what they did.
- Aero's future automated management of liquidity (Autopilot, as the user calls it). When it ships, its positions will be strategies in the Positions view (spec 019 FR-007), and they need the same metrics.

## Definitions

- **Strategy position**: a `StrategyExposure` (spec 012), identified by `strategy_exposure_id` and `chainId`.
- **Entry basket**: the token quantities the vault accepted from the user at each deposit, net of any excess the same transaction returned (research §8.3: "Do not classify the full input token amount as capital entered if some of it was returned in the same transaction").
- **Exit basket**: the token quantities the user received from the vault at withdrawal (research §8.4).
- **HODL basket**: the entry basket, held unchanged.
- **Strategy impermanent loss**: exit basket value − HODL basket value, both valued at the withdrawal-block prices, as spec 018 does for deposits (spec 010 FR-011b). A negative value is a loss.
- **What the figure includes**: a vault's exit basket is the result of everything the vault did while the user held shares: price moves inside the range, internal rebalances and their swap costs, fees earned and reinvested inside the vault, and management, protocol and performance fees taken as share dilution (research §8.5, §8.6). From the user's wallet alone these cannot be separated. For a strategy, the figure is therefore "the vault's result vs holding, before claimed rewards", not pure impermanent loss. How it is labeled is Open decision D1.
- **AERO earned**: AERO rewards owned by the exposure, resolved through `strategy_exposure_id` (spec 012 FR-014 and FR-015). Spec 018's definition (claimed AERO stays earned after it is locked, sold or moved) applies.

## Requirements

### Method

- **FR-001** Strategy impermanent loss uses only token quantities from on-chain evidence that is tied to the exposure by explicit identity: the vault `Deposit` and `Withdraw` events, the share mint and burn, and the token transfers between the wallet and the wrapper or vault in the same transaction (research §8.3, §8.4). It is never estimated from the pool, from deposits in the same pool, or from a time window.
- **FR-002** As in spec 018 FR-003, it is computed only where the inputs are complete:
  - closed exposures with a single withdrawal: computed, at exit-block prices;
  - open exposures: computed only when the provider's current share value can be read live (FR-006); otherwise `unavailable` with `strategy_share_value_unreadable`;
  - partial withdrawals, several exits, transfer-in baselines (spec 012 FR-025) and non-full price coverage: `unavailable`, with reason codes;
  - an exposure whose excess returned at deposit cannot be separated from the accepted amount: `unavailable` with `strategy_entry_basket_unresolved`.
- **FR-003** The result is persisted per exposure in the engine v2 strategies read model: entry basket, exit basket, HODL value, exit value, impermanent loss, AERO earned, other income and coverage. Request paths stay DB-only, except the live reads FR-006 allows.

### Spec 018 metrics for strategies

- **FR-004** With the FR-002 inputs, strategy positions get the same blocks as deposits:
  - **AERO break-even** (spec 018 FR-001, FR-002): `(−IL − otherIncomeUsd) / aeroEarned`, with the same statuses.
  - **Difference vs holding** (spec 018 FR-013): rewards + impermanent loss, never labeled "loss".
  - **Asset break-even price** (spec 018 FR-014): closed exposures in a pair with one USD-stablecoin leg and one volatile leg, with the exit basket in place of the withdrawn basket.
  - **Capital break-even price** (spec 018 FR-015): closed exposures, with the same formula and the exit basket. For open exposures it is `unavailable` with `strategy_value_curve_unknown`, because a vault can hold several positions and change them at any rebalance, so there is no single value curve to solve.
- **FR-005** Each block keeps the spec 018 statuses and reason codes. It also carries the FR-002 reason codes and the strategy's coverage state (`share_level` stays visible).

### Live reads for open strategies

- **FR-006** For an open exposure, the current exit basket is the user's share of the vault's current token amounts: `userShares / totalSupply × vault token amounts`, read live through the spec 017 FR-006 reader (about 45 s cache, last persisted value with its age on failure). It is enabled per provider only after research confirms that formula for that provider's contracts (research §8.11 question 7, "Whether current share value can be computed from onchain `tvl()` plus total supply"). Until then, FR-002's `unavailable` applies.

### Providers

- **FR-007** Each strategy provider needs an adapter that names, from on-chain evidence, the events and calls that give the entry basket, the exit basket, the share mint and burn, and (for FR-006) the share value. Without a confirmed adapter, every block is `unavailable` with `strategy_provider_not_supported`.
  - **Mellow**: the first adapter. It needs the ABI and event checks listed in research §8.11 (questions 1, 5, 7 and 11).
  - **Aero automated liquidity (Autopilot)**: its adapter is written when the feature ships, from its contracts. Nothing is inferred before then.
  - **Aero Autopilot for staked AERO** (the existing sAERO Relay, `docs/aero-migration/fases/fase-2-soporte-protocolo-aero.md`): it holds one asset, so impermanent loss does not apply. These blocks show `not_applicable`, not `unavailable`. It stays in Governance and is not a Positions row unless a later spec says so.

### Aggregates

- **FR-008** Strategy blocks never feed the spec 018 pool blocks (FR-007) or the wallet-wide AERO break-even (FR-011, FR-012) until the user decides how (Open decisions D2 and D3). Until then they are shown per position only, and the totals say they exclude strategies.
- **FR-009** Reward ownership does not change: AERO earned by a strategy is only the AERO resolved through `strategy_exposure_id`, and it never appears in a deposit or pool block as well (`AGENTS.md`).

### Display

- **FR-010** The Positions view (spec 019) shows the values in the existing columns and detail blocks, with no new column. The detail adds a note that explains what the strategy figure includes (Definitions, "What the figure includes"), with the wording chosen in D1. Strings live in `i18n/locales/{en,es}/positions.json`.

## Out of scope

- Splitting a vault's result into pure impermanent loss, internal rebalance costs and fees. That needs the vault's internal history, which spec 012 does not reconstruct (`share_level` coverage).
- Detecting Aero's future automated liquidity positions (spec 019 FR-007).
- Impermanent loss for partial withdrawals, for deposits or strategies (spec 018, Out of scope).

## Success criteria

- For each closed Mellow exposure on a reference wallet, the impermanent loss equals the exit basket minus the HODL basket at the withdrawal-block prices, checked by hand against its `Deposit` and `Withdraw` transactions.
- Every strategy block with missing input shows `unavailable` (or `not_applicable` for staked AERO) with a reason code, never a value.
- No strategy reward appears in a deposit, pool or portfolio block.
- Unit tests cover the basket method, every FR-002 case and the Mellow adapter; the regression set includes the reference wallet's Mellow transactions. No Playwright or browser tests.

## Implementation notes (2026-12-11)

- **Where**: the basket method is `apps/web/src/server/strategies/strategyImpermanentLoss.ts`. The engine v2 strategies materializer stores its result per exposure as `impermanentLossInputs` (entry basket, exit basket, HODL value, exit value, IL and its reason codes, AERO earned, other income, coverage). Values appear only after a wallet is analyzed again; older rows show `strategy_il_inputs_not_materialized`.
- **Mellow adapter (FR-007)**: the repository holds the verified `LpWrapper` ABI for the observed Mellow wrappers (`docs/api-research/abis/base-8453/`). Research §8.11:
  - Q1 (ABI): answered for those wrappers. `mint` and `withdraw` are the calls the engine classifies as `strategy_deposit` and `strategy_withdraw`.
  - Q5 (share mint and burn): the wrapper emits `Deposit` and `Withdraw` with `amount0`, `amount1`, `lpAmount` and `totalSupply`, and ERC-20 `Transfer` from and to the zero address for the shares.
  - Q7 (share value): the `LpWrapper` ABI has no `tvl()`, only `previewMint`, `totalSupply`, `positionId` and `pool`. The FR-006 formula is not confirmed, so FR-006 stays off and open exposures show `strategy_share_value_unreadable`.
  - Q11 (fee share minting): the wrapper ABI has no fee event; fees taken as share dilution stay inside the exit basket, as Definitions says the figure includes them. It is not separated.
- **Baskets (FR-001, FR-002)**: a deposit counts only when its transaction shows this wallet received the wrapper's shares (`LpWrapper.mint` takes a recipient); otherwise the entry is `strategy_entry_basket_unresolved`. The entry basket is, per deposit transaction, what the wallet sent minus what came back of the same pool token; the exit basket is what the single withdrawal returned of the pool's two tokens. Only the pool's two tokens count, and the wrapper's share token is never basket. A token paid to the exposure as a reward in the withdrawal (through `strategy_exposure_id`) is left out of the exit basket; if it is also a pool token, the exit is `strategy_exit_basket_unresolved`. Any other token, native coin or unknown quantity leaves the basket unresolved. When AERO (legacy or new) is one of the pool's tokens, the AERO a withdrawal returns can mix principal and emissions; the wrapper's `Withdraw.amount0/amount1` would split them, but the engine does not persist those log amounts, so such exits are `strategy_exit_basket_unresolved`. Exit-block prices come from the withdrawal's own valued movements; HODL is the entry basket at those prices.
- **Coverage**: every Mellow event carries `missing_explicit_evidence` (its accounting is partial by classification). The method accepts that gap only, because it checks the quantities itself; any other gap is `il_unavailable_coverage`.
- **Reason codes**: FR-002 codes plus `strategy_exit_basket_unresolved` (exit not separable from rewards or other movements), `strategy_share_transfer_out` (shares left by transfer), `strategy_il_inputs_not_materialized` (row analyzed before this spec), and the spec 018 codes `il_unavailable_partial_withdrawal`, `il_unavailable_multiple_exits`, `il_unavailable_transfer_in`, `il_unavailable_hold_unpriced`, `il_unavailable_coverage`.
- **Spec 018 blocks (FR-004)**: AERO break-even and difference vs holding as for deposits; the pending AERO of an open strategy is not read, so its claimed AERO is a lower bound. Asset and capital break-even of a closed strategy stay `break_even_price_not_implemented`, as for deposits (spec 018 open decision 6); an open strategy's capital break-even is `strategy_value_curve_unknown`.
- **Rewards in USD**: the read model stores `rewardsUsd` over every reward the exposure owns, AERO included. If any is unpriced it is null, and the difference vs holding is unavailable with `strategy_rewards_unpriced`; the IL and the AERO break-even stay.
- **AERO price**: strategy rows take the current AERO price from the shared live read only. A list that shows deposits already makes that read. A strategy-only list or a strategy detail never starts one (spec 019 FR-031): it reuses a snapshot another request already cached, or shows the break-even status unavailable with `strategy_aero_price_not_cached`.
- **Totals (FR-008)**: the Positions impermanent-loss and difference-vs-holding totals cover deposits only, are partial, and say how many strategies they leave out. Pool blocks and the wallet-wide AERO break-even read deposits only, as before.
- **Not done**: the regression check against a reference wallet's Mellow transactions (D4). Autopilot has no adapter. The sAERO Relay is not a Positions row, so its `not_applicable` blocks have no row to show on.

## Open decisions

- **D1 (label)** For a strategy, the figure is the vault's whole result vs holding before claimed rewards: it includes the vault's internal rebalances and fees, which cannot be separated (Definitions). Should it use the same "Impermanent loss" label as deposits with an explanatory note (recommended, so the columns stay the same), or its own label such as "Vault result vs holding"?
- **D2 (pool totals)** Should strategy impermanent loss and AERO join the spec 018 pool blocks (FR-007), next to the deposits in the same pool? Today those blocks exclude strategies.
- **D3 (wallet-wide break-even)** Should strategies count in the wallet-wide AERO break-even on the Overview (spec 018 FR-011, FR-012, placed on the Overview by spec 019 FR-009a)?
- **D4 (reference wallet)** Which wallet and which Mellow exposures should be the reference for the success criteria? The repository has no Mellow reference transactions for this check yet.
- **D5 (AERO price on strategy-only reads)** Resolved by keeping spec 019 FR-031: a strategy-only read never starts a live read. It reuses a cached snapshot when one exists; otherwise the break-even status is unavailable with `strategy_aero_price_not_cached`. A dedicated current-price path would need a new decision.
- **D6 (accepted coverage gap)** Mellow events are `partial` with `missing_explicit_evidence` only because the classifier marks their accounting partial. The method accepts that gap and checks the basket quantities itself. Is that acceptable, or should strategy IL wait until those events are `full`?
- **D7 (AERO pool exits)** Strategy IL for pools with AERO as one of their tokens needs the wrapper's `Withdraw.amount0/amount1`, which the engine does not persist today. Should the engine store those log amounts so those exits can be computed?
