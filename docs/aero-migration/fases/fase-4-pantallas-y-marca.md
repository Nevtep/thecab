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
- **Estado (2026-12-10)**: el stake de Aero se llama sAERO (veAERO era de Aerodrome). Se cambiaron los textos visibles de Gobernanza, navegación y landing (`en`/`es`); las claves de i18n y los campos de la API (`veAeroExposure`) quedan igual, porque son contrato. Los rótulos "veAERO lock" del servidor solo aparecen en los caminos legados de Aerodrome y Mellow, donde son correctos.

## Criterios de aceptación
- [x] Cada ID de bug de UI tiene commit y test, o nota "no reproducible" con evidencia. (Todos salvo DEP-8, que es firma manual.)
- [ ] Mismo valor en Overview, Pools, Deposits, Strategies y Rewards para la misma entidad. Parcial (2026-12-11, base local, lecturas en vivo apagadas): las recompensas coinciden en todas las pantallas (47.548,55 US$ en Rewards y Overview; 435,73 US$ de gobernanza en Rewards y Governance; cada pool de Pools igual a su fila de Rewards, total 47.112,82 US$, y a la suma de sus depósitos más sus estrategias). El valor actual coincide entre Pools y Deposits (170.302,16 US$); Overview mostraba 166.680,63 US$ porque estaba en modo "solo datos del proveedor" (el último análisis había fallado). Falta repetirlo con un análisis completo y lecturas en vivo, en el entorno del usuario.
- [x] Diff vacío en `design-system/` y `branding/`. (Única excepción, decidida por el usuario: la dirección con checksum de los íconos de token.)

## Riesgos
| Riesgo | Mitigación |
|---|---|
| Un cambio de mapper rompe otra pantalla | Tests de contrato por ruta + typecheck |
| Regresión visual sin E2E | Capturas manuales en el `quickstart` |

## Defectos de diseño observados (2026-12-08, capturas del usuario)
- [x] Gobernanza: las tarjetas de epoch y el panel de detalle se enciman o quedan cortados; la información está apretada y no se lee. Visto en pantalla el 2026-12-11 (1440 px, base local): las tarjetas se apilan sin encimarse y las tablas se desplazan en horizontal.
- [x] Gobernanza: el monto bloqueado desborda su tarjeta; se muestran códigos internos (`partial`, `high`, `explicitReturnUnavailable`). Visto en pantalla el 2026-12-11: el monto entra y esos códigos se leen traducidos. Quedaban en inglés la semana bajo la fecha de cada reward y el tipo de los contextos vinculados; corregido en d7be993.
- [x] Rewards: el panel del reward seleccionado desborda (cantidad, valor y hash se superponen); porcentajes sin `%`. Visto en pantalla el 2026-12-11. Corregido además en ca31ce3: el sparkline de la tarjeta de total tapaba su nota, los porcentajes usaban punto decimal en español y la lista de actividad no resuelta mostraba códigos de razón.
- [x] Actividad: la leyenda de la distribución se superpone y el gráfico queda cortado; se muestran claves internas (`excluded_unrecognized_asset_transfer`). Corregido en 211faa3: la leyenda listaba superficies con los colores de la dona de acciones y los montos de movimientos se salían de la tarjeta; ahora la leyenda nombra los mismos segmentos que la dona, que suman el total del centro. Sin claves internas en pantalla (2026-12-11).
- [x] Estados sin traducir (`CLOSED`, `ACTIVE`).

## Pendientes heredados de la Fase 3

La Fase 3 se cerró como parcial el 2026-12-08. Se resuelven antes de la Fase 5.

- [x] F3-T6: clasificar liquidación y reasignación y aplicar el orden de reparto de la spec §2.7 (hoy el swap conserva la atribución al pool sea cual sea el token recibido; los tokens del par no llegan al accounting).
- [x] F3-T4: mostrar pendientes en Rewards y Depósitos.
- [x] F3-T5: retorno total e IL a nivel pool.
- [ ] F3-T7: votos por epoch, tarjetas de epoch, base del retorno estimado y atribución. Parcial (2026-12-11): votos de las semanas de la wallet y de la semana en curso, base del retorno (decisión B, 18d6248) y atribución por `GaugeCreated` están hechos. Falta: las semanas pasadas en que votó el Relay no tienen pools (habría que guardarlos desde un worker) y la tarjeta de epoch no muestra las recompensas del Relay (la semana 2026-12-03 dice "Cobrados" con fee, bribe y rebase no disponibles, aunque hay 100,86 US$ en USDC del Relay); hace falta un campo materializado por epoch, del lado del motor.
- [x] F3-T8: sumas exactas también en los agregados de `materializers/`.
- [ ] Depósitos manuales abiertos que la wallet ya no posee y consumo de residuales hasta el bloque del snapshot. Parcial: el consumo de residuales quedó hecho en la Fase 3 (168920a) y la pantalla marca los depósitos que la lectura en vivo no encuentra (5985078); cerrar los dos depósitos de `0x0ecd…0954` requiere un análisis nuevo de esa wallet, que corre el usuario.
- [x] Comparación contra la línea base.
- [x] Revisar: el clasificador marca el `withdraw(tokenId)` de gauges CL como `basic_amm` con el token AERO como pool.
- [x] Governance: mostrar la antigüedad de los datos cuando son de la última lectura buena (hoy solo quedan marcados como parciales).
- [x] F3-T9: comparar los pools con las posiciones en vivo de Overview y controlar también eventos de caja, swaps y gobernanza.
- [x] Decisión del usuario: la serie histórica de Overview arrastra hacia atrás la cantidad bloqueada de hoy; la spec §10.20 excluye los locks hasta tener su historial.
- [ ] F3-T7: las tarjetas de epoch no muestran los pools votados; en Governance se ven claves sin traducir y veAERO y vencimiento "No disponible". Pools votados: ver el pendiente de la Fase 3 (2026-12-10, semana en curso en vivo; semanas pasadas del Relay sin dato). Estado (2026-12-11): pools votados como en F3-T7 de arriba; las claves sin traducir que quedaban se corrigieron en d7be993; el stake del Relay ya muestra poder de voto "Delegado" y vencimiento "Perpetuo". Los gauges que el catálogo no nombra se ven como `Pool-0x…`, sin inventar nombre.
- [x] Retornos por pool (notas del verificador): una pool cerrada con residual muestra el capital promedio y no el residual; la columna Valor ordena las cerradas por valor actual; "Tiempo invertido" cuenta todo el período y no solo los días con capital; la tarjeta de resultado total omite sin aviso los depósitos sin porcentaje.
- [x] Un depósito abierto sin valor en vivo sigue mostrando en dólares un resultado que solo contiene recompensas.
- [x] El detalle de pool muestra valores de eventos de rebalanceo difíciles de interpretar y la serie de rendimiento parece omitir capital de estrategias (observado en capturas, sin diagnosticar).
- [x] Rewards: se ven claves sin traducir (`rewards:evidence.resolvedOwner`, `rewards:countingRules.unresolved`), el hash de la transacción se superpone con el gráfico de tokens, hay dos filas "AERO" que no se distinguen y un reward de relay muestra contribución a pool "unresolved".
- [x] Gobernanza: se ven `explicitReturnUnavailable` y `missingGovernanceCurrentState`; la segunda aparece junto a "Valor actual leído en vivo".
- [x] Overview: la tarjeta de recompensas muestra la cantidad de marcadores del gráfico como si fueran eventos de reward (153; la pantalla de Rewards cuenta 119); dice que el análisis histórico está pendiente con el análisis al día; la actividad muestra nombres internos de eventos.
- [x] Actividad: la leyenda de la distribución se superpone; hay 268 eventos "Desconocido" aunque la tarjeta dice que excluye los no resueltos; se ven códigos de razón sin traducir. Leyenda: 211faa3. En la base local (2026-12-11) quedan 7 eventos de superficie desconocida (las filas de wallet ya no caen ahí) y no se ven códigos de razón.
- [x] Depósitos: revisar la etiqueta de comisión (0,01 % en CL50 y 0 % en CL10) y el texto que dice Aerodrome.
- [x] Clasificación: `engine-v2-classification.task.ts` borra eventos y vínculos y después inserta sin transacción (anterior a la Fase 3; un reintento los restaura).
- [ ] Governance: mostrar a qué lock delega su poder de voto un stake sAERO propio. La API ya lo devuelve (`locks.rows[].delegateTokenId`, leído en vivo; `null` si no se pudo leer); falta la pantalla (registrado desde las Fases 1 y 2, 2026-12-11).

## Estado de cada bug de interfaz (2026-12-08)

"Sin cambio" indica que el bug no se reproduce en el código actual; la evidencia está en la celda y en el registro de `odd/tasks/aero-fase-4-pantallas-y-marca.md` (L3 a L9).

| Bug | Estado | Commit, test o evidencia |
|---|---|---|
| OVR-1 | Sin cambio | El servidor entrega las posiciones ya valuadas (test existente); 6058c00 quitó el respaldo por símbolo |
| OVR-2 | Sin cambio en Overview | El saldo libre diario se reconstruye de los movimientos de la wallet (`buildIdleBalancesByDay`); a7f0e8b + `accounting-lots.test.ts` |
| OVR-3 | Sin cambio | Los marcadores existen (`deposit-activity.test.ts`) |
| POOL-1, POOL-8 | Corregido | c72bf34 + `poolsSummary.test.ts` |
| POOL-2 | Sin cambio | Estado según la exposición actual (`pools.repository.test.ts`) |
| POOL-3 | Sin cambio | Resuelto en la fase 3; 0801dd0 + `overlay.pools.test.ts` deja el saldo libre fuera del valor |
| POOL-4, POOL-9 | Sin cambio | APR por pool y días invertidos materializados (fase 3; e2b4116) |
| POOL-5, POOL-7 | Sin cambio | Derivan de las filas ya corregidas |
| POOL-6 | Sin cambio | Se excluyen depósitos cerrados y estrategias inactivas (`pools.mappers.test.ts`) |
| POOL-10 | Corregido | a7f0e8b + `accounting-lots.test.ts`, `pools.mappers.test.ts` |
| POOL-11 | Sin cambio | `PoolTimeline` reemplazó al panel; `PoolRelatedLinks.tsx` no tiene importadores |
| DEP-1, DEP-2 | Sin cambio | Grilla propia de indicadores; los ids no se validan como UUID |
| DEP-3 | Sin cambio | Emisiones del retiro de gauge registradas desde la fase 3 |
| DEP-4, DEP-7 | Sin cambio | Reemplazados en la fase 3: porcentaje por depósito y APR por pool |
| DEP-5, DEP-6 | Sin cambio | Esas tarjetas y sparklines no se renderizan |
| DEP-8 | Firma manual | Es una revisión visual: fila "Deposits" del `quickstart` |
| STRAT-1 a STRAT-5, STRAT-7, STRAT-8 | Sin cambio | Sin series inventadas; indicadores sobre todas las filas; valores separados; `StrategyLifecycleTimeline` (L6) |
| STRAT-6 | Sin cambio | La selección escribe `selectedStrategyId` (`strategies.urlState.test.ts`) |
| REW-1 | Sin cambio | Ids opacos y selección limpiada al filtrar (`rewards.urlState.test.ts`) |
| REW-2 | Corregido | 8bbaa98 + `tokenAssets.test.ts` |
| REW-3, GOV-5, ACT-7 | Corregido | 0e0f023 + `money-value.test.ts`, `formatDecimalAmount.test.ts` |
| REW-4, GOV-6 | Sin cambio | Vínculo distribuidor-pool por `GaugeCreated`; sin vínculo queda sin resolver |
| REW-5 | Sin cambio en el gráfico | Grafica recompensas acumuladas; ea8236c quitó el sparkline de APR de un día |
| REW-6 | Sin cambio | La descomposición del depósito separa recompensas y comisiones |
| REW-7, STRAT-3 | Sin cambio | Los indicadores usan todas las filas (`rewards.service.test.ts`) |
| GOV-1 | Corregido | 5097ddf, d7e099b, 2d82da8 + `governance.service.test.ts`, `governance.lockRegister.test.ts`, `governance.kpis.test.ts` |
| GOV-2, GOV-3, GOV-4 | Sin cambio | Estado en vivo y materializado; epochs materializados; lock en la URL (`governance.urlState.test.ts`) |
| GOV-7 | Corregido | 18d6248 + `governanceReturn.test.ts` (decisión B del usuario) |
| GOV-8 | Sin trabajo propio | Es la secuencia propuesta para GOV-1 a GOV-7 |
| ACT-1 a ACT-4 | Sin cambio | Taxonomía de acciones ya presente (clasificadores y `activity.repository.test.ts`) |
| ACT-5 | Corregido | 6ceb6ef, con la decisión del usuario del 2026-12-07 |
| ACT-6 | Sin cambio | Orden activo y conectado a la URL; la superficie no tiene clave de orden en el contrato |
| ACT-8, ACT-9 | Sin cambio | Gráficos por acción y superficie e indicadores de flujo |
| ACT-10 | Sin cambio | La selección se limpia al cambiar página o filtro |
| ACT-11 | Sin trabajo propio | Es el orden propuesto de implementación |

## Resultado de la implementación (2026-12-08)

**Implementación completa; falta la firma manual.** El detalle por requisito está en `odd/tasks/aero-fase-4-pantallas-y-marca.md` (L33) y los pasos de firma en `specs/017-aero-protocol-support/quickstart.md`.

**Hecho**:
- Arreglos por pantalla (matriz de bugs de arriba).
- Contrato de dinero (`money`) en todos los montos de token que vienen del historial, con un solo formateador.
- "Parcial: motivo" en paneles y tablas.
- Gobernanza centrada en el lock: registro, filtros, ciclo de vida con cambios y transacción, recompensas, epochs e indicadores.
- Saldos libres por pool en orden de llegada; recompensas y variación de valor por separado; impermanent loss por pool; retorno estimado de gobernanza; rótulo de plataforma.
- Conciliación contra posiciones y estrategias en vivo y contra eventos de caja, swaps y gobernanza.

**Para firmar (requiere datos y pantalla del usuario)**:
1. Correr un análisis nuevo: los datos guardados son anteriores a estos cambios.
2. Revisar las pantallas según el `quickstart` (incluye DEP-8 y los defectos visuales de arriba).
3. Comparar el mismo valor entre pantallas y correr `pnpm accounting:reconcile <wallet>`.

**Limitaciones conocidas**:
- El análisis no guarda la liquidez de cada posición. Si se agrega liquidez a una posición después del último análisis, la variación de valor la lee como ganancia hasta el análisis siguiente; la tarjeta aclara "Capital según el último análisis".
- Los valores en vivo y los agregados en USD conservan sus propios tipos; el contrato `money` cubre los montos históricos.
- La base local de `0x0ecd…0954` termina el 2026-06-02; por eso dos depósitos siguen figurando abiertos.
- No hubo verificación independiente.

## Pendientes de la Fase 4 (2026-12-11)

Revisión en pantalla sobre la base local (wallet de referencia, modo DEBUG, lecturas en vivo y servicios externos apagados). Detalle en `odd/tasks/aero-fase-4-pendientes.md`.

**Corregido**: d7be993 (Governance), ca31ce3 (Rewards), 211faa3 (Actividad), c8604c7 (Overview: con datos solo del proveedor, el total desplegado se mostraba como "Estrategias automatizadas").

**Hallazgos sin corregir** (fuera del alcance de pantallas):
- Actividad: el movimiento de la recompensa del Relay (USDC) está guardado sin símbolo ni decimales (`unknownTokenDecimals`), así que se ve `0x8335...2913` sin cantidad; la fila de la misma recompensa en Governance sí los tiene. Es del motor o los materializadores.
- Rewards: "Pendiente de cobro" muestra direcciones en vez de símbolos con la última lectura buena guardada; no se pudo distinguir si es por las lecturas en vivo apagadas en la revisión.
- Tarjeta de epoch sin recompensas del Relay (ver F3-T7 arriba).

**Requiere al usuario**: un análisis completo y la revisión con lecturas en vivo para el criterio de mismo valor entre pantallas, y el análisis nuevo de `0x0ecd…0954`. Durante la revisión, la app inició sola dos análisis incrementales al entrar (`LoginRefreshTrigger`) que fallaron sin conexión a Trigger y quedaron como filas `failed` en `analysis_runs` de la base local (`16ccb892`, `09800ff6`); Overview muestra "Connection error." hasta el próximo análisis bueno.
