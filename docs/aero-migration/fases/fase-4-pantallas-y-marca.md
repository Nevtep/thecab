# Fase 4: Pantallas y marca

**Objetivo**: todas las pantallas muestran valores correctos y consistentes, se cierran los bugs de UI relevados y el copy refleja Aero, **sin tocar** branding, estética ni funcionalidades.
**Depende de**: F3 (y de F1 para "valor actual"). Una pantalla por commit.
**Reglas**: `branding/`, `design-system/` y `docs/spec/the-cab-brand-spec.md` no cambian (diff vacío). Todo texto en i18n (`en` y `es`, mismas claves). Sin Playwright/E2E. Ningún componente calcula dinero.

## Matriz pantalla × cambios

Los IDs de bug están en [`../../informe-frontend-calculation-bugfix-plan.md`](../../informe-frontend-calculation-bugfix-plan.md); no se duplican.

| Pantalla | Fuente | Bugs a cerrar | Verificación |
|---|---|---|---|
| Overview | `LiveSnapshot` + read models | OVR-1, OVR-2, OVR-3 | Total = posiciones + saldos; gráfico sin caídas falsas en rebalanceos |
| Pools | read models + snapshot | POOL-1…11 | Pool = abiertos + estrategias + residuales |
| Deposits | read models + snapshot | DEP-1…8 | Solo rewards del depósito; estado por liquidez |
| Strategies | read models + snapshot | STRAT-1…8 | `strategy_exposure_id`; valor por shares |
| Rewards | read models | REW-1…7 | Totales por categoría concilian con pools |
| Governance | read models + snapshot | GOV-1…8 | Lock con monto y estado |
| Activity | read models | ACT-1…11 | Todo evento clasificado o con motivo; tx de Aero visibles; `withdraw` se lee "Retiro de liquidez" en tono neutro (ACT-5, decisión 2026-12-07) |
| Settings / Landing | — | Copy de protocolo | Brand spec + guías de copy |

## Tareas

### F4-T1 Formato de valores único
- Un contrato de respuesta para dinero (`amountRaw`, `decimals`, `usd`, `usdStatus`, `coverage`, `reasonCodes`) y un solo formateador. Cierra las unidades crudas (REW-3, GOV-5, ACT-7).

### F4-T2 KPIs globales vs. filtrados
- Los KPIs son totales de pantalla; los filtros solo afectan filas y gráficos (STRAT-3, REW-7).

### F4-T3 Cobertura y estados
- Estados "parcial: motivo", "no disponible: motivo", "enlace de migración sin resolver" con componentes existentes (`CabAnalysisStatusBadge`). Sin ceros falsos.

### F4-T4 Pantallas, una por commit
Orden: Overview → Pools → Deposits → Strategies → Rewards → Governance → Activity. Para cada una: test de mapper que reproduce el bug, cambio, test en verde y casilla en el `quickstart` para firma manual.

### F4-T5 Protocolo Aero en el copy
- Inventario de menciones de "Aerodrome" (i18n, componentes, metadatos): renombrar a "Aero" donde se refiere al protocolo vigente, rotular "Aerodrome (legacy)" en eventos con `protocolVersion = aerodrome`, y actualizar enlaces externos con las URLs oficiales verificadas en F0.
- **Tests**: paridad de claves `en`/`es`.

## Criterios de aceptación
- [ ] Cada ID de bug de UI tiene commit y test, o nota "no reproducible" con evidencia.
- [ ] Mismo valor en Overview, Pools, Deposits, Strategies y Rewards para la misma entidad.
- [ ] Diff vacío en `design-system/` y `branding/`.

## Riesgos
| Riesgo | Mitigación |
|---|---|
| Un cambio de mapper rompe otra pantalla | Tests de contrato por ruta + typecheck |
| Regresión visual sin E2E | Capturas manuales en el `quickstart` |

## Defectos de diseño observados (2026-12-08, capturas del usuario)
- [ ] Gobernanza: las tarjetas de epoch y el panel de detalle se enciman o quedan cortados; la información está apretada y no se lee.
- [ ] Gobernanza: el monto bloqueado desborda su tarjeta; se muestran códigos internos (`partial`, `high`, `explicitReturnUnavailable`).
- [ ] Rewards: el panel del reward seleccionado desborda (cantidad, valor y hash se superponen); porcentajes sin `%`.
- [ ] Actividad: la leyenda de la distribución se superpone y el gráfico queda cortado; se muestran claves internas (`excluded_unrecognized_asset_transfer`).
- [ ] Estados sin traducir (`CLOSED`, `ACTIVE`).

