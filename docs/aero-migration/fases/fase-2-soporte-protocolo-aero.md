# Fase 2: Soporte del protocolo Aero en el pipeline

**Objetivo**: que el pipeline existente clasifique y contabilice las transacciones de Aero, conserve el historial de Aerodrome y enlace identidades entre ambos solo con evidencia.
**Depende de**: F0 (tx y contratos identificados). Corre en paralelo con F1.
**Ubicación**: `engine-v2/abi-registry`, `engine-v2/classification`, `engine-v2/enrichment` y el registro de F0-T2. **Sin cambiar** colección ni orquestación.

## Tareas

### F2-T0 Fuente de ABIs y tabla de comandos
- Orden de herramientas: (1) código fuente verificado en Basescan/Blockscout; (2) si no está verificado, decompilación **local** con Heimdall-rs (no envía nada a terceros); (3) `tools.deth.net/tx-decoder` solo para contrastar tx puntuales (hashes públicos).
- Ver [`contratos-y-tx-aero.md` §8](../contratos-y-tx-aero.md): ABIs verificados al registro, código/decompilación solo para la tabla de comandos del Metarouter, validación contra tx reales por logs. Bloquea F2-T1…T6.

### F2-T1 Registro de ABIs y selectores para Aero
- Cargar los ABIs verificados en F0-T1 al `abi-registry` (DB-first, ya existente) con `protocolVersion` y rango de bloques. Regenerar el índice de selectores/eventos (`selector-event-index.ts`).
- **Tests**: decodificación de las tx de F0-T1 (input + logs) sin ABIs descargados en runtime para esos contratos.

### F2-T2 Clasificación por versión
- `classifyBaseTransaction` y clasificadores de gobernanza/depósito/estrategia despachan por `(dirección, protocolVersion)`. Los tipos de evento de Aero reutilizan la taxonomía existente (`manual_position_created`, `manual_gauge_stake`, `governance_lock_created`…) y añaden solo los que F0 demuestre nuevos (p. ej. `*_migration`).
- Cada `DomainEvent` guarda `protocolVersion` en metadata y evidencia.
- **Tests**: fixtures de F0-T1 (una por categoría de la tabla de [02-decision](../02-decision-estado-actual-en-vivo.md)); regresión del clasificador actual sobre las 533 tx **sin cambios** para eventos de Aerodrome.

### F2-T3 Eventos de migración y continuidad
- Para cada categoría de migración, definir con la evidencia de F0 qué enlaza lo anterior con lo nuevo (misma tx, mismo `tokenId`, evento explícito del contrato).
- Con evidencia: crear vínculo `entity_link` `migrated_from` entre la identidad vieja y la nueva; el accounting trata el cambio como **traslado** (hereda costo base y rewards históricos).
- Sin evidencia: la entidad nueva queda con cobertura `partial` y motivo `migration_link_unresolved`, visible en pantalla. No se enlaza por pool + ventana de tiempo.
- **Tests**: LP migrada con evidencia; lock con el mismo `tokenId`; migración sin evidencia (queda `unresolved`); token AERO legacy → AERO.

### F2-T4 Historial de Aerodrome
- Verificar que los eventos con `protocolVersion = aerodrome` se calculan y muestran igual que hoy; las pantallas rotulan "Aerodrome (legacy)" donde corresponda (copy en F4).
- **Tests**: baseline de F0-T4 sin diferencias en entidades que nunca migraron.

### F2-T5 Enriquecimiento para Aero
- Workers de pool/token/lock-state/estrategia usan el registro versionado (no direcciones fijas de Aerodrome).
- **Tests**: workers con direcciones de ambas versiones.

### F2-T6 Interacciones directas (NPM y gauges) además del Metarouter
- En alcance desde 2026-12-07 (decisión del usuario): la wallet analizada opera directo y se perdían rewards y retiros.
- Motivo: CryptoRange rebalancea llamando directo a NPM/gauges; la wallet vieja también (`0xb6b55f25`, `0x2e1a7d4d`, `0x1c4b774b`) y la nueva (`0x09902477`). Sin esto, esas tx quedan `unresolved`.
- Alcance: ABIs verificados de NPM y gauges nuevos y legacy en el registro; índice de selectores `(contrato, selector) → clase`; NPM `multicall` se decodifica por sus subllamadas; gauge `deposit`/`withdraw`/`getReward`/`claimEmissions`; el efecto contable sale de los logs, igual que el Metarouter.
- Costo estimado (orden de magnitud, no compromiso): selectores directos 2–3 días (el pipeline ya clasifica por ABI para Aerodrome); `multicall` anidado 1–2 días; tests 1–2 días. Total ≈ 4–7 días, **sin contar F2-T0**. Aviso: ninguna de las wallets conocidas hace interacciones directas post-migración, así que los tests de las directas de Aero requieren una wallet que las use (o tx de CryptoRange); las directas legacy sí tienen tx reales.
- Regla: selector desconocido ⇒ `unresolved`, nunca adivinado.
- **Tests**: una tx real por selector, ambas versiones; comparar contra el resultado on-chain.

## Criterios de aceptación
- [ ] Todas las tx de F0-T1 se clasifican con su categoría y versión. *Parcial: claims, migraciones y Metarouter (mint, swap, retiro) probados con logs reales; increase, pools básicos y Relay solo con transacciones sintéticas.*
- [x] Historial de Aerodrome idéntico a la baseline salvo diferencias explicadas por un bug (ID). *Las 534 tx: solo se agrega `protocolVersion`; contabilidad y filas sin cambios.*
- [x] Ningún enlace de migración sin evidencia.

## Riesgos
| Riesgo | Mitigación |
|---|---|
| La migración no deja un vínculo on-chain claro | Queda `unresolved`; se te presenta el caso para decidir si hay una regla aceptable |
| Cambiar un clasificador rompe Aerodrome | Regresión de las 533 tx como compuerta de cada commit |

## Pendientes registrados (2026-12-07)
- [ ] Autopilot: recompensas reclamables (`Relay.claimable(wallet, token)` sobre `rewardTokens()`), delegación y clasificación de los movimientos (`Rebalance` del escrow sAERO, depósitos y retiros del Relay).
- [x] `accountManualDeposits` identifica depósitos conocidos solo por `tokenId`; debe incluir el position manager antes de contabilizar el NPM nuevo.
- [ ] Pools básicos/volátiles de Aero.
- [x] Previo a la fase (fix aparte, resuelto en el PR #3): un análisis en cola no vence nunca y bloquea los siguientes (`findActiveAnalysisRun` sin límite de antigüedad).
- [ ] Votos por pool en Aero: viven en el LeafVoter de cada cadena (en Base `0x382409fa…`), sin ABI cargada; el Voter raíz solo expone la asignación por cadena.

## Resultado de la fase (2026-12-07)

Pendientes que siguen abiertos:
- Fixtures reales del Metarouter: hay mint, swap y retiro; faltan add/remove de pools básicos y depósitos en Relay.
- Autopilot: los Relays son una foto de 9 direcciones; el estado en vivo (`relayRewards`, `delegateTokenId`, votos por gauge) todavía no lo consume ninguna pantalla.
- LeafVoter: hay votos por gauge, falta el vínculo gauge → pool; los votos no se clasifican en el historial.
- sAERO `createStake`, `increaseStakeAmount`, `increaseStakingPeriod` y `delegate` quedan sin clasificar.
- `claimEmissions` se reconoce en gauges registrados y en gauges básicos verificados on-chain; sin evidencia de stake propio el reward queda sin dueño y no suma.
- Locks: `engine_v2_managed_lock_links` y los items de claims de gobernanza no guardan el escrow (requiere cambio de esquema).
- Aero: una posición solo se cierra por burn o retiro total; sin la apertura en el historial queda `unknown` (se muestra como abierta, cobertura parcial). Aerodrome sigue cerrando ante un decrease parcial (lo cubre F3, B-4).
- Las filas de depósito no suman fees en `totalRewardsUsd` y los totales de pool sí (comportamiento previo; requiere decisión).
- Para la dirección que migra: el capital y los rewards pasan a la posición nueva, así que el pool anterior muestra capital 0 y retorno vacío.

F2-T6 (2026-12-07): interacciones directas implementadas. Con tx real: retiro en gauge, `multicall` del NPM y `claimFees` del pool volátil AERO/USDC; el resto de los selectores, sintético. Límites:
- Mint o increase pagados en ETH nativo quedan parciales (sin probar).
- Pre-existente (Aerodrome): 9 retiros de gauge del fixture envían AERO que no se cuenta como reward.

Pools básicos verificados on-chain (2026-12-07, S13):
- Evidencia: `FactoryRegistry` del LeafVoter (`targetToFactory`, `gaugeToTarget`), factories verificadas `VolatilePoolFactory` y `StablePoolFactory` (`isPool`), `POOL_TYPE()` y `stakingToken()`. Se resuelve en el worker; nunca en requests.
- Stake, unstake, claim del gauge V2 y `claimFees` pertenecen al episodio abierto del depósito básico de la wallet; sin episodio abierto quedan sin dueño (`basic_deposit_not_open`).
- Con tx real: dos adds, claim del gauge y `claimFees` del pool AERO/USDC. Stake y unstake directos, pools estables y el resto de los pools: sintético.
- Límites:
  - Un depósito básico Aero se cierra solo cuando las shares quemadas alcanzan a las minteadas. Si se retira más de lo que muestra el historial o falta una cantidad, queda `unknown` (cobertura parcial, `position_remaining_liquidity_unknown`; las filas lo muestran como abierto). Los eventos guardados sin `poolShareAmountRaw` requieren reclasificación.
  - Las shares que entran o salen de la wallet por transferencia, o un add que no se pudo clasificar, no se cuentan: el saldo puede no reflejar la tenencia real.
  - Un unstake por Metarouter que paga emisiones sin comando de claim queda `gauge_claim_source_unresolved`.
  - Un contrato que el registro no reconoce se lee como cualquier contrato desconocido (enviarle shares figura como salida).
  - Si falla una lectura de verificación, la clasificación falla sin guardar nada y Trigger reintenta (5 intentos). Si todos fallan, la corrida no avanza; como en cualquier fallo de clasificación, una corrida incremental posterior no vuelve a leer esas páginas (sin probar contra un worker).
  - Los needs de definición de pool ya marcados sin resolver no se reintentan solos (sin probar contra una base).
  - El estado en vivo de posiciones básicas queda para F5-T7.

Datos y verificación (al cierre del PR):
- Las filas ya guardadas no se limpian solas: los eventos Aero previos requieren reclasificación y las tablas contables `engine_v2_*` solo agregan filas.
- No se probó contra una base ni un worker de Trigger.dev, y no se corrió el build del bundle.
- Pre-existente (Aerodrome): quedan lotes residuales de NFTs de posición y los rewards sin precio figuran como `full`.
