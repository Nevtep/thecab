# Feature Spec 019: Unified Positions View

**Status**: Draft. **Depends on**: spec 010 (deposits lifecycle), spec 012 (strategies lifecycle), spec 016 (engine v2 read models), spec 017 (Aero support, FR-006 live reads), spec 018 (AERO break-even, net LP result, asset and capital break-even), spec 020 (out-of-range decision panel: the position cockpit, FR-011, and the status badge, FR-012).
**Amends**: product spec §10.26 "Naming rules" (FR-001, user decision 2026-12-10) and the §12.5 acceptance criterion "Strategies is a first-class menu section"; replaces the §12.4 Deposits and §12.5 Strategies screens with one Positions screen; spec 010 FR-005a, FR-006, FR-012, FR-012a, FR-018, FR-024, FR-L01 to FR-L04; spec 012 FR-008, FR-018, FR-019, FR-028, FR-029; and, through FR-009a, the placement in spec 018 FR-011 (updated in the same change).
**Follow-up spec**: spec 021 (impermanent loss and spec 018 metrics for strategy exposures).

## Goal

Merge the current Deposits screen (`/deposits`, spec 010) and Strategies screen (`/strategies`, spec 012) into one Positions view. Manual deposits and strategy exposures appear in one list, with one set of columns and metrics, and each row says which kind it is. Analysis, reward ownership and coverage rules do not change: this is a presentation and navigation merge, not a new accounting model.

## Motivation

The user decided (2026-12-10) that deposits and strategies should live in one view that shows the same data for both. Today:

- The two screens have different columns, filters, sorts, page sizes and KPI strips (`features/deposits`, `features/strategies`).
- The same questions ("what did this position earn, and is it ahead of holding?") need two screens.
- Aero has no automatic strategies. Strategy rows cover past Mellow activity only, so a full screen for them is mostly empty for current users.

Strategies stay supported: the view must keep showing them, without assuming that new strategy sources exist. When Aero ships its automated management feature (the user calls it Autopilot), those exposures will be strategies too, and they will appear in this same view (FR-007).

## Why the screens were separate, and what this spec keeps

The product spec records the reasons for the split:

- **§10.1 principle 2**: "Manual deposits and automated strategies must remain separate analytical concepts." The risk was misattribution. A Mellow vault holds its own Aerodrome positions, so modeling a vault share as a manual NFT deposit would attribute the vault's rewards, rebalances and value to the user's own positions, and count them twice in pool totals (§10.9 Deposit, §10.10 Strategy, §10.11 StrategyExposure).
- **§10.10**: strategies use share-level accounting (`share_level` coverage), and their internal rebalances must never look like a manual rebalance by the user.
- **Protocol research §10.1** (`docs/spec/the-cab-protocol-mechanics-research-aerodrome-mellow.md`), "Do not collapse Pools, Deposits, and Strategies": the incorrect model is `Pool = Position = Strategy`.
- **§10.26**: "Positions" was the name of the legacy internal `PositionInstance` model (§9.6), which keyed manual NFTs and Mellow shares under one identity. Avoiding "Positions" in the menu was a way to keep that mixed model out of the product layer.

The docs give no reason why the two kinds must sit on separate screens beyond those analytical rules. This spec keeps every one of them: each row has exactly one kind, read from its own read model; rewards keep their owners (FR-017); strategy coverage and internal events stay strategy-specific (FR-015); and `PositionInstance` stays out of the product layer. Only the menu and the list are merged.

## Definitions

- **Position**: one row of the Positions view. It is either a manual deposit (spec 010 `DepositSummaryView`) or a strategy exposure (spec 012 `StrategySummaryView`). A position is never both.
- **Kind**: `deposit` or `strategy`. It comes from the read model the row was read from, never from pool, time window or value.
- **Position key**: `{kind}:{chain-scoped id}`.
  - Deposit: `deposit:{depositId}`. The engine v2 deposit id is already `chainId:positionManager:tokenId` (spec 018 FR-010).
  - Strategy: `strategy:{chainId}:{strategyExposureId}`.
  - The key is the only identity used in URLs, query keys, selection and cross-links.
- **Not applicable** (`not_applicable`): a field that has no meaning for this kind (for example a CL price range on a strategy). It differs from **unavailable** (`unavailable`), which means the field has a meaning but the data is missing. The two are rendered differently.

## Requirements

### Model

- **FR-001 (one view, one name)** A single route `/positions` replaces `/deposits` and `/strategies`. The navigation shows one item, labeled "Positions" (es: "Posiciones"), in place of the Deposits and Strategies items. This amends product spec §10.26, which said to avoid "Positions" as the primary user-facing term (user decision, 2026-12-10). Internal names (`Deposit`, `StrategyExposure`) do not change.
- **FR-002 (position model)** Every row exposes the same `PositionSummaryView` fields, whatever its kind:
  - identity: `positionKey`, `kind`, `chainId`, `label`, `poolId`, `poolLabel`, `poolMappingStatus` (`confirmed` for deposits, as reported by spec 012 for strategies);
  - lifecycle: `status` (FR-004), `openedAt`, `closedAt`;
  - capital and value: `netCapitalUsd`, `currentValueUsd` (open) or `closedValueUsd` (closed), `currentValueAsOf`;
  - results: `totalRewardsUsd`, `realizedPnlUsd`, `unrealizedPnlUsd`, `totalReturnUsd`, `totalReturnPct`, `estimatedAnnualizedReturnPct`;
  - spec 018 blocks (FR-010 to FR-013);
  - trust: `coverageStatus`, `confidence`, `coverageReasonCodes`.
- **FR-003 (field mapping)** The fields map from the existing read models one to one. No new valuation is introduced.

  | Position field | Deposit (spec 010) | Strategy (spec 012) |
  |---|---|---|
  | `label` | `positionLabel` (FR-003a format) | `strategyLabel` |
  | `netCapitalUsd` | `capitalEnteredUsd − capitalWithdrawnUsd` (FR-022) | `depositedValueUsd − withdrawnValueUsd` |
  | `currentValueUsd` / `closedValueUsd` | `currentValueUsd` | `currentEstimatedValueUsd` / `closeValueUsd` |
  | `totalRewardsUsd` | deposit-owned rewards | rewards resolved through `strategy_exposure_id` |
  | other result fields | same name | same name |

  A strategy field that is `null` today stays `unavailable`; it is never replaced by zero.
- **FR-004 (status)** One status set for both kinds:
  - `open_in_range` and `open_out_of_range`: open deposits, from spec 010 `open_active` and `open_out_of_range`;
  - `open`: an open strategy exposure. Range does not apply to strategies;
  - `closed`: closed deposits and closed strategies;
  - `unknown`: strategy status `unknown` (spec 012). It is shown with its reason and only matches the "all" status filter.
- **FR-005 (coverage and confidence)** Coverage keeps the shared set `full`, `share_level`, `partial`, `unknown`. Confidence uses the union `high`, `medium`, `low`, `degraded`, `unknown`. Values are taken from the source read model unchanged.

### Kind labeling

- **FR-006** Every row, the detail header and every cross-link show the kind in a "Type" field (es: "Tipo"): "Deposit" (es: "Depósito") for `deposit` and "Strategy" (es: "Estrategia") for `strategy`, with the strategy's protocol next to it (today only "Mellow"). The kind filter (FR-019) uses the same words (user decision, 2026-12-10).
- **FR-007 (strategy providers)** `strategy` covers every automated strategy provider, not only Mellow. Each strategy row carries its `protocol`.
  - Today the only provider is Mellow, with past Aerodrome-era activity only. Its rows keep the "Aerodrome (legacy)" pool label where spec 017 FR-002 applies.
  - Aero's future automated management of liquidity (Autopilot, as the user calls it) will be a strategy provider in this view. Aero's existing Autopilot for staked AERO (the sAERO Relay) holds one asset, not liquidity, so it stays in Governance and is not a Positions row. Detecting it needs its own spec with on-chain evidence, as spec 012 did for Mellow. Until then no Aero strategy is detected or inferred.
  - Adding a provider adds rows and a protocol value. It changes neither the columns nor the position model.

### List, columns and KPIs

- **FR-008 (columns)** The list has one column catalog, in this order: Position (label), Type (FR-006), Pool, Status, Opened, Closed, Net capital, Current or closed value, Range share (FR-008a), Status badge (FR-008b), Rewards, Impermanent loss, Difference vs holding, Realized PnL, Unrealized PnL, Total return (USD and %), Estimated APR, AERO break-even, Coverage, Confidence.
  - A cell whose field is not applicable to the row's kind shows the not-applicable marker, never "—" with a coverage warning.
  - Column visibility and density keep spec 010 FR-024a: stored in `localStorage` keyed by `(chainId, walletAddress)`. The old deposits preferences are not migrated, because the column catalog changed.
  - The strategy share balance (spec 012 FR-004) is shown in the strategy detail only (FR-015), not as a list column, because it does not apply to deposits (user decision, 2026-12-10).
- **FR-008a (range share)** For an open concentrated-liquidity deposit, the row shows its share of the liquidity that is active in the pool's current range: the position's liquidity divided by the pool's active liquidity at the current tick, as a percentage. While the price is in range, this is roughly the fraction of what the range pays out that the position earns (user request, 2026-12-10).
  - It is a current reading, read live through the spec 017 FR-006 reader (about 45 s cache, last value with its age on failure). It changes when other users add or remove liquidity. It is never persisted as accounting and never shown as a historical average.
  - **Pending on-chain check**: Aerodrome concentrated pools track staked liquidity apart from total liquidity (the live `ticks()` ABI in `server/live/abis.ts` returns `stakedLiquidityNet`). A staked position earns gauge emissions and an unstaked one earns trading fees, so the denominator is probably active staked liquidity for a staked position and active unstaked liquidity for an unstaked one. The formula is fixed only after that check against the pool contract. Until then the column shows `unavailable` with `range_share_formula_unverified`; no denominator is guessed.
  - Out of range: 0%, labeled "out of range, earns nothing now". Closed deposits and basic (non-concentrated) pools: `not_applicable` until a later spec covers basic pools. Strategy rows: `not_applicable`.
- **FR-008b (status badge)** Every open deposit shows the spec 020 FR-012 badge ("In range", "Near the range", "Re-range covers", "Volatility above break-even", or "Unavailable" with its reason code), computed and worded exactly as spec 020 defines it. The badge links to the matching section of the position cockpit (FR-015). Closed deposits and strategy rows: `not_applicable`, because spec 020 analyzes the user's own concentrated-liquidity range and a strategy's range is managed by its vault.
- **FR-009 (KPI strip)** One KPI strip summarizes the filtered set:
  - position count, with open and closed counts and the split by kind;
  - net capital and current value;
  - total rewards, total impermanent loss and their sum labeled "difference vs holding" (spec 018 FR-013);
  - realized and total return.
  - Each KPI shows its coverage. If any included position is not `full`, the KPI is `partial` and shows how many positions it includes and excludes, never a confident total.
- **FR-009a (wallet-wide AERO break-even)** The KPI strip does not show the wallet-wide AERO break-even price (spec 018 FR-011 and FR-012). That figure belongs on the main cockpit, the Overview dashboard (user decision, 2026-12-10), as spec 018 FR-011 now states. The per-position figure stays on every row (FR-010).

### Spec 018 metrics on every position

- **FR-010 (AERO break-even, spec 018 FR-001 and FR-002)** Every row carries the `aeroBreakEven` block. For deposits it is computed exactly as spec 018 defines it. For strategies it is `unavailable` with reason code `strategy_il_not_computed`, because the engine computes impermanent loss only for manual deposits (spec 018 FR-003) and no impermanent-loss method exists for strategy exposures yet. Spec 021 defines that method; until it ships, this reason code stands (user decision, 2026-12-10).
- **FR-011 (net LP result, spec 018 FR-013)** Every row shows rewards, impermanent loss and their sum, labeled "difference vs holding" (es: "diferencia con holdear"), never "loss".
  - For a strategy row, the rewards are shown, and the impermanent loss and the sum are `unavailable` with `strategy_il_not_computed`.
  - A sum is never shown when one of its terms is unavailable.
- **FR-012 (asset break-even price, spec 018 FR-014)** The detail of every position shows the block. Deposits follow spec 018 FR-014 and its `unavailable` cases. Strategies are `unavailable` with `strategy_il_not_computed`, because the HODL basket needs the same impermanent-loss inputs.
- **FR-013 (capital break-even price, spec 018 FR-015)** The detail of every position shows the block. Deposits follow spec 018 FR-015. Strategies are `unavailable` with `strategy_composition_not_reconstructed`, because spec 012 FR-021 reconstructs strategy value at share level only and the price curve of the vault's holdings is not known.
- **FR-014** These blocks reuse spec 018's statuses and reason codes. This spec adds only the two strategy reason codes above. A strategy-level value is never derived from its pool's deposits or from another strategy. When spec 021 ships, strategy rows show the values it computes in the same blocks, with no change to the columns.

### Detail

- **FR-015 (detail layout)** Selecting a row opens one detail panel (desktop) or full-screen view (narrow screens), as in spec 010 FR-L05 and FR-L06. *Amended 2026-12-11 (UX round, PR 48)*: the panel is the shared `CabDetailSheet` on every screen; on narrow screens it fills the viewport instead of redirecting to the full page, so the list stays underneath and the back button closes it. `/positions/<key>` stays as "Open full screen". It has:
  1. A shared header: label, type (FR-006), pool, status, dates, the identity reference (NFT token id for a deposit, strategy and wrapper references for a strategy), current or closed value, total return, coverage and confidence.
  2. A shared results block: the FR-002 metrics and the spec 018 blocks (FR-010 to FR-013).
  2a. For an open deposit: the position cockpit of spec 020 (FR-011 and its "UX layout": status strip, where you stand, market, options, your history here, model notes). Spec 020 owns its content; this spec only places it. Its "where you stand" tiles are the same spec 018 numbers as the results block, not a second computation.
  3. Kind-specific sections, unchanged from today:
     - deposit: range indicator (spec 010 FR-021) with the range share (FR-008a), value chart, performance decomposition, lifecycle timeline, token movements table, covered-range note;
     - strategy: exposure summary with shares (spec 012 FR-011), rewards table, lifecycle timeline, coverage note (spec 012 FR-034).
- **FR-016** Numbers in the list, the KPI strip and the detail header describe the same economic state (spec 010 FR-007, spec 012 FR-026).

### Reward ownership invariants

- **FR-017** Ownership rules do not change (see `AGENTS.md`, "Strategies, Deposits, And Pools"):
  - Strategy rewards resolve through `strategy_exposure_id`.
  - Manual deposit rewards resolve through deposit identity and never include strategy-owned rewards.
  - A reward is owned by at most one position. The Positions total equals deposit-owned rewards plus strategy-owned rewards, with no reward counted twice.
  - Unresolved rewards belong to no position. They are excluded from position totals and surfaced through coverage reason codes.
  - Pool totals keep aggregating resolved deposit rewards plus resolved strategy rewards. Spec 018 pool blocks (FR-007) keep excluding strategy-owned rewards and deposits.
- **FR-018** Every identity (position key, pool, reward, query key, URL parameter) carries `chainId`. Switching chain swaps the whole position set, with no cross-chain bleed (spec 010 FR-016).

### Filters and URL state

- **FR-019 (filters)** The filter bar has, for both kinds:
  - Kind: `all` (default), `deposit`, `strategy`;
  - Status: `all`, `open` (any open status), `open_in_range`, `open_out_of_range`, `closed`. The default is `open` (user decision, 2026-12-10, confirming spec 010 FR-005a; the current deposits code defaults to `all`, which is drift). Range filters match deposits only, and the chip says so;
  - Pool;
  - Date range (opened date);
  - Return sign: `all`, `positive`, `negative`;
  - Coverage: `all`, `full`, `share_level`, `partial`, `unknown`;
  - Search, over label, pool label, token id and strategy references.
  - Protocol: `all` plus each detected strategy provider (today only `mellow`). It matches strategies only.
  - Active filters show as removable chips.
- **FR-020 (sort)** Named sorts, applied to the merged set: `opened_desc`, `opened_asc`, `value_desc`, `value_asc`, `return_desc`, `return_asc`, `returnpct_desc`, `returnpct_asc`, `coverage_asc`, `coverage_desc`. Ties break by position key, so the order is deterministic. The default is `value_desc`, current value from highest to lowest (user decision, 2026-12-10: match the Aero app). Closed positions sort by their closed value.
- **FR-021 (URL state)** All data-defining state lives in the URL, as in spec 010 FR-024: `kind`, `status`, `protocol`, `pool`, `from`, `to`, `returnSign`, `coverage`, `search`, `sort`, `page`, `pageSize`, `selected`. `selected` holds a position key. Default values are omitted from the URL. Invalid values fall back to the default and are never guessed.
- **FR-022 (pagination)** Sorting, filtering and pagination run on the server over the merged set, never by paging each kind separately. Page sizes are 10, 25, 50 and 100, default 25.

### Routes, navigation and cross-links

- **FR-023 (old routes)** The old routes redirect to the Positions view, keeping their meaning:
  - `/deposits?…` → `/positions?kind=deposit&…`. `status=open_active` maps to `open_in_range`, `selectedDepositId=X` to `selected=deposit:X`. The other parameters keep their names.
  - `/deposits/{depositId}` → `/positions/deposit:{depositId}`.
  - `/strategies?…` → `/positions?kind=strategy&…`. `status=active` maps to `open`, `returnSign=any` to `all`, `selectedStrategyId=X` to `selected=strategy:{chainId}:X`. `protocol` keeps its name.
  - `/strategies/{strategyId}` → `/positions/strategy:{chainId}:{strategyExposureId}`.
  - If an old id cannot be mapped to a position key (for example a legacy UUID with no engine v2 row), the redirect lands on the filtered list without a selection and shows a "position not found" note. It never selects a different position.
  - `returnTo` keeps working for detail pages.
- **FR-024 (detail route)** `/positions/{positionKey}` is the full-screen detail, with the same content as FR-015.
- **FR-025 (navigation)** The sidebar (`features/overview/overview.mappers.ts`) shows one `positions` item with the same analysis gating as today's two items. The Overview links to `/deposits` and `/strategies` point to `/positions`, with `kind` preset where the card is kind-specific.
- **FR-026 (cross-links)** The Pools "open deposits" link (`buildDepositsPoolHref`, used by `Pools.container.tsx` and `PoolDetail.container.tsx`) opens `/positions?pool={poolId}` with `kind=all`, so the user sees both kinds in the pool. The deposit-to-strategy cross-link (spec 010 FR-012a) becomes a link to the strategy row in the same view.

### Gating, empty states and refresh

- **FR-027** The view is locked until the wallet has a successful analysis on the active chain (spec 010 FR-001, spec 012 FR-001).
- **FR-028** Empty states distinguish: no analyzed activity; no positions of either kind; no positions matching the filters (with a "clear filters" action); and, with `kind=strategy`, "no strategy exposure detected".
- **FR-029** Re-analysis refreshes the list and an open detail without a reload, keeping the URL state, as in spec 010 FR-020 and FR-L08.
- **FR-030** The view uses the global coverage surface and adds no second page-level coverage banner (spec 010 FR-023). The strategy coverage note stays inside the strategy detail.

### Data access and i18n

- **FR-031** The list and detail read only from the engine v2 deposits and strategies read models. The only request-time live reads are those spec 017 FR-006 and spec 018 FR-006 already allow for open deposits (current value, range, pending AERO, current AERO price), plus the pool's current active liquidity for the range share (FR-008a), which is current state of the same position. Strategy rows add no live read.
- **FR-032** User-facing strings live in a new `i18n/locales/{en,es}/positions.json` namespace and `navigation.json` `items.positions`. The kind-specific detail sections may keep their keys in `deposits.json` and `strategies.json`. No hardcoded strings; numbers, money and dates use the existing locale-aware helpers.

## Out of scope

- The impermanent-loss method for strategy exposures, which is spec 021.
- Detecting Aero's future automated strategies (Autopilot), which needs its own spec (FR-007).
- New strategy sources or protocols. Aero has no automatic strategies today (spec 017, Out of scope).
- Changes to reward ownership, attribution or the engine read models beyond the fields FR-002 needs.
- Changes to the Pools, Rewards or Activity screens, other than the cross-links in FR-025 and FR-026.
- veAERO locks, which stay in Governance.

## Success criteria

- On the reference wallet, the Positions count equals the old Deposits count plus the old Strategies count, and every old row appears exactly once.
- Σ position rewards equals deposit-owned rewards plus strategy-owned rewards, and no reward id is attributed to more than one position.
- No double counting between kinds, pinned by regression tests on the reference wallet:
  - no NFT owned by a strategy vault or wrapper appears as a deposit row (spec 010 FR-012; research §10.2); a strategy is one row worth the user's share of the vault;
  - no reward id is attributed to both a deposit and a strategy exposure;
  - Σ current value over all positions equals Σ deposit values plus Σ strategy values, with no position counted in both.
- For an open in-range deposit, the range share matches a manual on-chain reading of the position's liquidity over the pool's active liquidity at the same block, once the FR-008a formula is confirmed.
- Every deposit row reproduces the spec 018 success criteria (break-even about $0.843, $0.323 and $0.518 for tokenIds 6338802, 6730644 and 7199926).
- Until spec 021 ships, every strategy row shows the spec 018 blocks as `unavailable` with the reason codes of FR-010 to FR-013, never as a value.
- Every old URL in FR-023 lands on the same filters and selection, or on the "position not found" note.
- No KPI or row shows a confident total when coverage is partial.
- Coverage follows `AGENTS.md`: unit tests for the mappers, URL state (parse, serialize, old-route mapping), the merged repository and route, and the ownership regression (pool total = deposit-owned + strategy-owned). No Playwright or browser tests; UI signoff is manual.

## Decisions (user, 2026-12-10)

- **D1 (naming)**: confirmed. The view is "Positions" / "Posiciones"; product spec §10.26 is amended in the same change.
- **D2 (default status filter)**: `open`.
- **D3 (default sort)**: current value, highest first.
- **D4 (impermanent loss for strategies)**: `unavailable` for now; spec 021 defines it for Mellow and future providers.
- **D5 (type label)**: a "Type" field with "Deposit" / "Strategy" (FR-006).
- **D6 (strategy share balance)**: in the strategy detail only (FR-008). Deposits get a share-like figure of their own, the range share (FR-008a).
- **D7 (wallet-wide AERO break-even)**: on the Overview dashboard, not in the Positions KPI strip (FR-009a).

## Open decisions

None. The range share formula (FR-008a) waits for an on-chain check, not for a product decision.

## Implementation notes (2026-12-11)

- **Range share (FR-008a)**: no on-chain check of the formula was run, so no live active-liquidity read was added. An open in-range concentrated deposit, and any open deposit whose pool kind is unknown, shows the range share as `unavailable` with `range_share_formula_unverified`. An open out-of-range concentrated deposit shows 0% with "out of range, earns nothing now", because a position out of range has no active liquidity. Closed deposits, basic pools and strategies show `not_applicable`.
- **Strategy dates (FR-002)**: the strategy read model has no opened or closed field. `openedAt` is the earliest persisted lifecycle event of type `strategy_deposit`, `share_receive`, `baseline_transfer_in` or `stake`; `closedAt` (closed exposures only) is the latest `strategy_withdraw`, `share_redeem` or `close` event. With none of them the date is empty.
- **Deposit total return**: `totalReturnUsd` is empty when the deposit's value change is not evidenced (the same rule the deposit detail uses), so the return-sign filter leaves those rows out instead of guessing a sign.
- **Status badge (FR-008b)**: spec 020 computes badges for open concentrated-liquidity deposits only; open basic-pool deposits show `not_applicable`.
- **Asset and capital break-even (FR-012, FR-013)**: spec 018 FR-014 and FR-015 are implemented (`server/deposits/positionBreakEven.ts`), so deposits show the real figures or their own reason codes; only strategies still show `break_even_price_not_implemented` (spec 021).
- **Old URLs (FR-023)**: an old `/deposits` URL without a status filter opens the new default (`open`); an old deposit id without its chain prefix, or an old strategy id with no exposure match, opens the list with a "position not found" note (`notFound=1`, not data-defining) and selects nothing. The old list APIs `/api/deposits` and `/api/strategies` stay, because the kind-specific detail sections still use the detail APIs.
- **Deposit-to-strategy cross-link (FR-026)**: engine v2 does not set the deposit's strategy cross-link, so the link shows only for legacy rows that carry it.

### Questions for the user

1. "Should the range share read the pool's active liquidity live (one cached multicall per pool), once someone confirms on chain that position liquidity over pool active liquidity at the current tick matches the range's payout share?"

