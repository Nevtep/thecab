# Feature Spec 021: Impermanent Loss And Break-Even For Strategy Positions

**Status**: Draft. **Depends on**: spec 012 (strategies lifecycle), spec 016 (engine v2 read models), spec 017 (FR-006 live reads, FR-009 AERO pricing), spec 018 (impermanent loss, AERO break-even, net LP result, asset and capital break-even), spec 019 (unified Positions view, FR-010 to FR-014). Spec 020's position cockpit and badge stay deposit-only (spec 019 FR-008b).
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

## Open decisions

- **D1 (label)** For a strategy, the figure is the vault's whole result vs holding before claimed rewards: it includes the vault's internal rebalances and fees, which cannot be separated (Definitions). Should it use the same "Impermanent loss" label as deposits with an explanatory note (recommended, so the columns stay the same), or its own label such as "Vault result vs holding"?
- **D2 (pool totals)** Should strategy impermanent loss and AERO join the spec 018 pool blocks (FR-007), next to the deposits in the same pool? Today those blocks exclude strategies.
- **D3 (wallet-wide break-even)** Should strategies count in the wallet-wide AERO break-even on the Overview (spec 018 FR-011, FR-012, placed on the Overview by spec 019 FR-009a)?
- **D4 (reference wallet)** Which wallet and which Mellow exposures should be the reference for the success criteria? The repository has no Mellow reference transactions for this check yet.
