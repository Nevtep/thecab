# Spec 021: impermanent loss and break-even for strategy positions

Objective: implement `specs/021-strategy-impermanent-loss/spec.md`. Branch `feat/spec-021-strategy-impermanent-loss` (from `upgrades`), PR against `upgrades`. Delivery: single PR, work-unit commits. Test runner: `cd apps/web && pnpm test:unit`.

## Specs

- **S1 (FR-001)** "Strategy impermanent loss uses only token quantities from on-chain evidence that is tied to the exposure by explicit identity: the vault `Deposit` and `Withdraw` events, the share mint and burn, and the token transfers between the wallet and the wrapper or vault in the same transaction (research §8.3, §8.4). It is never estimated from the pool, from deposits in the same pool, or from a time window."
- **S2 (FR-002)** "As in spec 018 FR-003, it is computed only where the inputs are complete: closed exposures with a single withdrawal: computed, at exit-block prices; open exposures: computed only when the provider's current share value can be read live (FR-006); otherwise `unavailable` with `strategy_share_value_unreadable`; partial withdrawals, several exits, transfer-in baselines (spec 012 FR-025) and non-full price coverage: `unavailable`, with reason codes; an exposure whose excess returned at deposit cannot be separated from the accepted amount: `unavailable` with `strategy_entry_basket_unresolved`."
- **S3 (FR-003)** "The result is persisted per exposure in the engine v2 strategies read model: entry basket, exit basket, HODL value, exit value, impermanent loss, AERO earned, other income and coverage. Request paths stay DB-only, except the live reads FR-006 allows."
- **S4 (FR-004)** "With the FR-002 inputs, strategy positions get the same blocks as deposits: AERO break-even (spec 018 FR-001, FR-002): `(−IL − otherIncomeUsd) / aeroEarned`, with the same statuses. Difference vs holding (spec 018 FR-013): rewards + impermanent loss, never labeled "loss". Asset break-even price (spec 018 FR-014) ... Capital break-even price (spec 018 FR-015): closed exposures, with the same formula and the exit basket. For open exposures it is `unavailable` with `strategy_value_curve_unknown` ..."
- **S5 (FR-005)** "Each block keeps the spec 018 statuses and reason codes. It also carries the FR-002 reason codes and the strategy's coverage state (`share_level` stays visible)."
- **S6 (FR-006)** "For an open exposure, the current exit basket is the user's share of the vault's current token amounts: `userShares / totalSupply × vault token amounts`, read live through the spec 017 FR-006 reader ... It is enabled per provider only after research confirms that formula for that provider's contracts ... Until then, FR-002's `unavailable` applies."
- **S7 (FR-007)** "Each strategy provider needs an adapter that names, from on-chain evidence, the events and calls that give the entry basket, the exit basket, the share mint and burn, and (for FR-006) the share value. Without a confirmed adapter, every block is `unavailable` with `strategy_provider_not_supported`." Mellow first (research §8.11 questions 1, 5, 7, 11); Autopilot later; sAERO Relay `not_applicable`, not a Positions row.
- **S8 (FR-008)** "Strategy blocks never feed the spec 018 pool blocks (FR-007) or the wallet-wide AERO break-even (FR-011, FR-012) until the user decides how (Open decisions D2 and D3). Until then they are shown per position only, and the totals say they exclude strategies."
- **S9 (FR-009)** "Reward ownership does not change: AERO earned by a strategy is only the AERO resolved through `strategy_exposure_id`, and it never appears in a deposit or pool block as well (`AGENTS.md`)."
- **S10 (FR-010)** "The Positions view (spec 019) shows the values in the existing columns and detail blocks, with no new column. The detail adds a note that explains what the strategy figure includes (Definitions, "What the figure includes"), with the wording chosen in D1. Strings live in `i18n/locales/{en,es}/positions.json`."

## Tasks

| ID | Specs | Route | Status | Commit / evidence |
|---|---|---|---|---|
| T1 | S1, S2, S3, S6, S7, S9 | inline | done (5a02ec4) | basket method + read-model inputs; RED seen (module missing, 3 materializer tests failing), GREEN 1810/1810 |
| T2 | S4, S5, S8 | inline | done (97d5a74) | positions mapper/service/KPIs; RED seen (6 mapper, 3 service tests), GREEN 1819/1819 |
| T3 | S8, S10 | inline | done (97d5a74) | KPI meta + detail note + en/es strings; RED seen (2 client tests), GREEN |
| T4 | docs, open decisions | inline | done (ccf46ce) | spec 021 implementation notes, D5 and D6 added |

## Log

- L1 (2026-12-11, user request): "Implement specs/021-strategy-impermanent-loss/spec.md completely and open a PR against upgrades."
- L2 (2026-12-11): every Mellow event is `partial` with `missing_explicit_evidence` (mint/withdraw are `high_action_partial_accounting`), so the basket method accepts that gap only and checks quantities itself; any other gap stays `il_unavailable_coverage`. The repo's verified `LpWrapper` ABI answers research §8.11 Q1 and Q5; it has no `tvl()`, so FR-006 stays off (Q7).
- L3 (2026-12-11): asset and capital break-even stay `break_even_price_not_implemented` for closed strategies, as for deposits (spec 018 open decision 6); open strategies get `strategy_value_curve_unknown` for capital. IL and difference totals on Positions cover deposits only, are partial and name the strategies they leave out (FR-008). A strategy-only read makes one cached snapshot read for the AERO price only when a strategy has a computed IL; otherwise no live read (spec 019 FR-031 test kept).
- L4 (2026-12-11): final checks: unit 1819/0, tsc clean, eslint 0 errors (1 base warning), i18n parity, ds:check pass. PR #30 against `upgrades`, Copilot requested once. Not run: re-analysis on real data, reference-wallet regression (D4), browser check.
- L5 (2026-12-11, Copilot cycle 1 on PR #30, 4 findings, all fixed with RED first): (1) persisted `rewardsUsd` over every owned reward, null when any is unpriced, so difference vs holding is unavailable with `strategy_rewards_unpriced`; (2) strategy-only reads only peek the cached snapshot (`peekLiveSnapshot`), never start a live read; otherwise `strategy_aero_price_not_cached` (D5 resolved, FR-031 kept); (3) an entry counts only when its transaction shows this wallet received the shares; (4) pools with AERO as a token have unresolved exits because `Withdraw.amount0/amount1` is not persisted (new D7). Checks: unit 1824/0, tsc clean, eslint 0 errors (base warning), i18n parity, ds:check pass.
