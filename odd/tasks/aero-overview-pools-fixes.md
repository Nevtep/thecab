# Overview and Pools figure fixes (PR #4)

Branch `aero/fase-2-protocolo-aero`. Delivery: same PR (user decision). Runner: `node --experimental-test-module-mocks --import tsx --test`.

## Specs
- S1 Overview history: "el historico no deberia calcular de atras hacia adelante en realidad?" Rebuild deployed value forward, per position: a closed position contributes nothing after it closes; fee and reward claims do not change principal. Evidence: 2026-11-08 shows ~519k; positions open that day are ~263k.
- S2 Pools: "los de Aerodrome aun salen como activos". Mellow exposures whose shares are all redeemed must be closed. Evidence: four exposures, 94,461.76 USD. Shares received by transfer count as shares; negative or zero shares are never active.
- S3 A reward is valued from its own token and amount, never from the other inflows of the transaction (e.g. 12.39 AERO valued 3,521.96 USD).
- S4 Pool annualized return uses time-weighted average capital (plan F3: "capital medio ponderado por tiempo"), not entered minus withdrawn. Evidence: 3415% on a closed pool, 443.73% average card. Numerator unchanged (rewards).
- S5 Overview "Rewards acumuladas" in a range counts the rewards of that range. Evidence: 30d shows 51,084 USD; claims in the window are ~21.5k.
- S6 Out of scope: basic pools in the live Overview and the locks section (phase 7).
- S7 User, verbatim: "si arreglá todos estos allazgos de overview y de pools en este pr, la plataforma tenia bugs y mostraba mal los numeros, la idea es a medida que cerramos las fases, corregumos bugs que muestren mal los datos"
- S8 Daily prices exist for every held token from the first wallet event to today; the analysis worker backfills the missing days into `price_points`. Evidence: no BTC/ETH daily price from 2026-06-22 to 2026-11-07, so those days showed the 11-07 price.
- S9 Idle history is rebuilt forward from the wallet's real token movements (`canonical_asset_movements`), not today's balance repeated. Evidence: 2026-11-04 ~55,000 USDC withdrawn and redeployed next day showed as a dip.
- S10 A migrated position holds the quantities carried into it. Evidence: tokenId 62671 (tx 0x4f9f08ec...) invisible 2026-10-22 to 10-24.
- S11 Strategy shares received by transfer count with what they held at the receipt block (`previewMint` at that block, worker only); unreadable stays unknown. Evidence: shares received 2026-07-09 counted as zero.
- S12 User, verbatim: "Sí, arreglalos" (reply to "¿Arreglo estos cuatro en la PR #4?").
- S13 An unpriced new AERO (`0x3f5b...`) uses the legacy AERO price only after the wallet's `liquid_migrated` event (user, verbatim: "Sí, usá el viejo"). A capital total that skips an unpriced leg is flagged partial (`capital_value_incomplete`). An open deposit stands at the capital still in it, not only its first add. Evidence: AERO/USDC showed 16,078.84 USD, the USDC leg of the first add.
- S14 The last chart day keeps the basic pool positions the live balances do not cover (user, verbatim: "Sí, arreglalos").

## Tasks
- [x] T1 S2 strategy shares and status (inline): RED 2026-12-07 shares received "0" expected "30"; GREEN
- [x] T2 S3 reward valuation (inline): RED 3500.4 expected 0.4; GREEN
- [x] T3 S1 deployed history (inline): RED then GREEN; earlier days use entry quantities of open positions
- [x] T4 S4 pool annualized return (inline): RED 500 expected 1; GREEN; null when a position lacks capital or date
- [x] T5 S5 range rewards (inline): RED 51084 expected 1985.32; GREEN; suite 999 pass, tsc and i18n clean, lint at base; commit 28ea157
- [x] T6 S8 price backfill (inline): 2 tests GREEN (written with the code, no RED)
- [x] T7 S9 idle history (inline): RED then GREEN; RED 0 expected 40 for tokens without a chart series; suite 1003 pass
- [x] T8 S10 migrated quantities (inline); RED then GREEN; commit 485d506; needs reclassification (purge + full analysis)
- [x] T9 S11 transferred shares (inline); RED then GREEN for history and materializer, resolver tests written with its code; commit 485d506
- [x] T10 S13 basic pool valuation (inline): RED 3 tests then GREEN
- [x] T11 S14 last chart day (inline): test written with the code, no RED

## Log
- L1 2026-12-07 Request in S7. Diagnosis from read-only queries of the local development database.
- L2 Strategy root cause: shares received by third-party transfer are classified as cash-in only, so accounting goes negative; the state refresh skips negative balances and a stale 2026-06-05 value keeps the exposure "active".
- L3 Observed, not part of this change: strategy state snapshots are keyed by wrapper, not by wallet.
- L4 (2026-12-07): all tasks pushed to PR #4. Review assessment from 4e3911c: medium, under budget, no review due. Read models are recomputed and replaced on a new analysis (strategies, rewards, APR); not yet verified against the real wallet.
- L5 (2026-12-07): user asked to verify chart jumps; replayed the series on read-only dev data. Probe: previewMint at blocks 48391698 and 48391706 returns both share positions.
- L6 (2026-12-07): T8/T9 done. Checks: 1008 unit tests pass, tsc clean, i18n parity passed, lint 3 errors/18 warnings (same as base). Not verified against a real analysis run. Next: push, update PR #4, user purges and re-analyzes.
- L7 (2026-12-07): after purge and re-analysis the user reported chart and pools fixed; read-only checks found S13 and S14. D9 does not cover the hours with no new-AERO price, so the user decided S13. Checks: 1012 unit tests, tsc, i18n pass; lint at base.
