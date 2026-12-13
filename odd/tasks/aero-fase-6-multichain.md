# Aero fase 6 (part 2): multichain

Objective: treat the wallet as one across every chain Aero supports (F6-T1..T4), and close the Ethereum legs of the bridge sequence.
Branch: `aero/fase-6-multichain` from `upgrades`. Delivery: one PR to `upgrades`. Runner: `node --experimental-test-module-mocks --import tsx --test` (from `apps/web`).

## Specs

- S1 (F6-T1, verbatim): "Obtener la lista y los contratos por cadena de fuentes oficiales y verificarlos on-chain. Sin lista escrita de memoria."
- S2 (F6-T1, verbatim): "Verificar qué cubren la fuente de historial (HyperSync), el RPC y la fuente de precios en cada una."
- S3 (F6-T2, verbatim): "Actualizar el alcance \"on Base\" de specs/017-aero-protocol-support/ y revisar las specs que limitan la conciencia de cadena a la persistencia (specs/010-deposits-lifecycle/)."
- S4 (F6-T3, verbatim): "Configuración de cadenas en un solo lugar; catálogo de pools y gauges, historial, clasificación y contabilidad por `chainId`."
- S5 (F6-T4, verbatim): "Listar las posiciones y los locks de la wallet en cada cadena soportada, indicando la cadena."
- S6 (F6-T4, verbatim): "Si una cadena no responde, mostrarla como no disponible, sin ocultar el resto."
- S7 (exit criterion, verbatim): "Lista de cadenas y contratos con evidencia."
- S8 (exit criterion, verbatim): "Posiciones y locks de todas las cadenas soportadas visibles en la wallet de referencia."
- S9 (exit criterion, verbatim): "La secuencia completa cuadra: los saldos de cbBTC y USDC en ambas cadenas coinciden con la cadena y ninguna entrada suma capital aportado." (Ethereum legs: tx 2 and tx 3 of the phase table.)
- S10 (exit criterion, verbatim): "Los totales por cadena suman el total de la wallet."

## Tasks

| ID | Specs | Route | Status | Commit |
|---|---|---|---|---|
| T1 | S1, S2, S7 | inline (research by one read-only web worker, parent spot check) | done | f46a9d1 |
| T2 | S3 | inline | done | f46a9d1 |
| T3 | S4 | inline | done (RED→GREEN: chains, registry, hypersync, rpc, bundledAbis tests) | 8e4b7ba |
| T4 | S5, S6, S8, S10 | inline | done in code (RED→GREEN: multichain service, route, mapper); real-wallet check blocked, see L5 | b1923c2 |
| T5 | S9 | inline | done in code (RED→GREEN: aero-bridge-multichain, cross-chain-messages, classification task, accounting); real re-analysis blocked, see L5 | c81a494 |

## Log

- L1 (user, 2026-12-11): "Objetivo: que The Cab trate la wallet como una sola a través de todas las cadenas que soporta Aero."
- L2 (2026-12-11): route. Research of official sources was delegated to one read-only worker (mapping trigger: many web lookups); the parent spot-checked `Voter.chains()` on Base (returns 8453, 10, 1, 42161, 57073, 4663, 5042, 99901) and `NPM.factory()` on Ethereum (returns the CLFactory `0xf4fd…14c2` listed in app.aero.xyz/docs/security). All writes are inline: no writer trigger (one sequential behavior chain, no parallel units).
- L3 (2026-12-11): T3 evidence. Chain configuration lives in `apps/web/src/chains/chains.ts` only; the registry, HyperSync host, Alchemy RPC URL, Hyperlane addresses, bundled ABIs and explorer links read it by `chainId`. Fixed on the way: every non-Base chain used to hit the Base RPC URL. Suite after T3: 1392 tests, 4 failures that assumed chain 1 was unsupported; those tests now use an unsupported id (999999).
- L4 (2026-12-11): T5 evidence. Ethereum tx 3 (`0x8fed945a…`) books `bridge_remote_call` (native fee 209748799225017) plus `bridge_transfer_out` to the wallet's interchain account (USDC 39392350597 + native 43694650045566, `bridge_delivery_pending` until the delivery is seen). Ethereum tx 2 (`0xb57410e9…`) is `bridge_transfer_in` (USDC 38537443814) linked to Base tx 1 by messageId `0x33d84c05…55b5`; an arrival whose messageId is not a wallet dispatch stays `third_party_transaction_unattributed` with `bridge_origin_unlinked`. Classification of a chain reads the messageIds that the wallet's other chains persisted. `bridge_remote_call` is booked as `bridge_out`, never capital out. Full suite: 1400/1400.
- L5 (2026-12-11): real run blocked. An in-process run of the chain 1 pipeline on the local database failed at collection with `ALCHEMY_RPC_HTTP_FAILED:403` ("ETH_MAINNET is not enabled for this app"). A per-chain `eth_blockNumber` probe through the project's Alchemy client answers only on Base; every other chain answers 403. The project's Alchemy app must enable those networks (a user action on the Alchemy dashboard). Until then the live listing shows those chains as unavailable (S6), and the Ethereum legs cannot be re-analyzed against the real wallet.
- L6 (2026-12-11): Copilot cycle 1 on PR #23 (11 findings), all fixed with RED tests first.
  - Engine (7e9a52b):
    - Optional `EXECUTE_CROSS_CHAIN` commands are paired with their dispatches like any other command.
    - A dispatch with a nonzero destination ISM stays unexplained, because the account derivation assumes the default ISM.
    - Batched arrivals (`messageIds`) count as delivered.
  - Overview (c876b76):
    - Managed escrows are excluded from the multichain locks.
    - A snapshot discovery failure (the `DISCOVERY_FAILURES` prefixes of `server/live/pending.ts`) keeps the items it found, but leaves the chain total unknown and out of the wallet total.
    - Row keys include the position manager and the lock generation.
    - The section renders outside the selected-chain branch, and is refreshed by `handleRefresh` and by `overviewScope`.
    - The "no positions" state shows only under full coverage.
  - Native pricing (9205597):
    - Each chain prices its native coin through its own verified wrapped token (`nativePriceTokenAddress` in `chains.ts`; `symbol()` WETH and `decimals()` 18 read on chain for Ethereum, OP and Arbitrum).
    - Ink (no prices), Robinhood (unverified), Arc (USDC) and Elysium (HYPE) stay unpriced.
- L7 (2026-12-11): Copilot cycle 2 on PR #23 (5 findings), all fixed with RED tests first.
  - c4d4781:
    - `/api/wallet/chains` now uses the existing `assertAuthenticatedWallet` (`server/auth/walletAuth.ts`) and answers 401 when the session is missing or belongs to another wallet. Tested with the real guard in PROD mode and a mocked cookie.
    - The wallet-chains query no longer carries placeholder data across wallets.
  - e1f7a20: the shared live snapshot reader has a per-read deadline (`LIVE_SNAPSHOT_DEADLINE_MS` = 20 s, overridable). Past it, the chain returns its last good copy (stale) or unavailable, the in-flight entry is cleared, and a late answer is discarded.
  - 06071a0: verified WETH9 deployments (`symbol()` WETH, `Deposit`/`Withdrawal` topics in the bytecode) are configured as `wrappedNativeAddress` on OP, Ethereum and Ink. Arbitrum's WETH emits no WETH9 events and stays null, as do Robinhood, Arc and Elysium.
  - 5f9d752: a native warp delivery, which has no log index, stays unresolved (`bridge_delivery_attribution_unavailable`) like the ICA branch, never `cash_in_native_internal`.
