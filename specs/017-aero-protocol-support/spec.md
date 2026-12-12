# Feature Spec 017: Aero Protocol Support

**Status**: Draft (F0). **Branch**: `claude/the-cab-aero-migration-c9b9fd` (integration branch).
**Source of truth for rationale and evidence**: `docs/aero-migration/` (README, 01 report, 02 decisions, 03 master plan, contracts and tx evidence, 06 decisions).

## Goal
The Cab understands and displays the Aero protocol (merger of Aerodrome and Velodrome) on every chain Aero supports, treating the wallet as one across them (phase 6, amendment 2026-12-11; chain list and evidence in `docs/aero-migration/fases/fase-6-multichain.md`), keeps Aerodrome history, and shows correct values on every screen. Trigger and the Postgres (Neon) pipeline stay; Moralis is replaced by the neutral `HistorySource` abstraction backed by Envio HyperSync (decision F0-T6); accounting is fixed in place.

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
- **FR-011** Wallet history is complete for asset movements: besides transactions the wallet sends or receives directly, it includes every transaction that moves native ETH (internal transfers) or ERC-20/ERC-721 tokens (`Transfer` logs) into or out of the wallet. In a transaction the wallet neither sent nor received, only the wallet's own movements are attributed and no protocol activity is inferred. A movement only has an economic effect when it moves a non-zero amount of a known asset, recognized from chain-scoped sources only (the chain's core-token bootstrap in the chain configuration, the asset-trust known-protocol match, the Aero protocol registry, ABI-registry token, pool, position and lock contracts; spec 004 FR-020..FR-023), because an unknown contract can emit any `Transfer` (address poisoning) and a zero-amount transfer moves nothing. Outcomes: only zero-amount movements → `zero_value_external_noop` (excluded); only unknown assets → `excluded_unrecognized_asset_transfer` (excluded and visible; trust is not evaluated and the asset is never claimed as spam without a provider signal, spec 004 FR-016/FR-019/FR-070); only known fungible assets in → cash-in; only known fungible assets out → cash-out (product spec: a transfer out of the wallet is a cash out); only known protocol NFTs in (positions, locks) → `nft_received_by_transfer` (partial; the NFT origin needs identity backfill, not capital in); anything else (in and out together, known and unknown mixed, NFTs out) → `unresolved`.
- **FR-012** Accounting tracks per-asset underlying quantities through deposits, withdrawals, swaps, and rebalances (withdrawal + swap + re-deposit), so screens can show whether each asset's quantity rose, fell, or held over time, separately from its USD value (product spec §1.2, "Underlying asset quantity accounting"). The daily series is stored as the `asset_quantities` read model surface (spec 022, "Quantity history"), with the limits named there.

- **FR-013** (phase 6) The supported chains and their contracts, providers and Hyperlane identities live in one chain configuration layer (`apps/web/src/chains/chains.ts`); each entry is backed by official sources and on-chain reads, never written from memory. Every wallet, pool, deposit, reward and API identity carries `chainId`.
- **FR-014** (phase 6) Current positions and locks are listed for every supported chain, each labeled with its chain. A chain whose live read fails is shown as unavailable while the other chains stay visible; wallet totals are the sum of the chains that answered and are marked partial when any chain did not.
- **FR-015** (phase 6) A bridge moves balance inside the wallet between chains. Its two ends are linked only by the Hyperlane message (`messageId`), never by amount or time; an arrival whose origin message is not one of the wallet's own dispatches stays unresolved.

## Out of scope
Multi-address accounts and fund backtracing; Mellow automatic strategies (not yet in Aero); a Cab-owned automation; replacing Trigger or Postgres (Moralis replacement is in scope via `HistorySource`).

## Success criteria
- Three-way reconciliation (DB read models, live reads, on-chain truth set) matches within the tolerances defined in F5 for the reference wallets.
- No screen shows a confident total when coverage is partial.

## Money in DataView responses (phase 4, F4-T1)

Every token amount that comes from stored history carries `money`: `amountRaw`, `decimals`, `amount` (already scaled), `usd`, `usdStatus` (`priced` or `unavailable`), `coverage` (`full`, `partial`, `unavailable`) and `reasonCodes`. Raw units are never an amount: without decimals or a stored scaled value, `amount` is null. Screens format it through `formatMoney`. Live reads (pending claimables, current composition) keep their own live types, and USD-only aggregates keep their fields.
