# Decisión de arquitectura

Fecha: 2026-12-06

## Decisiones

1. **Se mantiene el pipeline actual** (con la fuente de historial reemplazada: Moralis se elimina por completo, ver [07](07-spike-fuente-de-historial.md)): `HistorySource` (HyperSync) → canonicalización → clasificación → enriquecimiento → accounting → read models en Postgres, orquestado por Trigger. No se reemplaza nada de eso: el problema no está ahí, está en el accounting y en la falta de lectura del estado actual.
2. **Se arregla el accounting in-place**, bug por bug, con un test que falla antes del fix y pasa después.
3. **Se agrega lectura en vivo solo para el estado actual**: valor de la posición, rango, AERO pendiente, fees pendientes y estado de locks. Es lo que hoy está mal o falta.
4. **Los precios siguen con el proveedor actual** (Alchemy). No se introduce un oráculo on-chain.
5. **Se soporta Aero y se conserva el historial de Aerodrome** con una versión de protocolo por evento (ver abajo).

## Qué significa "migrar a Aero" aquí

No se migran activos: eso ya lo hiciste en Aero. Se trata de que **la app entienda el protocolo nuevo**:

- Leer los contratos vigentes de Aero (posiciones, gauges, locks, estrategias).
- Reconocer y clasificar las **transacciones propias del protocolo nuevo**.
- Que el historial anterior (Aerodrome) siga viéndose y calculándose bien.
- Que una posición o lock que cambió de identidad al pasar a Aero se **enlace con su historia anterior solo si hay evidencia on-chain**; si no, queda `unresolved` (regla de `AGENTS.md`).

### ¿Se puede mantener el historial de Aerodrome? Sí

Cada evento lleva `protocolVersion` (`aerodrome` | `aero`) y el registro de contratos guarda las dos familias con su rango de bloques de vigencia. El clasificador despacha por dirección de contrato + versión. Los eventos ya indexados no se reescriben: siguen siendo válidos con su versión original. Lo único nuevo es el enlace de continuidad (ver F3).

### Transacciones a identificar (a completar con tus tx reales en F0)

Esta tabla es una **lista de qué buscar**, no de qué existe: los contratos, funciones y eventos concretos salen de las tx que me pases y del código verificado en Basescan, nunca de suposiciones.

| Categoría | Qué hay que identificar | Efecto contable esperado |
|---|---|---|
| Migración de token | Conversión AERO/VELO legacy → AERO (evento/tx del contrato de migración) | Neutral en capital; cambio de token, sin P&L |
| Migración de posición LP | Cierre/retiro en Aerodrome + alta en Aero (misma tx o enlazadas por evidencia) | **Traslado** de capital, no retiro + depósito nuevo; costo base se hereda solo con evidencia |
| Migración de lock | Lock Aerodrome → lock Aero (¿mismo `tokenId` o nuevo?) | Continuidad de lock; no es creación nueva si hay evidencia |
| LP Aero | mint, increase, decrease, collect, burn en el NPM vigente | Igual que hoy, con direcciones nuevas |
| Gauge Aero | stake, unstake, claim de emisiones | Stake/unstake = cambio de custodia (no capital); claim = reward |
| Gobernanza Aero | create/increase/extend lock, vote, poke, claim de bribes/fees/rebase, depositManaged | Igual que hoy, con direcciones nuevas |
| Swaps y router | Swaps del router de Aero asociados a rebalanceos | Evidencia para residuales/rebalanceo |
| Estrategias | Mellow u otras, si siguen vigentes | Por `strategy_exposure_id` |

## Lectura en vivo: alcance y costo

- **Qué se lee**: `positions`, `slot0`, fees pendientes (`feeGrowthInside`), `earned` de gauges, `stakedValues` para enumerar posiciones stakeadas, estado de locks. Un multicall por tramo; caché de servidor de 15–60 s.
- **Qué NO se lee en vivo**: historial, costo base, rewards cobrados. Eso sigue saliendo del pipeline.
- **Lectura en vivo (decisión del usuario, 2026-12-06)**: las pantallas de estado actual leen en vivo, sin el desfase de un snapshot. Esto **sí requiere enmendar de forma acotada** `AGENTS.md` y `specs/016` (hoy dicen DB-only en rutas de request), y esa enmienda es del dueño del spec: queda aprobada por esta decisión, limitada a *estado actual* (valor, rango, AERO pendiente, locks). El historial y la contabilidad siguen DB-only.
- **Fuente del vivo**: RPC directo con Alchemy (multicall: `positions`, `slot0`, `earned`, saldos). Moralis **no** es la fuente: su API de wallet da saldos y NFTs, pero no entrega `earned` de gauges ni la matemática de rango de Slipstream; su endpoint de posiciones DeFi no está verificado para Aero (se comprueba en F0-T3, es barato). Para no pegarle al RPC en cada request: caché en Redis (Upstash, ya está) de 30–60 s por dirección y bloque, y degradar al último valor de DB con su edad si el RPC falla.
- **Análisis automático al login**: si el último análisis completo tiene más de 24 h, disparar un análisis `incremental`. Hoy ya existen el modo `incremental`, `POST /api/analysis/start` y el estado `stale` (`ANALYSIS_STATUS_STALE_DAYS`, 7 por defecto); lo que falta es el gatillo en el login y bajar el umbral a 1 día (F1-T6).

## Riesgos y cómo se cierran

| Riesgo | Cierre |
|---|---|
| Direcciones/ABIs de Aero no verificados | F0 con tus tx y Basescan verificado |
| Posición migrada sin enlace a su historia | `unresolved` visible; enlace solo con evidencia |
| El valor on-chain (live) no coincide con el contable | Conciliación F4-T8: se muestra la diferencia explicada |
| Costo RPC de lecturas en vivo | Caché corto y deduplicación; medir en F6 |
