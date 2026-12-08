# Aero migration — Phase 4: screens and brand
Objective: every screen shows correct, consistent values, the surveyed UI bugs are closed and the copy says Aero, without touching branding, look or features. Plan: `docs/aero-migration/fases/fase-4-pantallas-y-marca.md`; bug detail: `docs/informe-frontend-calculation-bugfix-plan.md`; decisions D7, D8, D11 in `06-decisiones-pendientes.md`.
Branch: `aero/fase-4-pantallas-y-marca` from e0149b8 (PR → `aero-migration`, never `main`). Delivery: feature-branch-chain (D12). Method: `.claude/skills/aero-phase-delivery/SKILL.md`. Test runner: `npm run test:unit` in `apps/web`.

## Specs
- S0 (rules) "`branding/`, `design-system/` y `docs/spec/the-cab-brand-spec.md` no cambian (diff vacío). Todo texto en i18n (`en` y `es`, mismas claves). Sin Playwright/E2E. Ningún componente calcula dinero."
- S1 (F4-T1) "Un contrato de respuesta para dinero (`amountRaw`, `decimals`, `usd`, `usdStatus`, `coverage`, `reasonCodes`) y un solo formateador. Cierra las unidades crudas (REW-3, GOV-5, ACT-7)."
- S2 (F4-T2) "Los KPIs son totales de pantalla; los filtros solo afectan filas y gráficos (STRAT-3, REW-7)."
- S3 (F4-T3) "Estados "parcial: motivo", "no disponible: motivo", "enlace de migración sin resolver" con componentes existentes (`CabAnalysisStatusBadge`). Sin ceros falsos."
- S4 (F4-T4) "Orden: Overview → Pools → Deposits → Strategies → Rewards → Governance → Activity. Para cada una: test de mapper que reproduce el bug, cambio, test en verde y casilla en el `quickstart` para firma manual." Each bug ID below, closed with test, or "no reproducible" with evidence:
  - S4.OVR: "OVR-1: WETH Underlying Asset Price Shows Unavailable"; "OVR-2: Portfolio Evolution Shows Manual Rebalances As Downward Spikes"; "OVR-3: Portfolio Evolution Has No Event Markers"
  - S4.POOL: "POOL-1: Pools With Positions KPI Shows Historical Pool Count"; "POOL-2: Volatile Pools Show Active Instead Of Closed"; "POOL-3: Pool Current Values Are Inflated"; "POOL-4: APR Unavailable Or Wrong"; "POOL-5: Active Range KPI Shows 0"; "POOL-6: Row Expansion Does Not Show Open Deposit/Strategy Composition Reliably"; "POOL-7: Detail KPIs Match Bad Table Values"; "POOL-8: Pool Performance Chart Is Actually Deposited Value Only"; "POOL-9: Time Invested Unavailable"; "POOL-10: Residual Attribution Missing In Pool Detail"; "POOL-11: Related Links Panel Should Become A Timeline Graph"
  - S4.DEP: "DEP-1: KPI Cards Are Crunched Instead Of Taking Full Width"; "DEP-2: Clicking A Deposit Row Does Not Show Details"; "DEP-3: Some Deposits Have Zero Attributed Rewards"; "DEP-4: Deposit APR Is Missing For Every Deposit"; "DEP-5: Capital Deployed KPI Is Unclear And Overlaps Latest Valuation Semantics"; "DEP-6: Total Deposits KPI Sparkline Is Misleading"; "DEP-7: Weighted Annualized Estimated KPI Is Empty/Wrong"; "DEP-8: Detail Panel May Reveal More Calculation Bugs After Selection Fix"
  - S4.STRAT: "STRAT-1: Current Value KPI Sparkline Is Misleading"; "STRAT-2: Closed Strategy Current Value Should Show Closing Value"; "STRAT-3: KPI Values Are Filtered, But Should Be Global Screen Indicators"; "STRAT-4: Claimed Rewards And Total Return Are The Same Value"; "STRAT-5: Strategy APR Is Missing"; "STRAT-6: Row Click/Selection Does Not Reliably Open Strategy Details"; "STRAT-7: Detail Panel Needs Dataview Redesign"; "STRAT-8: Protocol Coverage KPI Is Not Useful"
  - S4.REW: "REW-1: Reward Rows And Detail Stop Selecting On Click"; "REW-2: Token Icons Are Missing Or Poorly Rendered"; "REW-3: Token Amounts Are Displayed In Raw Units"; "REW-4: Governance Bribes Have Unresolved Pool Attribution"; "REW-5: Rewards Chart Yellow Return Line Spikes To Unrealistic Percentages"; "REW-6: Zero-Reward Deposits Are Not The Same As Unresolved Rewards"; "REW-7: Rewards KPIs Are Filtered By Current Table Filters"
  - S4.GOV: "GOV-1: Governance Page Has Drifted From The Intended DataView Subject"; "GOV-2: Persisted Lock Rows Lack Current Lock Amount And veAERO Exposure"; "GOV-3: Epoch Timeline Is Empty Despite Vote Events"; "GOV-4: Lock Selection Is Missing From URL State And UI"; "GOV-5: Governance Rewards Amounts Are Raw Units"; "GOV-6: Governance Reward Pool Attribution Is Partial And Must Stay Evidence-Backed"; "GOV-7: Estimated Governance Return Is Unavailable And Needs A Defined Basis"; "GOV-8: Proposed Governance Screen Implementation Sequence"
  - S4.ACT: "ACT-1: Engine V2 Action Taxonomy Is Collapsed Into `ambiguous`"; "ACT-2: Approvals Are Deterministic But Display As Ambiguous"; "ACT-3: Failed Transactions Are Deterministic But Display As Ambiguous"; "ACT-4: Position-Manager Mint Rows Are Displayed As `ambiguous:0x...`"; "ACT-5: `Retiro` Currently Means Protocol Position Withdrawal, Not Wallet Cashout"; "ACT-6: Activity Table Uses DataTable But Sorting Is Disabled"; "ACT-7: Activity Detail Movements Show Raw Token Units"; "ACT-8: Activity Charts Show Coverage Instead Of Useful Activity Dimensions"; "ACT-9: `Value Not Excluded` KPI Is Not Meaningful"; "ACT-10: Selection State Should Reset When Page/Filter Context Changes"; "ACT-11: Implementation Order For Activity"
- S5 (F4-T5) "Inventario de menciones de "Aerodrome" (i18n, componentes, metadatos): renombrar a "Aero" donde se refiere al protocolo vigente, rotular "Aerodrome (legacy)" en eventos con `protocolVersion = aerodrome`, y actualizar enlaces externos con las URLs oficiales verificadas en F0. / **Tests**: paridad de claves `en`/`es`."
- S6 (acceptance) "Cada ID de bug de UI tiene commit y test, o nota "no reproducible" con evidencia." / "Mismo valor en Overview, Pools, Deposits, Strategies y Rewards para la misma entidad." / "Diff vacío en `design-system/` y `branding/`."
- S7.1 (design defect) "Gobernanza: las tarjetas de epoch y el panel de detalle se enciman o quedan cortados; la información está apretada y no se lee."
- S7.2 (design defect) "Gobernanza: el monto bloqueado desborda su tarjeta; se muestran códigos internos (`partial`, `high`, `explicitReturnUnavailable`)."
- S7.3 (design defect) "Rewards: el panel del reward seleccionado desborda (cantidad, valor y hash se superponen); porcentajes sin `%`."
- S7.4 (design defect) "Actividad: la leyenda de la distribución se superpone y el gráfico queda cortado; se muestran claves internas (`excluded_unrecognized_asset_transfer`)."
- S7.5 (design defect) "Estados sin traducir (`CLOSED`, `ACTIVE`)."
- S8.1 (inherited) "F3-T6: clasificar liquidación y reasignación y aplicar el orden de reparto de la spec §2.7 (hoy el swap conserva la atribución al pool sea cual sea el token recibido; los tokens del par no llegan al accounting)."
- S8.2 (inherited) "F3-T4: mostrar pendientes en Rewards y Depósitos."
- S8.3 (inherited) "F3-T5: retorno total e IL a nivel pool."
- S8.4 (inherited) "F3-T7: votos por epoch, tarjetas de epoch, base del retorno estimado y atribución."
- S8.5 (inherited) "F3-T8: sumas exactas también en los agregados de `materializers/`."
- S8.6 (inherited) "Depósitos manuales abiertos que la wallet ya no posee y consumo de residuales hasta el bloque del snapshot."
- S8.7 (inherited) "Comparación contra la línea base."
- S8.8 (inherited) "Revisar: el clasificador marca el `withdraw(tokenId)` de gauges CL como `basic_amm` con el token AERO como pool."
- S8.9 (inherited) "Governance: mostrar la antigüedad de los datos cuando son de la última lectura buena (hoy solo quedan marcados como parciales)."
- S8.10 (inherited) "F3-T9: comparar los pools con las posiciones en vivo de Overview y controlar también eventos de caja, swaps y gobernanza."
- S8.11 (inherited) "Decisión del usuario: la serie histórica de Overview arrastra hacia atrás la cantidad bloqueada de hoy; la spec §10.20 excluye los locks hasta tener su historial."
- S8.12 (inherited) "F3-T7: las tarjetas de epoch no muestran los pools votados; en Governance se ven claves sin traducir y veAERO y vencimiento "No disponible"."
- S8.13 (inherited) "Retornos por pool (notas del verificador): una pool cerrada con residual muestra el capital promedio y no el residual; la columna Valor ordena las cerradas por valor actual; "Tiempo invertido" cuenta todo el período y no solo los días con capital; la tarjeta de resultado total omite sin aviso los depósitos sin porcentaje."
- S8.14 (inherited) "Un depósito abierto sin valor en vivo sigue mostrando en dólares un resultado que solo contiene recompensas."
- S8.15 (inherited) "El detalle de pool muestra valores de eventos de rebalanceo difíciles de interpretar y la serie de rendimiento parece omitir capital de estrategias (observado en capturas, sin diagnosticar)."
- S8.16 (inherited) "Rewards: se ven claves sin traducir (`rewards:evidence.resolvedOwner`, `rewards:countingRules.unresolved`), el hash de la transacción se superpone con el gráfico de tokens, hay dos filas "AERO" que no se distinguen y un reward de relay muestra contribución a pool "unresolved"."
- S8.17 (inherited) "Gobernanza: se ven `explicitReturnUnavailable` y `missingGovernanceCurrentState`; la segunda aparece junto a "Valor actual leído en vivo"."
- S8.18 (inherited) "Overview: la tarjeta de recompensas muestra la cantidad de marcadores del gráfico como si fueran eventos de reward (153; la pantalla de Rewards cuenta 119); dice que el análisis histórico está pendiente con el análisis al día; la actividad muestra nombres internos de eventos."
- S8.19 (inherited) "Actividad: la leyenda de la distribución se superpone; hay 268 eventos "Desconocido" aunque la tarjeta dice que excluye los no resueltos; se ven códigos de razón sin traducir."
- S8.20 (inherited) "Depósitos: revisar la etiqueta de comisión (0,01 % en CL50 y 0 % en CL10) y el texto que dice Aerodrome."
- S8.21 (inherited) "Clasificación: `engine-v2-classification.task.ts` borra eventos y vínculos y después inserta sin transacción (anterior a la Fase 3; un reintento los restaura)."

## Tasks
- [ ] T1 Overview — S4.OVR, S8 (rewards card count, pending-analysis notice, event names) — inline — done except OVR-2, which waits for T10 residuals (L3)
- [ ] T2 Pools — S4.POOL, S8 pool return notes — inline — done except POOL-10 (waits for T10) and the rebalance event values (L4)
- [ ] T3 Deposits — S4.DEP, S8 (fee label, open deposit without live value, pending) — inline — done except pending amounts (T10) and the DEP-8 screen review (L5)
- [x] T4 Strategies — S4.STRAT — inline (L6)
- [ ] T5 Rewards — S4.REW, S7.3, S8 (raw keys, overlap, duplicate AERO rows, pending) — inline
- [ ] T6 Governance — S4.GOV, S7.1, S7.2, S8 (epochs, votes, raw keys, data age) — inline
- [ ] T7 Activity — S4.ACT, S7.4, S8 (legend, unknown events, raw codes) — inline
- [ ] T8 Shared format, KPIs, coverage states — S1, S2, S3, S7.5 — inline
- [ ] T9 Aero copy — S5 — inline
- [ ] T10 Inherited accounting and classification — S8 (F3-T6, F3-T5, F3-T8, F3-T9, stale deposits, CL gauge withdraw, transaction, baseline) — inline
- [ ] T11 Audit, PR, review cycles — S6 — inline

## Open user decisions
- U1 Overview history of the lock quantity (S8): walk back from the live quantity, or add the lock only where history exists.

## Log
- L1 (2026-12-08, user, verbatim): "ya lo mergié, arrancá la fase 4 con el skill y metodologia y seguí hasta terminarla". PR #5 merged as e0149b8.
- L2 (2026-12-08): of the three phase 3 Copilot threads, one was resolved before the user stopped that call; two stay open (lock series, stale governance age).
- L3 (2026-12-08) T1. OVR-1: position values come priced from the server (existing test); the remaining symbol fallback for addressed tokens removed. OVR-3: no change, markers exist (`deposit-activity.test.ts` restores rebalance and swap markers; user screenshots). OVR-2: needs the F3-T6 residual rules, tracked under T10. Rewards card: the marker count is removed, it was not a reward count. Pending notice and internal event names fixed with RED then GREEN (the pending helper is new code).
- L4 (2026-12-08) T2. Fixed: POOL-1, POOL-8, global KPIs (S2), residual value and sort of closed pools, invested days, transferred shares in the history series. No change needed: POOL-2 (status from current exposure, repository test), POOL-3 (phase 3), POOL-4 (per-pool APR, S16 of phase 3), POOL-5 and POOL-7 (follow the fixed rows), POOL-6 (closed deposits and inactive strategies filtered, mapper test), POOL-9 (invested days materialized), POOL-11 (`PoolTimeline` replaced the links panel; `PoolRelatedLinks.tsx` has no importer). Open: POOL-10 needs residual attribution (T10); rebalance event values in the pool detail are not diagnosed.
- L5 (2026-12-08) T3. Fixed: fee label showed the tick spacing when the fee was unknown; open deposit without live value showed a rewards-only dollar result; the result card now says how many deposits it leaves out. No change needed: DEP-1 (own KPI grid), DEP-2 (ids are not validated as UUID), DEP-3 (unstake emissions recorded in phase 3), DEP-4 and DEP-7 (superseded by phase 3 S16: percentage per deposit, APR per pool), DEP-5 and DEP-6 (neither the percentage card nor the total deposits sparkline is rendered). DEP-8 is a manual review. The Aerodrome wording moves to T9.
- L6 (2026-12-08) T4. STRAT-1 to STRAT-5, STRAT-7, STRAT-8: no change (no sparkline series; display value; KPIs from all rows; separate values; superseded by phase 3 S16; `StrategyLifecycleTimeline`; four KPI cards). STRAT-6: no change, ids are no longer validated as UUID, row selection writes `selectedStrategyId` and there is no open-strategy column. Fixed alongside (S7.5, S8 raw keys): strategy status, reward evidence, counting rule, contribution status, source surface, reason codes and pool timeline confidence now have en/es texts, guarded by `i18n/reasonCoverage.test.ts` and `i18n/enumLabels.test.ts` (RED then GREEN).
