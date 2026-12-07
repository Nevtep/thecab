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

## Tasks
- [x] T1 S2 strategy shares and status (inline): RED 2026-12-07 shares received "0" expected "30"; GREEN
- [x] T2 S3 reward valuation (inline): RED 3500.4 expected 0.4; GREEN
- [x] T3 S1 deployed history (inline): RED then GREEN; earlier days use entry quantities of open positions
- [x] T4 S4 pool annualized return (inline): RED 500 expected 1; GREEN; null when a position lacks capital or date
- [x] T5 S5 range rewards (inline): RED 51084 expected 1985.32; GREEN; suite 999 pass, tsc and i18n clean, lint at base; commit 28ea157

## Log
- L1 2026-12-07 Request in S7. Diagnosis from read-only queries of the local development database.
- L2 Strategy root cause: shares received by third-party transfer are classified as cash-in only, so accounting goes negative; the state refresh skips negative balances and a stale 2026-06-05 value keeps the exposure "active".
- L3 Observed, not part of this change: strategy state snapshots are keyed by wrapper, not by wallet.
- L4 (2026-12-07): all tasks pushed to PR #4. Review assessment from 4e3911c: medium, under budget, no review due. Read models are recomputed and replaced on a new analysis (strategies, rewards, APR); not yet verified against the real wallet.
