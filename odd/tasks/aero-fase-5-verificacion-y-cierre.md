# Aero migration — Phase 5: verification and closing

Objective: show that the values are right on every screen and close the work with evidence. Plan: `docs/aero-migration/fases/fase-5-verificacion-y-cierre.md`.
Branch: `aero/fase-5-verificacion-y-cierre` from fd81d45 (PR → `aero-migration`, never `main`). Method: `.claude/skills/aero-phase-delivery/SKILL.md`. Test runner: `pnpm test:unit` in `apps/web`.

## Specs

- S0 (three-way check, verbatim)

Para cada wallet de referencia y entidad (depósito, estrategia, pool, lock):
1. **On-chain directo** (F0-T5): cantidades y estado en un bloque fijo.
2. **Contabilidad** (F3): valores derivados de eventos.
3. **Transacciones reales**: comparación con Basescan de las tx representativas (hash, bloque, montos de logs).

Pasa si las cantidades coinciden exactamente y el USD coincide dentro del error de precio, explicado por escrito.

- S1 (F5-T1, verbatim)

- Reutilizar `engine-v2/regression/*` (fixtures, `known-bugs-regression`, `read-model-regression`). Añadir un caso por bug B-* confirmado y por ID de UI, los invariantes de F3-T9, y las reglas de `AGENTS.md`: pool = depósitos + estrategias, deposit solo sus rewards, strategy solo sus rewards.
- Incluir los casos de Aero de F2 y el historial de Aerodrome intacto.

- S2 (F5-T2, verbatim)

- Repetir `baseline:capture` y generar `diff-baseline-vs-actual.md`: por pantalla, valor antes/después y el ID que lo explica o "SIN EXPLICAR".
- **Criterio**: cero diferencias "SIN EXPLICAR".

- S3 (F5-T3, verbatim)

- Medir llamadas RPC por carga de pantalla, latencia del snapshot (caché fría y tibia) y cuota proyectada. Umbrales a fijar contigo antes de medir.
- Si no se cumplen: activar la alternativa de F0-T3 (snapshot refrescado por Trigger y leído de DB).

- S4 (F5-T4, verbatim)

- Checklist por pantalla en `specs/017-aero-protocol-support/quickstart.md`: wallet conectada, valores contra Basescan y la UI de Aero, rangos, abierto/cerrado, locks, rebalanceo, cobertura parcial, historial de Aerodrome. Evidencia: capturas + hashes.
- Sin tu firma no se marca completa la fase.

- S5 (F5-T5, verbatim)

- Un verificador distinto de quien escribió el código ejecuta las sondas de F5-T1/T2 sobre el feature completo y devuelve veredicto por requisito. Una ronda de corrección de bloqueantes y un re-chequeo limitado a ellos; lo que siga abierto se reporta como "Necesita tu decisión".

- S6 (F5-T6, verbatim)

- Actualizar `AGENTS.md` (plan activo → spec 017), docs de contratos de Aero y el `quickstart`; cerrar los ítems del informe de bugs con su commit.

- S7 (final criteria, verbatim)

- [ ] Tres vías concilian en las wallets de referencia.
- [ ] Diferencial sin "SIN EXPLICAR".
- [ ] Rendimiento de lectura en vivo dentro de los umbrales, o alternativa activada.
- [ ] Firma manual en todas las pantallas.
- [ ] Verificador sin bloqueantes abiertos.

Findings from the user's starting snapshot (screenshots of 2026-12-08, wallet `0xb4cd…7a10`, in the conversation, not stored in the repo):

- S8 (verified in the database and code) The Pools screen total rewards is 47,058.20 while deposits plus strategies are 47,112.82. The stored pool rows add up to 47,112.82; `hasVisibleEngineV2PoolExposure` hides the closed strategy-only pools USDC / cbBTC 2000 (52.94) and EURC / USDC 50 (1.68), which have rewards. It also shows 10 pools in history against 12 stored.
- S9 (seen) Activity: the action distribution legend still overlaps and is cut. Phase 4 had it as fixed (S7.4, S8.19): not met.
- S10 (seen) Statuses `ACTIVE` and `CLOSED` still untranslated on Pools. Phase 4 S7.5: not met.
- S11 (seen) Internal names on screen: Overview day snapshot (`cash_out_token_transfer`, `swap`, `manual_gauge_reward_claim`, `manual_pool_fee_claim`); Activity movement column (`governance:0x8335...2913`, `transfer:…`, `noop:…`) and basis (`activity`, `governance`); Rewards (`relay_reward`, `reward_claim`, `Gov-0xab...m:18`); Governance (`persistedGovernanceLockRow`, `explicitLockTokenId`, `Observed week`, `Epoch observed:…`, `Managed or relay lock`, `Type`, `Primary`).
- S12 (seen) English labels in the Spanish UI: Overview timeline filters and events (Claim, Cash out, Redeploy, Move to idle, Unstake), `Governance` on the rewards card.
- S13 (seen) Layout: Governance selected panel badge and lock register coverage cut off; Rewards chart left axis cut, table columns cut, owner chip over the linked entity; Strategies coverage and confidence badges drawn as large ovals.
- S14 (seen, cause not diagnosed) Governance lock 20366: veAERO and expiry unavailable; "0 cobros" on the lock beside 25 governance rewards; estimated return unavailable for "a claimed reward has no price".
- S15 (seen, cause not diagnosed) Rewards says "Cobertura: 64.7%" beside 100% resolved value, and says some positions could not be read.
- S16 (seen, not a defect by itself) Overview 172,091.82 / Pools 168,102.96 / Deposits 168,113.27 differ by reading time and by the lock; per-entity equality still has to be checked at one block (S0).

## Tasks

- [x] T1 Deterministic regression — S1 — inline — 3eb1009
- [x] T2 Differential against the baseline — S2 — inline — accepted by the user, one difference deferred to F7-T5
- [x] T3 Live read cost and performance — S3 — limit 5 s, accepted by the user's own test; cold not measured
- [ ] T4 Manual sign-off — S4 — the user signs; starting snapshot S8 to S16
- [ ] T5 Independent verification — S5 — needs the user's permission for a verifier subagent
- [x] T6 Documentation — S6 — inline
- [ ] T7 Snapshot defects — S8 to S15 — inline — partial (6e4259f, 7ee7b1e, 425fb21, b01ddf0, 2fff28f, a17a239, 3c1f732); not checked on screen

## Log

- L1 (user, 2026-12-08) "ya mergie el pr te dejo capturas del estasdo actual de la app como snapshot y quiero que pasemos a fase 5" and then "aca estan las capturas".
- L2 (2026-12-08) PR #6 merged into `aero-migration` (fd81d45). Branch created. Bug IDs B-1 to B-18 scanned against test names: no test names found yet for B-12, B-16 and B-17 behaviour; to be confirmed in T1.
- L3 (user, 2026-12-08) "Sí, arreglalos".
- L4 (2026-12-08) Verdicts. S8 met (test). S9 met in code, not seen on screen. S10 met (test). S11 partial: the linked entity id `Gov-0xab...m:18` is still shown. S12 met for the strings listed. S13 partial: strategies badges, governance rail header and activity legend changed, not seen on screen; the Rewards chart axis (design-system chart) and the owner chip overlap are unchanged. S14: "0 claims" fixed (claims named the migrated lock #110971). veAERO is not read for a Relay stake by design of the live read (`locks.ts` sets it to null); the Relay lock has no expiry date. The estimated return stays unavailable because one bribe (0.0000038 of the token `propaganda`, 2026-10-15) has no price; excluding it needs the user's decision. S15: the figure is the share of reward events with full coverage (77 of 119); label changed. The 42 partial events are 22 bribes without a distributor-pool link, 19 legacy rows without explicit evidence and 1 unpriced bribe.
- L5 (observed, not changed) The Activity donut slices are actions, but its legend lists surfaces and movements with the same colors.

- L6 (user, 2026-12-08) "Sí, sin ese bribe": compute the estimated governance return leaving the unpriced bribe out, saying so on screen. Applied to bribes only; an unpriced fee or Relay reward still makes the return unavailable (assumption).
- L7 (user, 2026-12-08) "el veAERO y vencimiento en vez de mostrar \"no disponible\" cuando está en un relay, podria decir perpetual o delegated": veAERO shows Delegated for a Relay stake; expiry shows Perpetual only when the chain read says the lock is permanent. With locks of both kinds, the summary cards are unchanged.
- L8 (2026-12-08) L6 and L7 done in 3c1f732. Tests 1262/1262, tsc and i18n pass, lint as base (3 errors, 16 warnings). Not seen on screen.
- L9 (user, 2026-12-08) Answer to the 3 second limit: "y probalo en 3 segundos pero está tardando como 30". Limit for T3: 3 s for a screen with a live read and no cache.
- L10 (2026-12-08) Dev server log of the user's running copy: screens with a live read took 21 to 27 s; Activity, without one, 2.5 s. Probe of the live read alone: 18.4 s cold, 5.1 s with a warm process; positions was the longest part (15.1 s) and requests went one by one.
- L11 (2026-12-08) af164c8 sends independent reads together (at most 4 chunks at once per call). Same request count, no non-200 answers. Measured: cold 6.4 s and 8.2 s (two runs), warm 3.5 s and 3.2 s. T3 is NOT met. Remaining cold cost: pool and gauge discovery kept only in process memory, and token prices. Tests 1263/1263, tsc passes, lint as base. Screen times not measured after the change. Risk: item 4 (concurrency); no independent verification yet.
- L12 (2026-12-08) Native review of the branch up to 96c54a6 (resilience, reliability): approved and acknowledged. One non-blocking finding, open: R3-001, the governance rewards table shows an epoch id that is not an observed week without the "Epoch" prefix (`GovernanceRewardsTable.tsx`). The resilience lens noted, without reporting it, that nested concurrency can put more than 4 requests in flight at once.
- L13 (user, 2026-12-09) "lo que me preocupa no es solo el tiempo sino la cantidad de requests a la api o rpc para listar mis tokens, podes abrir app.aero.xyz y analizar como muestran el portfolio ellos?" and then "Sí, implementalo": discover positions through LpSugar, as app.aero.xyz does.
- L14 (2026-12-09) 0355caf: the Sugar contracts only name the pools; custody and amounts are still read from pools and gauges. Aero LpSugar 0x0829...6e72 (Sourcify exact match) and the Aerodrome one, in pages of 8000 pools split on failure. The pool-factory and Voter scans are gone; a failing Sugar lowers coverage with the existing reasons. Same 3 CL and 1 basic positions as before. Measured full read: cold 4.7 s, warm 2.6 s (one run each); eth_call per cold read 95 before, 44 after. T3 still NOT met cold. Tests 1264/1264, tsc passes, lint as base. The failing test was not observed before writing this change. Screens not measured.
- L15 (limits) A full page of 200 positions is reported as incomplete. Positions in pools of other Slipstream factories are still not read, as before. The app now depends on contracts published by the protocol.
- L16 (user, 2026-12-09) "ok fijate de mejorar locks y relays, tanto de Aero como de Aerodrome".
- L17 (2026-12-09) 25a0662: reads of the same block asked at the same time go in one multicall (Sugar position pages stay alone; a failed shared request is retried per reader), and the Aero vote reads no longer wait for each other. Lock read: 16 requests and 2.3 s before, 8 and 1.7 s after, same lock, relay stake, rewards and votes. Full read eth_call: 44 to 27 cold, 22 warm; warm 2.7 s. The one cold run took 13.4 s with the legacy strategy reader fetching token metadata again (the probe's read-only database cannot keep that cache), so no valid cold figure this time. Not used: VE Sugar (the user's position is Relay shares, not an owned NFT) and the Aero relay Sugar (source not verified). The wallet has no Aerodrome lock, so that path was only exercised by tests.
- L18 (open) The live read still asks the Mellow strategy reader, which makes the wallet token and token metadata calls; Aero has no strategies.
- L19 (user, 2026-12-09) "para mellow no habria que consultar nada live es solo historico ya" and "no quedan estrategias hubo que cerrar todo al migrar y todavia no hay \"estrategias\" ni \"autopilot\" de posiciones".
- L20 (2026-12-09) 099ec14: the live read no longer asks for strategies (closes L18). Strategy screens and pool strategy values come from the analysis only; a pool with a booked strategy value shows no live value change. The Autopilot Relay of a lock is not a strategy and is unchanged. Historical Mellow accounting is untouched. Full read: no token balance or metadata calls, 25-26 eth_call, 2.4 and 2.9 s warm, 6.1 s first run (read-only probe database, so prices could not be stored). Tests 1261/1261, tsc passes, lint as base. Screens not measured.
- L21 (user, 2026-12-09, with an Overview screenshot) "esta barra celeste enorme que dice 100% exposición a LP, 0% estrategia [...] tiene demasiado protagonismo [...] me parece mucho más importante saber que estás en rango y cuál es el rango [...] ¿No podrás como mejorar un poco el diseño y el orden de estas tarjetas de las posiciones?"
- L22 (2026-12-09) 7e86f08: Overview position cards. The LP/strategy bar shows only when a pool has both. Each position leads with the range (new optional size="lg" on CabRangeIndicator), then value and underlying; type, token id, coverage and update time moved to a secondary line. The header no longer repeats the pair or says "1 position". No component tests exist, so no failing test was written; tsc, unit tests, i18n check and lint pass as before. Not checked visually by the agent.
- L23 (user, 2026-12-09) "osea informa que en ese pool tengo posiciones manuales y no automaticas [...] cuando activen el auto pilot quizá ese dsato tiene sentido pero igualmente no creo que sea lo más imprtante a mostrar".
- L24 (2026-12-09) 7a5ba34: the split is now a small header line, only for pools with both kinds; the "strategy exposures" summary card shows only when there is one. tsc, unit tests, i18n check and lint as before. Not checked visually by the agent.
- L25 (user, 2026-12-09, with two Overview screenshots) "No sé por qué dice cobertura actual parcial, el pool basic. El logo de Aero todavía se muestra mal." / "la distribución del valor por pool quizás habría que ponerlo en una segunda línea o de otro modo" / "Que el lock no se muestre ahí en esas posiciones del protocolo. En todo caso, que haya una sección aparte de aero en staking y ahí se muestren los locks." / "te doy permiso para bajar el logo de aero al repo".
- L26 (2026-12-09) e49b1fc: Aero basic pools only have claimFees(address); calling it without arguments reverted, so fees were never read. Read live: 21.78 AERO and 6.72 USDC pending.
- L27 (2026-12-09) e915737: public/tokens/aero.svg, copied from app.aero.xyz/tokens/aero.svg (3653 bytes, no scripts or external links), used by symbol and for both AERO addresses.
- L28 (2026-12-09) 2c39a69: locks moved to a "Staked AERO" section (Delegated/Perpetual or end date); position count, pool count, total and distribution of "Protocol positions" no longer include them. The distribution takes its own full-width row. Tests 1265/1265, tsc and i18n pass, lint as base. Screens not checked by the agent.
- L29 (user, 2026-12-09, with a screenshot) "lo del aero en staking te quedó horrible. No tiene que ir así en 2 columnas. Tiene que ser como una fila nueva".
- L30 (2026-12-09) 3aaeac9: the panel laid its children in a row; the two sections are now stacked at full width. CSS only; lint as base and tsc pass. Not checked visually by the agent.
- L31 (user, 2026-12-09) "auditá y revisá que esté finalizada la fase 5 pushea crea el pr y hace 3 ciclos con copilot".
- L32 Audit. S0 NOT MET: the three-way check was not run (only the truth set of F0 exists). S1 met (3eb1009 adds the missing B-2, B-12 and B-16 cases; table in the bug report). S2 NOT MET: `docs/aero-migration/diff-baseline-vs-actual.md` keeps one unexplained difference (Aero wallet strategy rewards 18,949.70 → 8,775.82) and the old wallet history is short. S3 NOT MET: limit 3 s without cache; last live read alone was 2.4 to 2.9 s warm, cold not measured since; the user's dev server showed a first load of 19.6 s (includes compilation), medians 0 to 3 s. S4 pending: user signature. S5 pending: needs permission for a verifier subagent. S6 met. S7 not met. S8, S10, S12 met; S9, S11, S13, S14, S15 as in L4; S16 per-entity check not run.
- L33 `accounting:reconcile` run by the agent in a read-only transaction: the six stored invariants pass. "pools match the live positions" could not be evaluated: the price request stores its response, the write was refused, and every price was null. The user runs it without the restriction.
- L34 Checks: 1267/1267 unit tests, tsc and i18n pass, lint as base (3 errors, 16 warnings).
- L35 (user, 2026-12-08) "eso de menos de 3s me parece mucho, con 5s pasaria ese criterio? lo probé y esta bien lo que tarda ahora." S3 limit is now 5 s. Warm live read 2.4 to 2.9 s; cold not measured after the last changes.
- L36 (user, 2026-12-08) "ya corregimos y revisamos los rewards y cerramos en que 8775 eran las ganancias de las estrategias [...] en todo caso en fase 7 revisamos si se esta calculando bien". S2 accepted; recorded as F7-T5.
- L37 (user, 2026-12-08) "cuando terminen los ciclos de copilot pruebo y te doy mi signoff de las pantallas. te autorizo a correr el verificador independiente al terminar." and "dale hacé la comparacion y despues chequea el reiew de copilot".
- L38 Three-way check on open positions and lock: quantities match exactly (`docs/aero-migration/verificacion-tres-vias.md`). S0 partial: USD values, closed positions, strategies and the Aerodrome wallet not covered.
- L39 Copilot: the review request is accepted by the command and the API but GitHub registers no reviewer, review or event on PR #7. Cycles used: 0.
- L40 (user, 2026-12-08) "copilot no revisaba porque habia llegado al limite del biudget, aumenté el budget y puse a revisar el pr" and "ok bueno con este pr ya me gustaria pasar a Main": deploy guide in `docs/aero-migration/despliegue-a-produccion.md`; the PR to main is opened after the user merges #7.
- L41 Copilot cycle 1 (on 9821427): 2 findings, both valid. Reconciliation compared live manual value against manual plus booked strategy value; Sugar page splits had no shared request limit. Both fixed with RED then GREEN in f2c2dfb. Extra audit: fee simulations run one at a time, lock reads share multicall requests. Tests 1269/1269, tsc and i18n pass, lint as base.
- L42 (user, 2026-12-08) asked how deployment works before merging to main: recorded in the deploy guide (main auto-deploys web and workers; migrations are manual; Sensitive variables are not synced to Trigger.dev). Trigger.dev dashboard not inspected.
- L43 Copilot cycle 2 (on f06dbf9): 1 finding, valid. Claims of a migrated lock moved to the successor but epoch slices kept the old id. Fixed with RED then GREEN in a9216da; other per-lock views already use the mapped claims. Tests 1270/1270, tsc and i18n pass, lint as base.
- L44 Copilot cycle 3 (on d41a3c5): 1 finding, valid. A successor's reset ballot fell back to the predecessor's pools. Fixed with RED then GREEN in aa1746f. Tests 1271/1271, tsc and i18n pass, lint as base. Three cycles used, as the user asked; this last fix was not reviewed by Copilot.
- L45 (user, 2026-12-08) Agreement on the narrowed three-way scope: the agent proposed "solo para tus posiciones abiertas y el lock de la wallet Aero" and the user answered "dale hacé la comparacion".
- L46 Independent verifier on 362d61a: one blocker (a refused or throttled Sugar request was split into up to 63 requests per page, each retried, holding the shared slots with no timeout) and six non-blocking findings. Verdicts: met S6, S8, S10, S12, S14; partial S0, S1, S2, S3, S11, S13, S15; not met S4, S7, S16; not verifiable S9.
- L47 Correction batch 3b7d675: pages are split only when the call fails or the node reports a size or gas error; a request gives up after 15 s. Also fixed the non-blocking two-hop migration merge order. RED then GREEN. Tests 1275/1275, tsc and i18n pass, lint as base. Remaining observations recorded as F7-T6. Open for the user: the Aerodrome wallet pool strategy value in the baseline diff is still unverified.
- L48 Verifier recheck on 361a992: the blocker is closed (throttled page 10 attempts instead of 630; no deadlock, slot leak or unhandled rejection). Remaining non-blocking limits recorded in F7-T6. The probes ran with fakes; real node error messages and latencies were not verified.
- L49 (user, 2026-12-08) granted native review of the phase ("Revisar este cambio"). It refused with lens_context_budget_exceeded (2951 lines): no review was run and no authority created.
- L50 (user, 2026-12-08) "Sí, a fase 7": the unverified Aerodrome wallet pool strategy value is deferred to phase 7 (F7-T7).
- L51 (user, 2026-12-08) "Te registro la firma de las pantallas, que seguramente tengan detalles de diseño para mejorar. Pero bueno, creo que los números están bien". Also: variables created in Trigger.dev and Vercel, production migrated and then purged (db purge), PR 8 merged into main.
