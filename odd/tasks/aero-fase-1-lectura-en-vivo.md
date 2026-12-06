# Aero migration — Phase 1: live on-chain current state
Objective: current value, range, pending AERO, pending fees, locks and strategies are read live from chain (Alchemy RPC, ~45 s cache); Moralis is removed from Overview. Plan: `docs/aero-migration/fases/fase-1-lectura-onchain-estado-actual.md`, `02-decision-estado-actual-en-vivo.md`.
Branch: `aero/fase-1-lectura-en-vivo` (stacked on `claude/the-cab-aero-migration-c9b9fd`; PR → `aero-migration`, never `main`). Delivery: feature-branch-chain. Test runner: `node --experimental-test-module-mocks --import tsx --test <file>`; `npx tsc --noEmit`.

## Specs
- S1 "Cantidades coinciden exactamente con la verdad on-chain; USD con el error de precio explicado." Amounts in `bigint` Q64.96 math, never `Math.pow(1.0001, tick/2)` / `Number(liquidity)`.
- S2 "Posiciones stakeadas aparecen sin depender del historial." Enumerate wallet NFTs via `balanceOf`+`tokenOfOwnerByIndex` and staked via `gauge.stakedValues(wallet)`; no hard cap of 50 without a coverage warning.
- S3 "AERO pendiente visible y distinto de cero donde corresponde." `gauge.earned(wallet, tokenId)` for staked positions.
- S4 "Ningún valor "actual" proviene de un evento histórico." Live reads only for current state; history/accounting stay DB-only (AGENTS.md amendment 2026-12-06).
- S5 USD = amount × Alchemy price **by token address**; missing price → `unavailable` with `reasonCodes`, never 0 or an unwritten derivation.
- S6 Locks: `locked(tokenId)`, `balanceOfNFT`, normal/locked/managed state; keep BUG-EV2-002/004 rule: `depositManaged` does not create a lock. Strategies valued by current shares, not deposited cost.
- S7 `getLiveSnapshot(wallet, chainId)` returns `{blockNumber, blockTimestamp, positions, locks, strategies, coverage, reasonCodes}`; cache 15–60 s per key with in-flight dedupe; RPC failure → last persisted value with its age, never fabricated. Route JSON contracts do not change.
- S8 "Al establecerse la sesión, consultar `/api/analysis/status`; si el último análisis completo supera 24 h … llamar `POST /api/analysis/start` con `mode: "incremental"`." Idempotent, non-blocking, "updating" state with data age.
- S9 Moralis fully removed (decision 2026-12-06): Overview tokens/history/DeFi positions, asset-trust `moralis*` flags and reason codes (+ i18n), env `MORALIS_API_KEY`/`TRIGGER_QUEUE_MORALIS_CONCURRENCY`, queue, `moralisChain`, `source_provider` default. No spam signal is invented: unavailable = "not assessed".
- S10 AGENTS.md rules: no invented heuristics; every identity carries `chainId`; no Playwright/E2E.

## Tasks
- [x] T1 (F1-T1) Multicall3 helper + bigint Q64.96 liquidity math + vector tests — S1 — inline — commit: see `git log` "feat(live): multicall3 and exact CL math"; RED→GREEN observed with official Uniswap TickMath vectors; `alchemyRpc` gained `cacheTtlMs: 0` to bypass its 5 min cache for live reads
- [x] T2 (F1-T2) Exact position enumeration (wallet + staked) — S2 — inline — `live/positions.ts`; verified live: staker `0x216e…1aaf` shows legacy CL #77998442 in gauge `0x4913…b0AD` found only via `stakedValues`
- [x] T3 (F1-T3) Single CL position read — S1,S3 — inline — amounts/range/earned (81.7 AERO pending on #77998442); unstaked pending fees via contract simulation, see L3
- [x] T4 (F1-T4) Valuation by token address — S5 — inline — `live/valuation.ts`, tests: both/one/no price, unknown decimals
- [~] T5 (F1-T5) Locks (done) and strategies live read — S6 — inline — `live/locks.ts`; strategies reuse `readMellowStrategyPositions` once wallet tokens come from Alchemy (T8); Mellow is not live in Aero
- [~] T6 (F1-T6) `getLiveSnapshot` + Redis cache + dedupe + fallback + Overview/Pools/Deposits/Strategies headers — S4,S7 — inline
- [x] T7 (F1-T6b) Incremental analysis trigger on login — S8 — inline — `analysis/loginRefresh.ts` (pure rule, tested: 25 h yes, 2 h no, active run no, never-analyzed no) + `LoginRefreshTrigger` mounted in `AppProviders`; threshold 24 h constant (not env yet)
- [ ] T8 Remove Moralis from Overview, asset-trust, env/queue/schema, scripts — S9 — inline

Route: all inline (no Writer trigger: units are sequential and share the reader types). Gauge ABIs for Aero are unverified until F2-T0; reads use the Slipstream ABI with `allowFailure` and report `unavailable` on revert.

## Log
- L1 (2026-12-06, user): "Siguiendo el plan y toda la documentación que creaste con todo el análisis que hiciste, seguía el plan, desglosá en tareas y usá ODD de Gentle AI para que te quede todo bien armadito y anda haciendo las fases secuencialmente. Fase 1 va antes que fase 2."
- L2 (2026-12-06, user): "Habíamos dicho que ibas a crear una rama intermedia de implementación, no que ibas a hacer pull request a main … crear la rama, pushear la rama de implementación de la migración y después crear el pull request de fase 0 a la rama de implementación." → integration branch `aero-migration`; one PR per phase into it.
- L3 (2026-12-06, evidence): Voter `0x1661…80A5` is shared by both families (2013 pools; 837 respond as CL gauges). Legacy `stakedValues`/`earned` verified on a real staked position. No wallet at hand holds a staked Aero (new NPM) position, so Aero gauge reads are structurally in place but **unverified** (F2-T0). The Uniswap V3 `feeGrowthInside` formula disagreed with the chain for 7 of 10 sampled in-range Slipstream positions (NPM `positions()` checkpoints are not usable that way), so it was removed; pending fees of unstaked positions come from simulating `multicall([decreaseLiquidity(1), collect])` from the owner (exact up to a few wei).
- L4 (2026-12-06, evidence): live check on the Aero wallet: new VotingEscrow holds #10137; `balanceOfNFT` works (0 power) but `locked(uint256)` and `escrowType(uint256)` revert, i.e. the new escrow ABI differs from the legacy one. Reported as `locked_unavailable:aero` / `escrow_type_unavailable:aero` (partial coverage), never guessed. Needs F2-T0 (decompile/verify the new VotingEscrow).
