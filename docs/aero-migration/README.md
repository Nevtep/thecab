# The Cab sobre Aero: índice

Fecha: 2026-12-06 · Estado: propuesta pendiente de aprobación

| # | Documento | Contenido |
|---|---|---|
| 01 | [Informe de cálculos: The Cab vs CryptoRange](01-informe-calculos-the-cab-vs-cryptorange.md) | Cómo calcula cada uno, bugs B-1…B-19 con evidencia, qué adoptar y qué no |
| 02 | [Decisión de arquitectura](02-decision-estado-actual-en-vivo.md) | Qué se mantiene, qué se agrega, qué significa "migrar a Aero", tx a identificar |
| 03 | [Plan maestro](03-plan-maestro.md) | Fases, dependencias, hitos, cambios por hardening |
| — | [Contratos y tx de Aero (evidencia de la wallet de referencia)](contratos-y-tx-aero.md) | Tx de migración decodificadas, contratos nuevos, patrón Metarouter y `claimEmissions`, preguntas abiertas |
| F0 | [Descubrimiento Aero y línea base](fases/fase-0-descubrimiento-y-linea-base.md) | Tx y contratos de Aero con evidencia, baseline, spec acotada |
| F1 | [Lectura on-chain del estado actual](fases/fase-1-lectura-onchain-estado-actual.md) | Valor, rango, AERO pendiente, locks, estrategias en vivo |
| F2 | [Soporte del protocolo Aero en el pipeline](fases/fase-2-soporte-protocolo-aero.md) | Clasificación de tx nuevas, historial Aerodrome, continuidad |
| F3 | [Contabilidad correcta](fases/fase-3-contabilidad-correcta.md) | **Crítico primero**: una sola tabla de precios. Fixes in-place con test RED→GREEN |
| F4 | [Pantallas y marca](fases/fase-4-pantallas-y-marca.md) | Todas las pantallas, bugs de UI, copy Aero |
| F5 | [Verificación y cierre](fases/fase-5-verificacion-y-cierre.md) | Conciliación en tres vías, firma manual |
| F6 | [Multichain](fases/fase-6-multichain.md) | Todas las cadenas de Aero, bridges como traspaso interno |
| F7 | [Bugs conocidos](fases/fase-7-bugs-conocidos.md) | Pools básicos y locks en Overview y movimientos de tokens fuera de Aero |
| F8 | [Rebalanceo de posiciones](fases/fase-8-rebalanceo.md) | Rebalancear una posición concentrada en una sola transacción del Metarouter, con el rango elegido en un gráfico |

Los bugs de UI por pantalla (POOL-*, DEP-*, STRAT-*, REW-*, GOV-*, ACT-*, OVR-*) están en [`../informe-frontend-calculation-bugfix-plan.md`](../informe-frontend-calculation-bugfix-plan.md) y se integran en la Fase 4.

## Anexos
- [05 · Chequeo de acceso (devops)](05-devops-y-acceso.md)
- [06 · Decisiones pendientes](06-decisiones-pendientes.md)
- [07 · Decisiones delegadas y guía de prueba](07-decisiones-delegadas.md)
- [07 · Spike: fuente de historial sin Moralis](07-spike-fuente-de-historial.md)
