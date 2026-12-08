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
- S15 Overview positions, distribution and totals include Aero basic pool positions with their live value. User, verbatim: "hacé ahora lo de agregar los basic pools al overview, pero andá poco a poco y verificando con tests la integridad de lo que ya arreglamos, no tenes que modificar nada de lo que ya funciona, no deberia modificar el grafico de evolucion, sino las posiciones y la distribucion que deberian a empezar a incluir los basic con un valor live, y entiendo que los totales sumarian al basic tambien". Brought forward from F7-T1.
- S16 A basic position's range is shown as 0 to infinity. User, verbatim: "el rango es 0 a infinito (con el simbolo como muestra Aero)".
- S17 The evolution chart does not change, except its last analyzed day (S19).
- S18 The capital distribution shows the deployed categories, not only idle assets (user, verbatim: "la distribucion de capital está mostrando solo los activos idle").
- S19 The last chart day takes the live value of the basic pools, matching the cards (user, verbatim: "Sí, usá el vivo").
- S20 The whole current chart point shows live values for every pool and strategy (user, verbatim: "tiene que ser para todas las pools estrategias etc, todo el ultimo dia iene que mostrar el valor en vivo").
- S21 Live data reads the blockchain, historical data reads the analysis. The current-state layer detects basic pools, volatile and stable (user, verbatim: "lo que es en vivo tiene que mirar la blockchain no el analisis", "fijate las tenencias de mi wallet y con eso identificas que tokens son de un pool basic").
- S22 Each asset in the capital distribution shows the value its position was priced with, also when the wallet holds none of it idle (user, verbatim: "vi lo de no disponible, es un bug, aparte si suma el total bien como no tiene disponible esos valores? proponé un fix y aplicalo").
- S23 Strategies lists every status by default (user, verbatim: "¿Podés hacer que por defecto el filtro traiga todas las posiciones, no solo las activas? Así las podría ver.").
- S24 With any strategy the screen keeps its filters; the empty message shows only with none (user, verbatim: "quiero que si hay estrategias se muestre la pantalla con lo9s filtros y si no hay ninguna entonces si ese error").
- S25 A closed strategy shows no current value.
- S26 Several transfers of one strategy wrapper in an event count once per direction.
- S27 Strategy shares sent by plain transfer take their contents out of the deployed history; unreadable contents stay unknown (user: fix it "if it's simple enough to fix and wont break everything else").
- S28 A token priced by either price history is never negative-cached.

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
- [x] T12 S15 live basic position reader (inline), b7c5579
- [x] T13 S15 S17 Overview positions, distribution and totals; chart unchanged (inline), c8a6354
- [x] T14 S16 full-range label (inline), c8a6354
- [x] T15 S18 a previously priced token is never negative-cached (inline), b167790
- [x] T16 S19 live basic amounts on the last chart day (inline), RED then GREEN, ded4742
- [x] T17 S20 live current chart point on every range (inline), RED then GREEN, e91663c
- [x] T18 S21 on-chain basic pool discovery from holdings and registry gauges (inline), 746c574
- [x] T19 S22 per-asset values in the composition (inline), RED then GREEN, 0496437
- [x] T20 S23 default status filter "all" in URL state and API (inline), RED then GREEN, aff332f
- [x] T21 S24 S25 empty state by total count, closed strategies without current value (inline), RED then GREEN, 7094e54
- [x] T22 S26-S28 final Copilot findings (inline), RED then GREEN, 552299c

## Log
- L1 2026-12-07 Request in S7. Diagnosis from read-only queries of the local development database.
- L2 Strategy root cause: shares received by third-party transfer are classified as cash-in only, so accounting goes negative; the state refresh skips negative balances and a stale 2026-06-05 value keeps the exposure "active".
- L3 Observed, not part of this change: strategy state snapshots are keyed by wrapper, not by wallet.
- L4 (2026-12-07): all tasks pushed to PR #4. Review assessment from 4e3911c: medium, under budget, no review due. Read models are recomputed and replaced on a new analysis (strategies, rewards, APR); not yet verified against the real wallet.
- L5 (2026-12-07): user asked to verify chart jumps; replayed the series on read-only dev data. Probe: previewMint at blocks 48391698 and 48391706 returns both share positions.
- L6 (2026-12-07): T8/T9 done. Checks: 1008 unit tests pass, tsc clean, i18n parity passed, lint 3 errors/18 warnings (same as base). Not verified against a real analysis run. Next: push, update PR #4, user purges and re-analyzes.
- L7 (2026-12-07): after purge and re-analysis the user reported chart and pools fixed; read-only checks found S13 and S14. D9 does not cover the hours with no new-AERO price, so the user decided S13. Checks: 1012 unit tests, tsc, i18n pass; lint at base.
- L8 (2026-12-07): request in S15-S17. Probe of pool 0xf634... and gauge 0xd424...: reserves times LP share gives 36,597 AERO and 11,354 USDC, matching the Aero app. Candidate pools come from the wallet analysed basic deposits and the catalog gauge.
- L9 (2026-12-07): S18 report with a screenshot. Read-only trace: Alchemy priced WETH, USDC, cbBTC and AERO at 22:05:05 and answered no price at 22:05:27; the 24 h not-found flag left live rows without value. Flags of tokens with stored prices are now ignored, so no database change is needed.
- L10 (2026-12-07): user, verbatim: "además yo dije no tocar el grafico porque asumí que se construye del historico y no del vivo (de hecho sin haber hecho analisis el grafico historico ni aparece, es importante que distingas que elementos se componen con datos vivos y cuales con historicos." Traced: cards, distribution and positions are live; the chart is shown only with analysis, but its last day takes live balances plus held basic quantities (S14); card sparklines share the chart series. Open decision: use live basic amounts on that last day.
- L11 (2026-12-07): checks 1022 unit tests, tsc, i18n pass; lint at base. Not verified in the UI against the real wallet.
- L12 (2026-12-07): S19 decided by the user. A pool not fully read keeps entry quantities; the hourly 24h range and earlier days are unchanged. Checks: 1024 unit tests, tsc, i18n pass; lint at base.
- L13 (2026-12-07): S20 supersedes the L12 limit on the 24h range. The point equals the cards (idle plus deployed; locks stay outside the series). Assumption: with an incomplete live read the historical point stays, to avoid a false drop. Checks: 1027 unit tests, tsc, i18n pass; lint at base.
- L14 (2026-12-07): user saw no basic positions on an unanalyzed wallet; discovery was reading analysis rows (supersedes L8). Verified on Base with contract addresses only: FactoryRegistry resolves pool and gauge, the pool answers V2_VOLATILE, its gauge is among 27 of its factory, and the reader returns the pool for a holder. Staked case covered by unit test; not yet verified in the UI with the real wallet. Checks: 1032 unit tests, tsc, i18n pass; lint at base.
- L15 (2026-12-07): the slice total used server row values; per-asset values were estimated in the client from idle token prices only (the user pointed at the same cause). Rows now carry per-asset USD. Checks: 1034 unit tests, tsc, i18n pass; lint at base. Not verified in the UI.
- L16 (2026-12-07): the Strategies screen looked empty because all five analysed strategies are closed (since the S2 fix), the default filter was active, and an empty filtered list replaces the whole screen, filters included. That empty-state behaviour is unchanged. Closed rows still store a non-zero current value (not investigated). An earlier explanation given to the user (legacy tables never rebuilt) was wrong: the screen reads engine_v2_read_model_rows. Checks: 1036 unit tests, tsc, i18n pass; lint at base.
- L17 (2026-12-07): user, verbatim: "Arraglá las dos como propusiste." The closed value was the close value (total withdrawn) shown as current; closeValueUsd and total return are unchanged, applied at read time so no re-analysis is needed. Deferred by the user: typing the strategies URL redirects to root and then Overview (router), and other UI issues. Checks: 1039 unit tests, tsc, i18n pass; lint at base. Not verified in the UI.
- L18 (2026-12-07): final Copilot review with the user's comments. All three confirmed in code; the dev wallet has no repeated or outgoing share transfer, so its numbers do not change. 14 tokens had only an Engine V2 price. price_points is still written and read by Overview, pools and deposits, so the two tables were never unified. Observed, not changed: shares received by transfer carry no cost, so the whole exit counts as return in Strategies. Checks: 1043 unit tests, tsc, i18n pass; lint at base.
- L19 (2026-12-07, user): "bueno lo de las tablas duplicadas es lo unico que me parece real y riesgoso, a esta altura no podemos tener algunos procesos leyendo de un lado otros de otro y anda a saber donde y cuando se escriben. es deuda tecnica ponelo como critico de arreglar en la fase de bug fixing.-" Recorded as F7-T4 (critical) in `docs/aero-migration/fases/fase-7-bugs-conocidos.md`. Documentation only; no code change.
- L20 (2026-12-07): user approved moving the critical price table task to the start of Phase 3 ("Sí, movela"). F7-T4 is now F3-T0.
