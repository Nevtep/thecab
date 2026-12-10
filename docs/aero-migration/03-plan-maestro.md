# Plan maestro: The Cab sobre Aero con cálculos correctos

Fecha: 2026-12-06 · Estado: propuesta pendiente de tu aprobación

## Objetivo

1. Que The Cab **muestre datos de Aero** (y conserve el historial de Aerodrome), manteniendo branding, estética, pantallas y funcionalidades.
2. Que **cálculos y valores sean correctos y consistentes** en todas las pantallas.
3. Que el **estado actual** (valor, rango, AERO pendiente) se lea en vivo de la cadena.

Decisiones y su justificación: [02-decision-estado-actual-en-vivo.md](02-decision-estado-actual-en-vivo.md).

## Principios (de `AGENTS.md`)

- Sin heurísticas inventadas: sin evidencia → `unresolved` / `partial` / `unavailable` con código de motivo.
- Toda identidad lleva `chainId`; recompensas por `strategy_exposure_id` o identidad de depósito.
- Pool = depósitos manuales resueltos + estrategias resueltas, sin doble conteo.
- Sin Playwright/E2E. Cobertura: unit, servicio, mapper, integración y regresión determinista. Pantallas con login: firma manual en el `quickstart`.
- No declarar "completo" sin tests y regresiones pasados o reportados como no ejecutados.

## Fases

| Fase | Nombre | Entrega | Depende de |
|---|---|---|---|
| [F0](fases/fase-0-descubrimiento-y-linea-base.md) | Descubrimiento Aero y línea base | Contratos y tx de Aero identificados; baseline; spec acotada | — |
| [F1](fases/fase-1-lectura-onchain-estado-actual.md) | Lectura on-chain del estado actual | Posiciones, pendientes y locks correctos en vivo | F0 |
| [F2](fases/fase-2-soporte-protocolo-aero.md) | Soporte del protocolo Aero en el pipeline | Clasificación de tx nuevas, versionado, historial Aerodrome, continuidad | F0 (paralelo a F1) |
| [F3](fases/fase-3-contabilidad-correcta.md) | Contabilidad correcta | Una sola tabla de precios (crítico, primero); fixes B-1…B-16 in-place con test RED→GREEN | F1, F2 |
| [F4](fases/fase-4-pantallas-y-marca.md) | Pantallas y marca | Todas las pantallas coherentes; bugs de UI; copy Aero | F3 (parcial desde F1) |
| [F5](fases/fase-5-verificacion-y-cierre.md) | Verificación y cierre | Conciliación en tres vías, firma manual | F3, F4 |
| [F6](fases/fase-6-multichain.md) | Multichain | Posiciones y locks de todas las cadenas de Aero; bridges como traspaso interno | F5 |
| [F7](fases/fase-7-bugs-conocidos.md) | Bugs conocidos | Pools básicos y locks en Overview; movimientos de tokens fuera de Aero | F6 |
| [F8](fases/fase-8-rebalanceo.md) | Rebalanceo de posiciones | Rebalanceo en una sola transacción, rango elegido en un gráfico; solo Base, preparado para más cadenas | F7-T3 para el historial |

```text
F0 ─┬─▶ F1 ─┐
    └─▶ F2 ─┴─▶ F3 ─▶ F4 ─▶ F5 ─▶ F6 ─▶ F7
```

F1 y F2 corren en paralelo (superficies de archivos distintas: `live/` vs. `engine-v2/classification` + registro).

## Cambios al plan anterior (hardening)

| Antes | Ahora | Por qué |
|---|---|---|
| Reescritura del accounting | **Fix in-place**, un test RED por bug | Hay ~5.800 líneas con tests y regresión sobre las 533 tx |
| Migración de posiciones/locks como mecánica a investigar | **Aclarada**: ya la hiciste; se trata de **reconocer el protocolo nuevo** y enlazar historia con evidencia | Malentendido mío |
| B-4 (`includes("stake")`) como bug | **Hipótesis**: se reproduce con test antes de tocar | No encontré dónde se escribe `valueUsd` en eventos de stake |
| 8 fases | **6 fases** | Simplificación |
| Alcance solo Base | **F6 multichain y F7 bugs conocidos** (2026-12-07) | Aero es multichain; el plan no lo contemplaba |

## Hitos

| Hito | Contenido | Criterio de salida |
|---|---|---|
| M0 | F0 | Tx de Aero identificadas con evidencia; baseline versionada |
| M1 | F1 + F2 | Overview/Pools muestran valor actual y AERO pendiente correctos; tx de Aero clasificadas |
| M2 | F3 | Todos los totales concilian; bugs B-* cerrados con test |
| M3 | F4 + F5 | Todas las pantallas firmadas manualmente |
| M4 | F6 | Wallet completa en todas las cadenas; bridges conciliados |
| M5 | F7 | Bugs conocidos cerrados |

## Estrategia de entrega

- Una rama de feature; commits por unidad de trabajo (~400 líneas) con tests y docs junto al comportamiento.
- Unidades que tocan contratos que otros consumen (cambio de forma de respuesta de rutas) o código sin cobertura previa: commit propio y verificación independiente al cierre de F3.
- Push, PR y merge los decides vos.

## Riesgos transversales

| Riesgo | Mitigación |
|---|---|
| ABIs/direcciones de Aero distintos a lo esperado | F0 con tus tx reales y código verificado; registro versionado |
| Posiciones migradas sin enlace a su historia | `unresolved` visible; enlace solo con evidencia |
| Cambios de totales que ya conocés | Diferencial contra baseline: cada diferencia explicada por ID de bug |
| Spec "DB-only en request" | Enmienda acotada o snapshot por Trigger (F0-T3) |

## Qué NO cambia

Branding (`branding/`, `design-system/`, `docs/spec/the-cab-brand-spec.md`), pantallas (Landing, Overview, Pools, Deposits, Strategies, Rewards, Governance, Activity, Settings), autenticación, i18n (en/es), TanStack Query, Tamagui, y el pipeline Trigger/Postgres (Moralis se reemplaza por `HistorySource`/HyperSync).
