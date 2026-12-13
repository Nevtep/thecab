# Aero phase 4 open items

Objective: decide and deliver every open item (`- [ ]` and "pendiente") of `docs/aero-migration/fases/fase-4-pantallas-y-marca.md`. Branch `aero/fase-4-pendientes` from `origin/upgrades`, one PR against `upgrades`. Test runner: `node --test` via `pnpm test:unit` (apps/web). Earlier work: `odd/tasks/aero-fase-4-pantallas-y-marca.md`, `odd/tasks/aero-fase-3-pendientes.md`.

## Specs

- S1 (design defect) "Gobernanza: las tarjetas de epoch y el panel de detalle se enciman o quedan cortados; la información está apretada y no se lee."
- S2 (design defect) "Gobernanza: el monto bloqueado desborda su tarjeta; se muestran códigos internos (`partial`, `high`, `explicitReturnUnavailable`)."
- S3 (design defect) "Rewards: el panel del reward seleccionado desborda (cantidad, valor y hash se superponen); porcentajes sin `%`."
- S4 (design defect) "Actividad: la leyenda de la distribución se superpone y el gráfico queda cortado; se muestran claves internas (`excluded_unrecognized_asset_transfer`)."
- S5 (inherited) "F3-T7: votos por epoch, tarjetas de epoch, base del retorno estimado y atribución."
- S6 (inherited) "Depósitos manuales abiertos que la wallet ya no posee y consumo de residuales hasta el bloque del snapshot."
- S7 (inherited) "F3-T7: las tarjetas de epoch no muestran los pools votados; en Governance se ven claves sin traducir y veAERO y vencimiento "No disponible". Pools votados: ver el pendiente de la Fase 3 (2026-12-10, semana en curso en vivo; semanas pasadas del Relay sin dato)."
- S8 (inherited) "Actividad: la leyenda de la distribución se superpone; hay 268 eventos "Desconocido" aunque la tarjeta dice que excluye los no resueltos; se ven códigos de razón sin traducir."
- S9 (acceptance) "Mismo valor en Overview, Pools, Deposits, Strategies y Rewards para la misma entidad."
- Constraints (coordinator): states "parcial: motivo" / "no disponible: motivo" use existing components, never fake zeros; items needing a user product/design decision or user-only access are recorded, not implemented. Aero staking is "sAERO"; the Relay/Autopilot pays rewards in USDC.

## Tasks

- [x] T1 Code audit of S1-S9 against the current code — inline — no commit (evidence in L2)
- [x] T2 Screen review of Governance, Rewards, Activity, Overview on the local database (debug auth, live RPC disabled) and fixes, RED first — inline — d7be993, ca31ce3, 211faa3, c8604c7
- [x] T3 Phase 4 doc update and PR — inline — docs commit

## Log

- L1 Deliver every open item of phase 4 (user roadmap, 2026-12-10)
- L2 (2026-12-11) T1. Earlier work already covered S1-S4, S7 (keys, veAERO, expiry) and S8 in code (phase 4 L8, L9; phase 3 pendientes T2-T4); the open part was the screen check. S5/S7 voted pools and S6 stay partial per `odd/tasks/aero-fase-3-pendientes.md` (T2 partial, T4 partial).
- L3 (2026-12-11) T2. Screens seen on the local database through `next dev` with every outbound fetch except localhost blocked (36 blocked) and a local proxy refusing `POST /api/analysis/start`. Before the proxy, `LoginRefreshTrigger` started two incremental runs that failed and stayed as `failed` rows (`16ccb892`, `09800ff6`) in the local `analysis_runs`; not deleted (needs the user's authorization). Fixed with RED first: reward week context in English and raw linked context kinds in Governance (d7be993); raw reason codes, KPI sparkline over a wrapped note and dot decimals in shares in Rewards, plus a guard test for raw `reasonCode`/`kind` children (ca31ce3); action donut legend listing surfaces with the donut's colors, only 8 of 16 actions drawn under an all-events total, and movement totals overflowing (211faa3); provider-only deployed total labelled "automated strategies" in Overview (c8604c7).
- L4 (2026-12-11) S9 evidence: rewards equal across Rewards, Overview, Governance, Pools, Deposits and Strategies (pool rows sum to 47,112.82 USD = Rewards pool breakdown; each pool = its deposits + its strategies). Current value: Pools = Deposits = 170,302.16 USD; Overview 166,680.63 USD in provider-only mode. Not verified with a fresh analysis and live reads.
- L5 (2026-12-11) Verdict. Met: S1, S2, S3, S4, S8. Partial: S5 (past Relay weeks have no voted pools; epoch cards lack Relay rewards, needs a materialized field), S6 (closing the two deposits needs a new analysis of that wallet, user-run), S7 (same voted-pools gap; keys, voting power and expiry met), S9 (see L4). Findings recorded in the phase doc, not fixed: Relay reward movement stored without symbol and decimals; pending panel shows addresses with the stored last-good read. Checks: unit 1437/1437, tsc clean, eslint on changed files 0 errors (1 existing warning in `getRecentOverview.ts`), i18n parity, ds:check passed. Risk: item 3 (overview distribution gains a `deployed` dimension), item 6 (component wiring has no unit test; seen on screen only).
