<!-- SPECKIT START -->
For additional context about technologies to be used, project structure,
shell commands, and other important information, read
`specs/017-aero-protocol-support/plan.md`.
<!-- SPECKIT END -->

# The Cab Codex Agent Rules

## Source Of Truth

When implementing, debugging, reviewing, or planning behavior in this repository, follow this order of authority:

1. Current user instructions, plus active system and developer instructions.
2. The active Spec Kit plan referenced above.
3. The product spec in `docs/spec/the-cab-product-technical-spec.md`.
4. The relevant feature specs under `specs/`.
5. Protocol and provider research under `docs/spec/` and `docs/research/`.
6. Existing code, only when it does not contradict the written specs.

If code and spec disagree, treat the code as possible drift. Do not preserve drift as precedent unless the user explicitly approves changing the spec-backed behavior.

## Phase Delivery

To start, continue or close a phase of `docs/aero-migration/`, follow `.claude/skills/aero-phase-delivery/SKILL.md`.

## No Invented Heuristics

Never invent heuristics that contradict user-given requirements, product specs, feature specs, protocol research, or official protocol semantics.

This project has already paid for this lesson: reward attribution must not be guessed by pool and time window when ownership is specified by an explicit identity such as `tokenId`, deposit identity, or `strategy_exposure_id`.

Required behavior:

- If a provider payload, decoded transaction, or database row does not contain enough data to resolve ownership or classification with spec-backed confidence, leave it `unresolved`, partial, unavailable, or explicitly limited.
- Prefer visible uncertainty over fabricated values, classifications, lifecycle events, or ownership links.
- Re-read the relevant product, feature, and protocol docs before proposing a fallback.
- If the specs are silent, check official protocol or contract semantics before implementation.
- If ambiguity remains, ask the user before introducing a heuristic.

Forbidden behavior:

- Guessing deposit or strategy ownership from pool address plus time window when a spec requires explicit owner identity.
- Inferring direct pool ownership first and assigning deposit or strategy ownership afterward without explicit support.
- Fabricating non-zero rewards, balances, confidence, classifications, or lifecycle links to make a screen look complete.
- Silently adding fallback behavior that is not documented in the spec.

## Current-State Live Reads (amendment 2026-12-06)

Request-time DataView APIs remain DB-only for **history and accounting**. The only permitted exception is *current state* of positions and locks (current value, range, pending AERO), which may be read live over RPC through the shared current-state reader defined in `specs/017-aero-protocol-support/`.

- Live reads use Alchemy RPC (multicall), are cached per chain, address and block (about 45 s) and never write accounting.
- If the RPC fails, fall back to the last persisted value and show its age; never fabricate a value.
- Explorers and **historical** prices stay out of request paths: workers store price history and requests only read it. **Current** prices may be fetched during a request (amendment 2026-12-07), with a short cache, and are stored through `server/prices/price-store.ts`.
- Moralis is being removed entirely (history now comes from the `HistorySource` abstraction, backed by HyperSync); no new code may depend on it.
- **Wallet token balances** (amendment 2026-12-11, user decision "Ampliar lecturas en vivo"): the wallet's current balance of the tokens the analysis left idle may also be read live, through the same shared current-state reader, at the snapshot block and with the same per-chain, address and block cache. It never writes accounting. Each pool's idle balance is spent first in, first out down to that balance for display only, never persisted. If the RPC fails, the last good balances are used with their age; with none, the idle balance stays as analyzed, dated with the last analyzed day.

## Ambiguous Data Handling

When data is ambiguous or incomplete, state:

1. What data is missing.
2. What the relevant spec says.
3. Whether the current implementation must leave the case unresolved or partial.
4. What proposed heuristic would be needed, if the user wants one.

Do not implement the heuristic until the user approves it.

## Strategies, Deposits, And Pools

For the Strategies lifecycle feature, preserve these invariants:

- Strategy rewards resolve through `strategy_exposure_id`.
- Manual deposit rewards resolve through deposit identity and must not include strategy-owned rewards.
- Pool totals may aggregate resolved manual deposit rewards plus resolved strategy rewards, without double counting.
- Request-time Strategies APIs must read from normalized tables or read models only; do not add provider or RPC calls to request paths.
- Wallet, pool, deposit, strategy, reward, API, query-key, and regression identities must carry `chainId`.
- Non-full accounting coverage must be surfaced with a coverage state and reason, not hidden behind confident-looking totals.

## Review And Refactor Discipline

When reviewing or extending code, actively look for spec drift and undocumented heuristics. Call them out rather than treating them as valid local patterns.

Keep changes close to the requested behavior. Prefer existing architecture, design-system components, query patterns, i18n conventions, and analysis-engine boundaries over new abstractions unless the new abstraction removes real complexity.

## Testing And Signoff

Backend, engine, API, mapper, navigation, and URL-state changes need focused unit coverage. Strategy lifecycle work also needs regression checks before signoff:

- Database read-model rows after fresh analysis.
- Representative blockchain transaction comparisons.
- Pool reward totals equal deposit-owned rewards plus strategy-owned rewards.
- Deposit surfaces show deposit-owned rewards only.
- Strategy surfaces show strategy-owned rewards only.

Do not add Playwright, browser E2E, or automated browser/a11y tests. Automated coverage should use unit, route, service, mapper, materializer, integration, and deterministic regression tests. Auth-gated UI behavior is validated through manual product/developer signoff evidence recorded in the feature quickstart or tasks.

Do not describe a feature as complete until the relevant unit tests and requested regression checks have either passed or been explicitly reported as not run.
