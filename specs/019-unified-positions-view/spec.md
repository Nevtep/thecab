# Feature Spec 019: Unified Positions View

**Status**: Draft. **Depends on**: spec 010 (deposits lifecycle), spec 012 (strategies lifecycle), spec 016 (engine v2 read models), spec 017 (Aero support, FR-006 live reads), spec 018 (AERO break-even, net LP result, asset and capital break-even; draft on the `kind-fermi-b8b99c` worktree, not yet on `main`).
**Amends**: product spec §10.26 "Naming rules" (see FR-001 and Open decision D1), spec 010 FR-006, FR-012, FR-012a, FR-018, FR-024, FR-L01 to FR-L04, and spec 012 FR-018, FR-019, FR-028, FR-029.

## Goal

Merge the current Deposits screen (`/deposits`, spec 010) and Strategies screen (`/strategies`, spec 012) into one Positions view. Manual deposits and strategy exposures appear in one list, with one set of columns and metrics, and each row says which kind it is. Analysis, reward ownership and coverage rules do not change: this is a presentation and navigation merge, not a new accounting model.

## Motivation

The user decided (2026-12-10) that deposits and strategies should live in one view that shows the same data for both. Today:

- The two screens have different columns, filters, sorts, page sizes and KPI strips (`features/deposits`, `features/strategies`).
- The same questions ("what did this position earn, and is it ahead of holding?") need two screens.
- Aero has no automatic strategies. Strategy rows cover past Mellow activity only, so a full screen for them is mostly empty for current users.

Strategies stay supported: the view must keep showing them, without assuming that new strategy sources exist.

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

- **FR-001 (one view, one name)** A single route `/positions` replaces `/deposits` and `/strategies`. The navigation shows one item, labeled "Positions" (es: "Posiciones"), in place of the Deposits and Strategies items. This amends product spec §10.26, which today says to avoid "Positions" as the primary user-facing term. Internal names (`Deposit`, `StrategyExposure`) do not change.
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

- **FR-006** Every row, the detail header and every cross-link show the kind with a badge: "Manual deposit" for `deposit` and "Strategy" for `strategy`, with the protocol (today only "Mellow") next to it. The badge text is localized (en, es). The wording is Open decision D5.
- **FR-007** A strategy row that has no Aero-era activity carries no extra "legacy" label beyond the protocol, unless spec 017 FR-002 already labels its pool "Aerodrome (legacy)".

### List, columns and KPIs

- **FR-008 (columns)** The list has one column catalog, in this order: Position (label, kind badge), Pool, Status, Opened, Closed, Net capital, Current or closed value, Rewards, Impermanent loss, Difference vs holding, Realized PnL, Unrealized PnL, Total return (USD and %), Estimated APR, AERO break-even, Coverage, Confidence.
  - A cell whose field is not applicable to the row's kind shows the not-applicable marker, never "—" with a coverage warning.
  - Column visibility and density keep spec 010 FR-024a: stored in `localStorage` keyed by `(chainId, walletAddress)`. The old deposits preferences are not migrated, because the column catalog changed.
  - Share balance (spec 012 FR-004) moves from the list to the strategy detail (FR-015). See Open decision D6.
- **FR-009 (KPI strip)** One KPI strip summarizes the filtered set:
  - position count, with open and closed counts and the split by kind;
  - net capital and current value;
  - total rewards, total impermanent loss and their sum labeled "difference vs holding" (spec 018 FR-013);
  - realized and total return.
  - Each KPI shows its coverage. If any included position is not `full`, the KPI is `partial` and shows how many positions it includes and excludes, never a confident total.

### Spec 018 metrics on every position

- **FR-010 (AERO break-even, spec 018 FR-001 and FR-002)** Every row carries the `aeroBreakEven` block. For deposits it is computed exactly as spec 018 defines it. For strategies it is `unavailable` with reason code `strategy_il_not_computed`, because the engine computes impermanent loss only for manual deposits (spec 018 FR-003) and no impermanent-loss method exists for strategy exposures. See Open decision D4.
- **FR-011 (net LP result, spec 018 FR-013)** Every row shows rewards, impermanent loss and their sum, labeled "difference vs holding" (es: "diferencia con holdear"), never "loss".
  - For a strategy row, the rewards are shown, and the impermanent loss and the sum are `unavailable` with `strategy_il_not_computed`.
  - A sum is never shown when one of its terms is unavailable.
- **FR-012 (asset break-even price, spec 018 FR-014)** The detail of every position shows the block. Deposits follow spec 018 FR-014 and its `unavailable` cases. Strategies are `unavailable` with `strategy_il_not_computed`, because the HODL basket needs the same impermanent-loss inputs.
- **FR-013 (capital break-even price, spec 018 FR-015)** The detail of every position shows the block. Deposits follow spec 018 FR-015. Strategies are `unavailable` with `strategy_composition_not_reconstructed`, because spec 012 FR-021 reconstructs strategy value at share level only and the price curve of the vault's holdings is not known.
- **FR-014** These blocks reuse spec 018's statuses and reason codes. This spec adds only the two strategy reason codes above. A strategy-level value is never derived from its pool's deposits or from another strategy.

### Detail

- **FR-015 (detail layout)** Selecting a row opens one detail panel (desktop) or full-screen view (narrow screens), as in spec 010 FR-L05 and FR-L06. It has:
  1. A shared header: label, kind badge, pool, status, dates, the identity reference (NFT token id for a deposit, strategy and wrapper references for a strategy), current or closed value, total return, coverage and confidence.
  2. A shared results block: the FR-002 metrics and the spec 018 blocks (FR-010 to FR-013).
  3. Kind-specific sections, unchanged from today:
     - deposit: range indicator (spec 010 FR-021), value chart, performance decomposition, lifecycle timeline, token movements table, covered-range note;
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
  - Status: `all`, `open` (any open status), `open_in_range`, `open_out_of_range`, `closed`. The default is Open decision D2. Range filters match deposits only, and the chip says so;
  - Pool;
  - Date range (opened date);
  - Return sign: `all`, `positive`, `negative`;
  - Coverage: `all`, `full`, `share_level`, `partial`, `unknown`;
  - Search, over label, pool label, token id and strategy references.
  - Active filters show as removable chips. The strategies `protocol` filter is removed, because the kind filter and the protocol badge replace it.
- **FR-020 (sort)** Named sorts, applied to the merged set: `opened_desc`, `opened_asc`, `value_desc`, `value_asc`, `return_desc`, `return_asc`, `returnpct_desc`, `returnpct_asc`, `coverage_asc`, `coverage_desc`. Ties break by position key, so the order is deterministic. The default is Open decision D3.
- **FR-021 (URL state)** All data-defining state lives in the URL, as in spec 010 FR-024: `kind`, `status`, `pool`, `from`, `to`, `returnSign`, `coverage`, `search`, `sort`, `page`, `pageSize`, `selected`. `selected` holds a position key. Default values are omitted from the URL. Invalid values fall back to the default and are never guessed.
- **FR-022 (pagination)** Sorting, filtering and pagination run on the server over the merged set, never by paging each kind separately. Page sizes are 10, 25, 50 and 100, default 25.

### Routes, navigation and cross-links

- **FR-023 (old routes)** The old routes redirect to the Positions view, keeping their meaning:
  - `/deposits?…` → `/positions?kind=deposit&…`. `status=open_active` maps to `open_in_range`, `selectedDepositId=X` to `selected=deposit:X`. The other parameters keep their names.
  - `/deposits/{depositId}` → `/positions/deposit:{depositId}`.
  - `/strategies?…` → `/positions?kind=strategy&…`. `status=active` maps to `open`, `returnSign=any` to `all`, `selectedStrategyId=X` to `selected=strategy:{chainId}:X`. `protocol` is dropped.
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

- **FR-031** The list and detail read only from the engine v2 deposits and strategies read models. The only request-time live reads are those spec 017 FR-006 and spec 018 FR-006 already allow for open deposits (current value, range, pending AERO, current AERO price). Strategy rows add no live read.
- **FR-032** User-facing strings live in a new `i18n/locales/{en,es}/positions.json` namespace and `navigation.json` `items.positions`. The kind-specific detail sections may keep their keys in `deposits.json` and `strategies.json`. No hardcoded strings; numbers, money and dates use the existing locale-aware helpers.

## Out of scope

- A new impermanent-loss method for strategy exposures (Open decision D4).
- New strategy sources or protocols. Aero has no automatic strategies today (spec 017, Out of scope).
- Changes to reward ownership, attribution or the engine read models beyond the fields FR-002 needs.
- Changes to the Pools, Rewards or Activity screens, other than the cross-links in FR-025 and FR-026.
- veAERO locks, which stay in Governance.

## Success criteria

- On the reference wallet, the Positions count equals the old Deposits count plus the old Strategies count, and every old row appears exactly once.
- Σ position rewards equals deposit-owned rewards plus strategy-owned rewards, and no reward id is attributed to more than one position.
- Every deposit row reproduces the spec 018 success criteria (break-even about $0.843, $0.323 and $0.518 for tokenIds 6338802, 6730644 and 7199926).
- Every strategy row shows the spec 018 blocks as `unavailable` with the reason codes of FR-010 to FR-013, never as a value.
- Every old URL in FR-023 lands on the same filters and selection, or on the "position not found" note.
- No KPI or row shows a confident total when coverage is partial.
- Coverage follows `AGENTS.md`: unit tests for the mappers, URL state (parse, serialize, old-route mapping), the merged repository and route, and the ownership regression (pool total = deposit-owned + strategy-owned). No Playwright or browser tests; UI signoff is manual.

## Open decisions

- **D1 (naming)** Product spec §10.26 says "Avoid using `Positions` as the primary user-facing term", and keeps "Deposits" and "Strategies" as separate menu labels. FR-001 amends it to "Positions" / "Posiciones". Confirm the amendment and the label, so §10.26 can be updated in the same change.
- **D2 (default status filter)** Spec 010 FR-005a sets "open" as the default, but the code defaults to "all" (`createDefaultDepositsListUrlState`), and Strategies defaults to "all". Which default should Positions use: `open` or `all`?
- **D3 (default sort)** Deposits sort by opened date (newest first) and Strategies by current value (highest first). Which one should Positions use?
- **D4 (impermanent loss for strategies)** With no IL method for strategy exposures, every spec 018 metric is `unavailable` on strategy rows (FR-010 to FR-013). Recommendation: keep it that way, because strategies are past Mellow only and their coverage is share-level. The alternative is a separate spec that defines IL for vault shares from on-chain vault composition.
- **D5 (kind badge wording)** FR-006 proposes "Manual deposit" and "Strategy · Mellow" (es: "Depósito manual", "Estrategia · Mellow"). Confirm, or choose other wording such as "Manual" and "Automated".
- **D6 (share balance)** Spec 012 FR-004 lists share balance as a list column. FR-008 moves it to the strategy detail, because it does not apply to deposits. Confirm, or keep it as an optional column hidden by default.
- **D7 (portfolio AERO break-even)** Spec 018 FR-011 and FR-012 put the wallet-wide AERO break-even in the Pools header. Should the Positions KPI strip also show it, or does it stay in Pools only?
