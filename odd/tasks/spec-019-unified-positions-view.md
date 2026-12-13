# Spec 019: Unified Positions View

Objective: merge `/deposits` and `/strategies` into one `/positions` view (spec `specs/019-unified-positions-view/spec.md`).
Branch: `feat/spec-019-unified-positions-view` (base `upgrades`). Delivery: single PR, work-unit commits. Runner: `cd apps/web && pnpm test:unit`.

## Specs

Quotes are verbatim from `specs/019-unified-positions-view/spec.md`; the spec file stays the authority for every detail not quoted here.

- **S1 (FR-001)** "A single route `/positions` replaces `/deposits` and `/strategies`. The navigation shows one item, labeled \"Positions\" (es: \"Posiciones\"), in place of the Deposits and Strategies items."
- **S2 (FR-002, FR-003, FR-005)** "Every row exposes the same `PositionSummaryView` fields, whatever its kind" / "The fields map from the existing read models one to one. No new valuation is introduced." / "A strategy field that is `null` today stays `unavailable`; it is never replaced by zero." / "Values are taken from the source read model unchanged."
- **S3 (FR-004)** "`open_in_range` and `open_out_of_range`: open deposits [...]; `open`: an open strategy exposure [...]; `closed`: closed deposits and closed strategies; `unknown`: strategy status `unknown` (spec 012). It is shown with its reason and only matches the \"all\" status filter."
- **S4 (FR-006, FR-007)** "Every row, the detail header and every cross-link show the kind in a \"Type\" field (es: \"Tipo\"): \"Deposit\" (es: \"Depósito\") for `deposit` and \"Strategy\" (es: \"Estrategia\") for `strategy`, with the strategy's protocol next to it (today only \"Mellow\")." / "Each strategy row carries its `protocol`." / "Until then no Aero strategy is detected or inferred."
- **S5 (FR-008)** "The list has one column catalog, in this order: Position (label), Type (FR-006), Pool, Status, Opened, Closed, Net capital, Current or closed value, Range share (FR-008a), Status badge (FR-008b), Rewards, Impermanent loss, Difference vs holding, Realized PnL, Unrealized PnL, Total return (USD and %), Estimated APR, AERO break-even, Coverage, Confidence." / "A cell whose field is not applicable to the row's kind shows the not-applicable marker" / "stored in `localStorage` keyed by `(chainId, walletAddress)`. The old deposits preferences are not migrated".
- **S6 (FR-008a)** "Until then the column shows `unavailable` with `range_share_formula_unverified`; no denominator is guessed." / "Out of range: 0%, labeled \"out of range, earns nothing now\". Closed deposits and basic (non-concentrated) pools: `not_applicable` [...]. Strategy rows: `not_applicable`."
- **S7 (FR-008b)** "Every open deposit shows the spec 020 FR-012 badge [...]. The badge links to the matching section of the position cockpit (FR-015). Closed deposits and strategy rows: `not_applicable`".
- **S8 (FR-009, FR-009a)** "One KPI strip summarizes the filtered set" (count with open/closed and kind split; net capital and current value; rewards, impermanent loss, difference vs holding; realized and total return). "If any included position is not `full`, the KPI is `partial` and shows how many positions it includes and excludes, never a confident total." / "The KPI strip does not show the wallet-wide AERO break-even price".
- **S9 (FR-010 to FR-014)** "For strategies it is `unavailable` with reason code `strategy_il_not_computed`" / "A sum is never shown when one of its terms is unavailable." / "Strategies are `unavailable` with `strategy_composition_not_reconstructed`" / "This spec adds only the two strategy reason codes above."
- **S10 (FR-015, FR-016, FR-024)** "Selecting a row opens one detail panel (desktop) or full-screen view (narrow screens)" with shared header, shared results block, the spec 020 cockpit for an open deposit, and the unchanged kind-specific sections. "`/positions/{positionKey}` is the full-screen detail, with the same content as FR-015."
- **S11 (FR-017, FR-018)** "Ownership rules do not change" / "A reward is owned by at most one position. The Positions total equals deposit-owned rewards plus strategy-owned rewards, with no reward counted twice." / "Every identity (position key, pool, reward, query key, URL parameter) carries `chainId`."
- **S12 (FR-019, FR-020)** Filters: kind (default `all`), status (default `open`; "Range filters match deposits only, and the chip says so"), pool, date range (opened date), return sign, coverage, search ("over label, pool label, token id and strategy references"), protocol ("It matches strategies only"), removable chips. Sorts "`opened_desc`, `opened_asc`, `value_desc`, `value_asc`, `return_desc`, `return_asc`, `returnpct_desc`, `returnpct_asc`, `coverage_asc`, `coverage_desc`. Ties break by position key [...]. The default is `value_desc` [...]. Closed positions sort by their closed value."
- **S13 (FR-021, FR-022)** "`kind`, `status`, `protocol`, `pool`, `from`, `to`, `returnSign`, `coverage`, `search`, `sort`, `page`, `pageSize`, `selected`. `selected` holds a position key. Default values are omitted from the URL. Invalid values fall back to the default and are never guessed." / "Sorting, filtering and pagination run on the server over the merged set [...]. Page sizes are 10, 25, 50 and 100, default 25."
- **S14 (FR-023)** Old routes redirect: "`/deposits?…` → `/positions?kind=deposit&…`. `status=open_active` maps to `open_in_range`, `selectedDepositId=X` to `selected=deposit:X`." / "`/deposits/{depositId}` → `/positions/deposit:{depositId}`." / "`/strategies?…` → `/positions?kind=strategy&…`. `status=active` maps to `open`, `returnSign=any` to `all`, `selectedStrategyId=X` to `selected=strategy:{chainId}:X`." / "`/strategies/{strategyId}` → `/positions/strategy:{chainId}:{strategyExposureId}`." / "If an old id cannot be mapped to a position key [...] the redirect lands on the filtered list without a selection and shows a \"position not found\" note. It never selects a different position." / "`returnTo` keeps working for detail pages."
- **S15 (FR-025, FR-026)** "The sidebar [...] shows one `positions` item with the same analysis gating as today's two items." / "The Pools \"open deposits\" link [...] opens `/positions?pool={poolId}` with `kind=all`" / "The deposit-to-strategy cross-link [...] becomes a link to the strategy row in the same view."
- **S16 (FR-027 to FR-030)** Locked until a successful analysis; empty states "no analyzed activity; no positions of either kind; no positions matching the filters (with a \"clear filters\" action); and, with `kind=strategy`, \"no strategy exposure detected\"." Re-analysis refreshes "without a reload, keeping the URL state". "adds no second page-level coverage banner".
- **S17 (FR-031, FR-032)** "The list and detail read only from the engine v2 deposits and strategies read models." / "Strategy rows add no live read." / "User-facing strings live in a new `i18n/locales/{en,es}/positions.json` namespace and `navigation.json` `items.positions`."
- **S18 (Amends)** Product spec §10.26 naming and §12.4/§12.5 screens are amended in the same change.

## Tasks

| ID | Specs | Route | Status | Commit |
|---|---|---|---|---|
| T1 | S2, S3, S4, S6, S7, S9, S11 | inline | done | 952e415 |
| T2 | S8, S11, S12, S13, S16, S17 | inline | done | 9c88b17 |
| T3 | S1, S13, S14, S15 | inline | done | 11a40df |
| T4 | S4, S5, S8, S10, S16, S17 | inline | done | 674eaa6, 3ece29a |
| T5 | S18 | inline | done | docs commit |

Route note: one bounded writer works the whole feature inline; no writer trigger applies inside it.

## Log

- **L1** Implement specs/019-unified-positions-view/spec.md completely and open a PR against upgrades.
- **L2** (2026-12-11) Baseline on `upgrades` (78240c3): `pnpm test:unit` 1725 pass, 0 fail.
- **L3** (2026-12-11) T1-T3: server model, list/detail API, old URL redirects; RED observed per rule before each implementation.
- **L4** (2026-12-11) T4: client view models (RED: module missing, then 12 pass), query keys in the refresh scope, screen, detail panel and page. Full suite 1776 pass, 0 fail; tsc clean; i18n and ds checks pass.
- **L5** (2026-12-11) T5: product spec §10.26/§12.4/§12.5 notes and spec 019 implementation notes with one open question on the range share live read.
- **L6** (2026-12-11) Copilot cycle 1 on PR #29: 12 findings fixed. RED observed for returnTo normalization, legacy strategy id resolution, share-cost-unknown net capital, inverted date range, placeholder identity, analysis refresh keys, column toggling, header sort mapping, detail "As of" age and the DB-only strategy scope; not-found close action, toned secondary text and density are component changes without a render runner. Full suite 1787 pass, 0 fail; tsc, eslint, i18n and ds checks pass.
- **L7** (2026-12-11) Copilot cycle 2 on PR #29: 5 findings fixed. RED observed for the server-resolved strategy cross-link, non-string returnTo, narrow-screen URL selections and the estimate mark on strategy figures; the error-state close action is a component change without a render runner. Full suite 1791 pass, 0 fail; tsc, eslint, i18n and ds checks pass.
