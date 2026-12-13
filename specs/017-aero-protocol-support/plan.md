# Plan 017: Aero Protocol Support

Phases, dependencies and per-task detail live in `docs/aero-migration/03-plan-maestro.md` and `docs/aero-migration/fases/`. Order: F0 → (F1 ∥ F2) → F3 → F4 → F5, then F6 (multichain) and later phases.

**Delivery**: feature-branch chain. Integration branch `claude/the-cab-aero-migration-c9b9fd`; one PR per phase into it; a single final merge to `main` (main auto-deploys).
**Stack**: Next.js 16, TypeScript, Drizzle/Neon, Trigger.dev v4, viem, Alchemy RPC, Envio HyperSync (via the `HistorySource` abstraction; Moralis removed), Upstash Redis. Tests: `node --test` with tsx; no Playwright/E2E.
**Provider boundaries**: history stays DB-only; only current state may be read live (see `AGENTS.md` amendment).
**Chains** (phase 6): every chain Aero supports, configured in `apps/web/src/chains/chains.ts`. Base is the root chain (AERO, VotingEscrow, root Voter); the other chains are leaf chains (LeafVoter, xAERO). History, RPC and prices are per chain: HyperSync `<network>.hypersync.xyz`, Alchemy `<network>.g.alchemy.com`.
