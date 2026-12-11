# Aero migration — Phase 3 open items
Objective: close the items phase 3 left open (`docs/aero-migration/fases/fase-3-contabilidad-correcta.md`, "Pendientes registrados (2026-12-07)", F3-T7, invariants) or leave each one partial with a visible reason.
Branch: `aero/fase-3-pendientes` from `origin/upgrades` (PR → `upgrades`). Delivery: single-pr. Method: `.claude/skills/aero-phase-delivery/SKILL.md`. Test runner: `npm run test:unit` in `apps/web`.

## Specs
- S1 "Mover un stake a Autopilot no es un retiro: los AERO pasan del sAERO de la wallet al del Relay a cambio de PT/YT."
- S2 "Revisar depósitos manuales que figuran abiertos y la wallet ya no posee (pool `0x70acdf…` en `0x0eCD…0954`)."
- S3 "Conciliar el consumo del inventario residual hasta el bloque del snapshot; mientras tanto, un pool con residual no muestra valor actual en vivo (Fase 1 lo deja persistido y fechado)."
- S4 "Las tarjetas de epoch no muestran los pools votados (F3-T7)." F3-T7: "Lock con monto y veAERO del snapshot, votos por epoch, unidades reales, atribución evidenciada, retorno estimado con base definida."
- S5 "Los 4 invariantes pasan en las wallets de referencia o fallan con motivo documentado."
- S0 (rules) No invented heuristics (`AGENTS.md`): missing evidence stays unresolved or partial. Unit/service/regression tests only. One conventional commit per task with tests and docs.

## Tasks
- [ ] T1 — S1 — inline — pending
- [ ] T2 — S2 — inline — pending
- [ ] T3 — S3 — inline — pending
- [ ] T4 — S4 — inline — pending
- [ ] T5 — S5 — inline — pending

## Log
- L1 (user) "desarrollá todo el roadmap fase por fase con la metodología ODD; no te detengas hasta completar todo el roadmap"
