# aero-ux-detail-sheet
Objective: one detail-sheet interaction for every list screen, plus a consistent cockpit band per section. Presentation and navigation only.
Branch: aero/ux-detail-sheet (PR against `upgrades`). Delivery: work-unit commits. Runner: `npm run -s test:unit` from apps/web.

## Specs
- S1 Shared primitive `CabDetailSheet`: right-side sheet on desktop, full-height on mobile, role="dialog" aria-modal, focus moves in and returns to the row, ESC and backdrop close, body scroll locked, prev/next row buttons with arrow keys, title + subtitle + close button, optional footer.
- S2 Selection lives in the URL so the browser Back button closes the sheet and links are shareable; small tested helper. Identities carry chainId where the row has one.
- S3 DataTable row-activation contract: whole row clickable and keyboard-activatable (Enter/Space), visible selected state, sticky header, consistent density; remove the inline expanded-row pattern on converted screens (and the dead API).
- S4 Convert in order: Positions, Pools, Deposits, Rewards events, Activity events, Governance (rewards/lock panel), Strategies rewards. Detail content moves as-is into the sheet (no data changes).
- S5 Cockpit per section: KPI strip + existing chart on top, then the table. No new data or endpoints.
- S6 Accessibility: focus trap, labelled dialog, reduced motion respected, no colour-only status.
- S7 Do not change accounting, figures, reason codes, API shapes or i18n meaning; en/es parity; no browser E2E tests.

## Tasks
- [x] T1 (S1,S2,S6) sheet primitive, pure logic, history helper, shared hook, common i18n. inline. 7799ccd
- [x] T2 (S3,S4) DataTable contract + Positions + Pools (composition moved into the pool detail). inline. 78452e4
- [x] T3 (S4) Deposits: the list is the Positions view filtered to deposits (redirect), so it is covered by T2; `/deposits/<id>` stays a full page. No code.
- [x] T4 Rewards. T5 Activity. T6 Governance (rewards + epochs). T7 Strategies rewards (whole row opens the Rewards sheet).
- [x] T8 (S5) cockpit audit: Governance chart panel moved above the table; other sections already KPI + chart + table or KPI only (Positions has no chart data).
- [x] T9 design-system showcase entry; PR.

## Log
L1 (user, verbatim intent): "Tables, charts and detail panels make navigation hard: clicking a row expands detail inline and you have to scroll to see it. They want a UX round: standardize across all screens a table interaction where the row detail opens in a floating modal/side sheet or a separate page; an optimized cockpit per section with charts."
L2 Findings: only Pools expanded rows inline. Positions, Activity, Rewards and Governance used a side column/rail that is always visible and sticky; Deposits and Strategies are detail pages. The sheet replaces all of them.
L3 Decision: keep each screen's existing selection URL parameter (`selected`, `selectedActivityId`...) instead of renaming to `?detail=`: they are already URL-backed, validated by tested parsers and used by cross-links; renaming would break links and tests for no gain. Pools had no URL selection, so it uses `?detail=<poolId>` (the legacy `/pools/<id>` route keeps working).
L4 Decision: Back closes the sheet by pushing history on open, replacing when switching rows and going back on close (`resolveDetailHistoryAction`).
L5 Decision: the rebalance panel (manual signing) is left untouched. It renders inline as a fixed aside inside RebalanceButton, so the sheet tolerates a nested dialog: no Esc/arrow/backdrop close while one is open, focus trapped in the nested dialog, and no lasting transform on the panel so its fixed positioning stays viewport-relative.
L6 Decision: Positions no longer redirects to the full-page detail on narrow screens; the sheet is full-screen there (the spec 019 FR-024 intent). `/positions/<key>` stays for "open full screen".
L7 Governance lock register: selecting a lock scopes the page (filters rewards, epochs), so it stays an inline selection and does not open a sheet. Reported as partial against S4.
L8 Verification: unit tests for the sheet logic, history helper and Governance sheet selection; the sheet itself was exercised in the browser on the public /design-system showcase (open, focus in, Left/Right, Esc, scroll unlock, focus returns to the row). Auth-gated screens were not opened.
