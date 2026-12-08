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

## Pendientes heredados de la Fase 3

La Fase 3 se cerró como parcial el 2026-12-08. Se resuelven antes de la Fase 5.

- [x] F3-T6: clasificar liquidación y reasignación y aplicar el orden de reparto de la spec §2.7 (hoy el swap conserva la atribución al pool sea cual sea el token recibido; los tokens del par no llegan al accounting).
- [x] F3-T4: mostrar pendientes en Rewards y Depósitos.
- [x] F3-T5: retorno total e IL a nivel pool.
- [ ] F3-T7: votos por epoch, tarjetas de epoch, base del retorno estimado y atribución.
- [x] F3-T8: sumas exactas también en los agregados de `materializers/`.
- [ ] Depósitos manuales abiertos que la wallet ya no posee y consumo de residuales hasta el bloque del snapshot.
- [ ] Comparación contra la línea base.
- [x] Revisar: el clasificador marca el `withdraw(tokenId)` de gauges CL como `basic_amm` con el token AERO como pool.
- [x] Governance: mostrar la antigüedad de los datos cuando son de la última lectura buena (hoy solo quedan marcados como parciales).
- [x] F3-T9: comparar los pools con las posiciones en vivo de Overview y controlar también eventos de caja, swaps y gobernanza.
- [x] Decisión del usuario: la serie histórica de Overview arrastra hacia atrás la cantidad bloqueada de hoy; la spec §10.20 excluye los locks hasta tener su historial.
- [ ] F3-T7: las tarjetas de epoch no muestran los pools votados; en Governance se ven claves sin traducir y veAERO y vencimiento "No disponible".
- [x] Retornos por pool (notas del verificador): una pool cerrada con residual muestra el capital promedio y no el residual; la columna Valor ordena las cerradas por valor actual; "Tiempo invertido" cuenta todo el período y no solo los días con capital; la tarjeta de resultado total omite sin aviso los depósitos sin porcentaje.
- [x] Un depósito abierto sin valor en vivo sigue mostrando en dólares un resultado que solo contiene recompensas.
- [x] El detalle de pool muestra valores de eventos de rebalanceo difíciles de interpretar y la serie de rendimiento parece omitir capital de estrategias (observado en capturas, sin diagnosticar).
- [x] Rewards: se ven claves sin traducir (`rewards:evidence.resolvedOwner`, `rewards:countingRules.unresolved`), el hash de la transacción se superpone con el gráfico de tokens, hay dos filas "AERO" que no se distinguen y un reward de relay muestra contribución a pool "unresolved".
- [x] Gobernanza: se ven `explicitReturnUnavailable` y `missingGovernanceCurrentState`; la segunda aparece junto a "Valor actual leído en vivo".
- [x] Overview: la tarjeta de recompensas muestra la cantidad de marcadores del gráfico como si fueran eventos de reward (153; la pantalla de Rewards cuenta 119); dice que el análisis histórico está pendiente con el análisis al día; la actividad muestra nombres internos de eventos.
- [ ] Actividad: la leyenda de la distribución se superpone; hay 268 eventos "Desconocido" aunque la tarjeta dice que excluye los no resueltos; se ven códigos de razón sin traducir.
- [x] Depósitos: revisar la etiqueta de comisión (0,01 % en CL50 y 0 % en CL10) y el texto que dice Aerodrome.
- [x] Clasificación: `engine-v2-classification.task.ts` borra eventos y vínculos y después inserta sin transacción (anterior a la Fase 3; un reintento los restaura).

## Resultado de la implementación (2026-12-08)

La fase queda **parcial**. El detalle por requisito está en `odd/tasks/aero-fase-4-pantallas-y-marca.md` (L25) y la firma manual por pantalla en `specs/017-aero-protocol-support/quickstart.md`.

**Hecho**: arreglos por pantalla; saldos libres de cada pool repartidos por orden de llegada; recompensas y variación de valor por separado; variación de valor e impermanent loss por pool; retorno estimado de gobernanza; rótulo de plataforma; sumas exactas en los modelos de lectura; montos sin decimales conocidos como no disponibles; conciliación contra posiciones en vivo y eventos de caja, swaps y gobernanza; correcciones de la serie de capital y de los rebalanceos; rewards e historial según el lock seleccionado; íconos de token.

**Agregado después** (2026-12-08):
- Los valores en vivo y los totales de las listas suman con aritmética decimal.
- Un solo formateador de dinero (`formatUsdValue`) en Overview, posiciones, Rewards y Governance.
- Un enunciado único de cobertura ("Parcial: motivo") en los paneles de Governance, Rewards, Activity y Strategies, en el detalle de pool y en Overview.
- Governance: registro de locks con columnas y filtros, encabezado del lock seleccionado y epochs del lock elegido.
- Comparación contra la línea base: con los mismos datos, la fase solo cambia saldos libres y filas de rebalanceo (ver el README de `regression/fixtures/baseline-2026-12/`).
- El saldo libre de cada pool se muestra aparte del valor actual y es el del último análisis (decisión del usuario, U4).

**Falta**:
- F4-T1: el contrato único de respuesta para dinero (`amountRaw`, `decimals`, `usd`, `usdStatus`, `coverage`, `reasonCodes`). Cambia las respuestas de todas las pantallas.
- GOV-1: los nodos del ciclo de vida no muestran cambio de monto o plazo ni transacción; el desglose de recompensas y la franja de indicadores siguen siendo de toda la wallet.
- F4-T3: las etiquetas de las tablas y los paneles de depósitos no usan todavía el enunciado compartido.

**Historial incompleto**: la base local de `0x0ecd…0954` termina el 2026-06-02; por eso dos depósitos siguen figurando abiertos.

**Requiere un análisis nuevo**: los datos guardados son anteriores a estos cambios.

**Sin verificar**: aspecto visual de las pantallas, igualdad de valores entre pantallas con datos reales, conciliación sobre datos reales y verificación independiente. Los commits posteriores al quinto ciclo de Copilot no tienen esa revisión.
