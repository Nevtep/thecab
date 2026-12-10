# Aero fase 7: movements outside Aero and on-chain balance check

Objective: book every token movement of the wallet that no Aero classifier claims, including native ETH, and compare rebuilt balances with on-chain balances.
Branch: `aero/fase-7-movimientos-fuera-de-aero` from `origin/main`. Delivery: ask-on-risk, PRs to `main`. Runner: `node --experimental-test-module-mocks --import tsx --test` (from `apps/web`).

## Specs

- S1 (F7-T3, verbatim): "Regla de producto: si una transacción no interactúa con Aero pero mueve tokens de la wallet, esos movimientos se asientan. Vale para cualquier contrato o plataforma (Uniswap, 1inch u otro), no solo agregadores."
- S2 (verbatim): "Los saldos siguen los movimientos observados aunque no se sepa qué fue la operación. La etiqueta (swap, ingreso, egreso) solo se asigna con evidencia; si no la hay, queda visible como sin clasificar."
- S3 (verbatim): "Incluir el ETH nativo, también el recibido por transferencias internas."
- S4 (verbatim): "A definir al implementar: el efecto sobre el capital aportado de un movimiento sin clasificar." Decided in L3: balances only, no effect on capital contributed.
- S5 (verbatim): "Complemento: conciliar los saldos reconstruidos con los saldos on-chain y mostrar las diferencias, sin inventar su origen."
- S6 (exit criterion, verbatim): "Un swap hecho fuera de Aero mueve los saldos de ambos tokens."
- S7 (exit criterion, verbatim): "Los saldos reconstruidos coinciden con los on-chain en las wallets de referencia, o la diferencia queda visible."

## Tasks

| ID | Specs | Route | Status | Commit |
|---|---|---|---|---|
| T1 | S1, S2, S4, S6 | inline | done | b732512 |
| T2 | S3 | inline | done | 6d000b8 |
| T3 | S5, S7 | inline | done, not verified on a real wallet | cb3c18e, 73ecb4f |

## Log

- L1 (user, 2026-12-10): "bueno dale, y despues arrancá con los bloqueantes y prioridades"
- L2 (2026-12-10): map of the live pipeline (engine-v2). In `accounting/cash-residual-accounting.ts` the token balance `residualByToken` changes only for `cash_in*`, `cash_out*`, `native_transfer_*` and swap events (`addResidual`, line 258). Every other event, `unclassified_transaction` included, only feeds pool lots and free funds (lines 699-707). Native movements have no `tokenAddress`, so `addResidual` and `addFreeFunds` drop them. Capital contributed is per position and changes only through `accounting/event-effects.ts`; `cash_in`/`cash_out` do not change it. No real non-Aero swap fixture exists. Risks: events without explicit `movements` carry all the tx movements (`engine-v2-classification.task.ts:152`), unresolved Aero calls keep movements out on purpose, excluded spam transfers must stay unbooked, and WETH wrap/unwrap emits `Deposit`/`Withdrawal`, not `Transfer`.
- L3 (user, 2026-12-10, answers S4): "Sí, solo saldos". An unclassified movement changes balances only, never capital contributed.
- L4 (2026-12-10, T1 b732512): `unclassified_transaction` events now move `residualByToken` both ways (reason `unclassified_movement`), outbound debits the balance, inbound stays free funds, no cash flow and no capital effect. NFTs excluded. RED observed (USDC stayed 100, no WETH), GREEN: `accounting/outside-aero-movements.test.ts`. Suite 1284/1284, tsc clean, i18n ok, lint baseline (3 errors, 16 warnings). Native ETH still dropped (T2).
- L5 (2026-12-10, T2 6d000b8): native movements are keyed by `NATIVE_TOKEN_ADDRESS` (`src/chains/chains.ts`, shared with Overview) in every event of the accounting; reverted internal transfers are ignored. WETH9 `Deposit`/`Withdrawal` whose account is the wallet become WETH `wrap`/`unwrap` movements (chain config `wrappedNativeAddress`); wraps made by a router are not wallet movements. Residual rows name native ETH with the chain's `nativeSymbol`, 18 decimals. RED observed for the accounting and wrap tests; the materializer test was written with the fix, RED not observed. Suite 1289/1289, tsc clean, i18n ok, lint baseline. Shared change: Aero events with native movements now consume or create ETH lots too (before they were skipped); existing regression tests pass. Needs a re-analysis to take effect.
- L6 (2026-12-10, T3 cb3c18e, partial): `accounting/wallet-balances.ts` rebuilds each token balance from every observed canonical movement (ERC20 and native, reverted transactions and failed internal transfers excluded) minus the fees the wallet paid, and compares it with on-chain balances; differences are listed, never explained. `pnpm accounting:balances <wallet>` reads `balanceOf` and `eth_getBalance` at the last analysed block (documented in `specs/017-aero-protocol-support/quickstart.md`). RED (module missing) then GREEN: `wallet-balances.test.ts`. Suite 1292/1292, tsc clean, lint baseline. Not run against a real wallet: local Docker is off. Open: where the differences are shown in the app (user decision).
- L7 (user, 2026-12-10): "Sí, en Overview". Differences are computed at the end of each analysis and shown in Overview beside the idle balances, with token, rebuilt amount and on-chain amount.
- L8 (2026-12-10, T3 73ecb4f): each analysis stores the comparison as surface `balance_check` (a summary row plus one row per token that differs or could not be read). A failed on-chain read is stored as unavailable and never fails the run. Both publication paths of the materialization task build it. `GET /api/wallet/overview/balance-check` reads it from the database only; Overview shows `OverviewBalanceCheck` below the capital allocation, with rebuilt, on-chain and difference per token, in English and Spanish. Tests: `balance-check-rows.test.ts`, `balanceCheck.test.ts`, task test; RED observed for the rows module (missing), the reader and the task test were written with the code. Suite 1298/1298, tsc clean, i18n ok, ds:check advisory unchanged, lint baseline. Not verified: a real analysis and the screen (needs Docker, a re-analysis and a wallet sign-in).
