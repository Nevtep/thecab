# Feature Spec 017: Aero Protocol Support

**Status**: Draft (F0). **Branch**: `claude/the-cab-aero-migration-c9b9fd` (integration branch).
**Source of truth for rationale and evidence**: `docs/aero-migration/` (README, 01 report, 02 decisions, 03 master plan, contracts and tx evidence, 06 decisions).

## Goal
The Cab understands and displays the Aero protocol on Base (merger of Aerodrome and Velodrome), keeps Aerodrome history, and shows correct values on every screen. Trigger and the Postgres (Neon) pipeline stay; Moralis is replaced by the neutral `HistorySource` abstraction backed by Envio HyperSync (decision F0-T6); accounting is fixed in place.

## Requirements
- **FR-001** Every protocol contract carries a `protocolVersion` (`aerodrome` | `aero` | `shared`) in a versioned registry; unknown contracts are never guessed (`apps/web/src/server/protocols/registry.ts`).
- **FR-002** Aerodrome history keeps computing and displaying as today; pre-migration entities are labeled "Aerodrome (legacy)".
- **FR-003** Migration events (`VeNFTMigrated`, `LiquidMigrated`, `MigratedSlipstreamToSliptream`) link old and new identities by on-chain evidence (`migrated_from`); they are neutral events, not capital in or out. Leftovers returned are principal withdrawals, not rewards.
- **FR-004** Metarouter `execute` is classified by logs and a verified command table; unknown commands stay `unresolved`.
- **FR-005** `claimEmissions` rewards count only AERO received by the user's wallet; the Splitter share is excluded.
- **FR-006** Current state (value, range, pending AERO, locks) is read live via a shared reader with ~45 s cache and fallback to last persisted value with age (amends spec 016 FR-028 for this scope only).
- **FR-007** On login, if the last complete analysis is older than 24 h and no run is active, start an `incremental` analysis without blocking the UI.
- **FR-008** Accounting bugs B-1…B-16 from the report are fixed in place with RED→GREEN tests; no new heuristics (see `AGENTS.md`).
- **FR-009** Pre-migration AERO is priced with the legacy token, post-migration with the new one; they are one economic asset only from `LiquidMigrated`.
- **FR-010** The Cab is an analysis cockpit for the Aero platform. Collection, classification, and accounting serve Aero activity and the funding, withdrawals, and swaps around it; generic DeFi activity (other protocols, intent settlers, lending) is out of scope and is not modeled.
- **FR-011** Wallet history is complete for asset movements: besides transactions the wallet sends or receives directly, it includes every transaction that moves native ETH (internal transfers) or ERC-20/ERC-721 tokens (`Transfer` logs) into or out of the wallet. In a transaction the wallet neither sent nor received, only the wallet's own movements are attributed and no protocol activity is inferred: a movement only has an economic effect when it moves a non-zero amount of a known asset (native ETH, the chain's core tokens, Aero protocol tokens and NFTs, ABI-registry tokens, pools, positions and locks), because an unknown contract can emit any `Transfer` (address poisoning) and a zero-amount transfer moves nothing. Without such a movement the transaction is unsolicited spam (`excluded_spam`, visible as excluded, never counted); with only inbound known assets it is capital in; a known asset taken out of the wallet, or known and unknown assets mixed, stays `unresolved`.
- **FR-012** Accounting tracks per-asset underlying quantities through deposits, withdrawals, swaps, and rebalances (withdrawal + swap + re-deposit), so screens can show whether each asset's quantity rose, fell, or held over time, separately from its USD value (product spec §1.2, "Underlying asset quantity accounting").

## Out of scope
Multi-address accounts and fund backtracing; direct NPM/gauge interactions (nice to have, F2-T6); Mellow automatic strategies (not yet in Aero); a Cab-owned automation; replacing Trigger or Postgres (Moralis replacement is in scope via `HistorySource`).

## Success criteria
- Three-way reconciliation (DB read models, live reads, on-chain truth set) matches within the tolerances defined in F5 for the reference wallets.
- No screen shows a confident total when coverage is partial.
