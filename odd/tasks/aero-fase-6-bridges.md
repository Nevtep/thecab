# Aero fase 6 (part 1): bridges as internal transfers

Objective: book Metarouter bridges and their interchain-account deliveries as transfers inside the wallet, never as capital in or out.
Branch: `aero/fase-6-bridges` from `upgrades`. Delivery: PR to `upgrades`, merged after the Copilot review (user decision, 2026-12-10). Runner: `node --experimental-test-module-mocks --import tsx --test` (from `apps/web`).

## Specs

- S1 (F6-T5, verbatim): "Decodificar el comando de bridge del Metarouter (`BRIDGE_TOKEN`): token, cantidad, cadena de destino y destinatario."
- S2 (F6-T5, verbatim): "Registrar la salida en origen y la entrada en destino como un traspaso interno, enlazadas con evidencia de la transacción o del protocolo de mensajería. Nada de emparejar por monto y cercanía en el tiempo."
- S3 (F6-T5, verbatim): "Comprobar el destinatario final: la propia wallet, directa o a través de su cuenta interchain verificada. Si no lo es, no se trata como traspaso interno. Si falta la entrada, queda visible como pendiente o sin resolver."
- S4 (F6-T5, verbatim): "Contabilizar el resto de la transacción (por ejemplo, el swap del mismo lote)."
- S5 (exit criterion, verbatim): "La tx de bridge de partida cuadra: sale en Base y entra en la cadena de destino, sin cambiar el capital aportado."
- S6 (exit criterion, verbatim): "La secuencia completa cuadra: los saldos de cbBTC y USDC en ambas cadenas coinciden con la cadena y ninguna entrada suma capital aportado."

## Tasks

| ID | Specs | Route | Status | Commit |
|---|---|---|---|---|
| T1 | S1, S3, S4 | inline | done (RED 5/7, GREEN 7/7) | see L5 |
| T2 | S2, S3 | inline | done | see L5 |
| T3 | S2, S5, S6 | inline | done for Base (verified L6); Ethereum legs wait for F6-T3 | see L5, L6 |

- T1: classify `BRIDGE_TOKEN` in a Metarouter batch as `bridge_out` when the recipient is the wallet; account the swap of the same batch.
- T2: classify a third-party delivery made by the wallet's verified Hyperlane interchain account as `bridge_in`.
- T3: account `bridge_out` and `bridge_in` as their own flow kinds, with no capital effect.

## Log

- L1 (user, 2026-12-10): "vayas desarrollando fase por fase con la metodología que ya estuvimos probando, pero que hagas una suerte de merge automático y un solo pull request en una rama intermedia".
- L2 (2026-12-10): the evidence for the interchain account is offline and exact. The Base ICA router `0x0ca10c09…58c4` deploys accounts with CREATE2. Its `bytecodeHash()` is `0x4cec99b2…90c1`, and the salt is `keccak256(abi.encodePacked(origin, owner, router, ism, userSalt))` (Hyperlane `AbstractInterchainAccountRouter._getSalt`). With origin 1, owner = the Metarouter, router = the `Process` sender `0xd61f0785…30ea`, ism = 0 and userSalt = the wallet, the derived address is exactly `0x80904b15…aed6`, the account that delivers the cbBTC in tx 5. The origin and the remote router come from the Mailbox `Process` log of the same transaction, so the rule needs no amount or time matching.
- L3 (2026-12-10): the scope here is Base, the chain the engine indexes today. The Ethereum legs (tx 2 and tx 3) are outside the indexed history: `bridge_out` leaves Base and `bridge_in` enters Base, each with its own evidence. Multichain history (F6-T3, F6-T4) is a later part of this phase.
- L4 (2026-12-10): the analysis needs provider keys that this environment cannot read, so the real re-analysis stays not run. The rules are tested with the real logs of tx 1 and tx 5 (`__fixtures__/metarouter-bridge-out.json`, `metarouter-bridge-return-delivery.json`).
- L5 (2026-12-10): RED observed on `aero-bridge.test.ts` (5 of 7 failing) and on the accounting test, then GREEN. Unit suite 1289/1289, `tsc --noEmit` clean, eslint clean on the changed files. The existing test of an unsupported command now uses `REDEEM` (0x14), since `BRIDGE_TOKEN` has a reader. Not run: the real re-analysis (no provider keys here), so S5 and S6 are partial: the Base legs are booked as transfers; the Ethereum legs wait for F6-T3.
- L6 (2026-12-11): real re-analysis on the local DB, in process (no Trigger), from the full collection run of the reference wallet. Tx 1: `swap` full (cbBTC out 54000000, USDC in 38543225297) and `bridge_transfer_out` full (`bridge_out` USDC 38543224430 and native 176165250000000). Tx 5: `bridge_transfer_in` full (`bridge_in` cbBTC 55102060). Wallet flow kinds: `cash_in` 19 → 18, `unresolved` 1 → 0, new `bridge_in` 1 and `bridge_out` 2. S5 met on Base; S6 partial until the Ethereum legs (F6-T3).
