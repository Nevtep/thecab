# Informe: cálculos de The Cab vs CryptoRange

Fecha: 2026-12-06
Alcance: cómo cada herramienta obtiene datos y calcula valores de posiciones Aerodrome/Aero en Base, y qué hay que corregir en The Cab.
Fuentes: código de este repo (`apps/web/src/server/**`), docs existentes (`docs/informe-*.md`) y el repo `brugiafredo/cryptorange-web` (`core.js`, `capital.js`, `analysis.js`, `server.js`, README), leído el 2026-12-06.

> Nivel de certeza: lo marcado **[verificado]** se confirmó leyendo el código citado. Lo marcado **[hipótesis]** se deduce del código pero necesita reproducirse con un test contra datos reales antes de corregirlo. Lo marcado **[del repo]** viene de los informes previos del proyecto (`docs/informe-frontend-calculation-bugfix-plan.md`, `docs/informe-engine-v2-bugs-gaps.md`) y no se re-verificó aquí.

---

## 1. Diferencia de fondo: dos filosofías

| Aspecto | The Cab | CryptoRange |
|---|---|---|
| Modelo | **Contabilidad por flujos**: reconstruye cada transacción de la wallet, clasifica eventos, calcula costo base, recompensas cobradas, residuales | **Lectura de estado**: pregunta a la cadena "cuánto hay ahora" y "cuánto había al cierre de cada día" |
| Fuente de historial | Moralis (tx decodificadas) + ABIs de BaseScan/Sourcify + Alchemy (precios y RPC) | Solo RPC: `eth_call` (multicall3), `eth_getLogs` filtrado, `eth_call` a bloques viejos (archivo) |
| Precios | Alchemy Prices (actual e histórico), validación contra Moralis | Coinbase Exchange (ticker y velas diarias/horarias) |
| Procesamiento | Trigger.dev: colección → canonicalización → decode → clasificación → enriquecimiento → accounting → materializadores → lectura DB-only | Un `setInterval` en el servidor (1 min precios, 2 min posiciones, 30 min volatilidad, 6 h pools) + JSON en `/data` |
| Persistencia | ~70 tablas Postgres (Drizzle) | Un JSON por usuario |
| Qué responde bien | Historial completo, ciclo de vida, rewards cobrados, gobernanza, actividad | Valor actual, rango, AERO pendiente, capital diario, rendimiento por hora |
| Qué responde mal | Valor actual y APR (ver §4) | Costo base y PnL cuando el par no es estable; cobros históricos exactos; rebalanceos |

Conclusión: no son competidores directos. CryptoRange resuelve bien la **mitad "estado"** (y es mucho más simple); The Cab apunta a la **mitad "flujos"** (más ambiciosa) pero falla en la mitad "estado" que CryptoRange resuelve en pocas líneas.

---

## 2. Cómo calcula CryptoRange

Todo está en `core.js` y `capital.js`.

### 2.1 Descubrimiento de posiciones
- `nonfungiblePositionManager.balanceOf/tokenOfOwnerByIndex` para NFTs en la wallet.
- Para las **stakeadas**: `gauge.stakedValues(wallet)` (selector `0x4b937763`) pregunta directo a cada gauge qué tokenIds tiene la wallet. Los gauges salen de `factory.allPools(i)` → `pool.gauge()`.
- Resultado: enumeración **exacta y sin indexador**, incluidas posiciones creadas por zap que nunca pasaron por la wallet.

### 2.2 Valor de la posición (`loadPosition`)
1. `positions(tokenId)` → `token0, token1, tickSpacing, tickLower, tickUpper, liquidity`.
2. `factory.getPool(t0, t1, tickSpacing)` → pool; `slot0()` → `sqrtPriceX96`, `tick`.
3. Cantidades con la fórmula estándar de V3 (en doble precisión):
   - `sa = 1.0001^(tl/2)`, `sb = 1.0001^(tu/2)`, `c = clamp(sp, sa, sb)`
   - `amount0 = L·(sb − c)/(c·sb)`, `amount1 = L·(c − sa)`
4. USD: precio Coinbase de cada token; si falta uno, se deriva del otro con el precio del pool.
5. Recompensas pendientes de gauge: `earned(wallet)` (`0x008cc262`) o `earned(wallet, tokenId)` (`0x3e491d47`), valuadas con precio AERO.
6. `inRange = tick >= tickLower && tick < tickUpper`.

### 2.3 Métricas de rendimiento
- **Entrada** (`findEntry`): búsqueda binaria del bloque de mint con `ownerOf` en bloques viejos; lee depósitos (monto y `sqrtP` de cada aporte).
- **Precio de entrada ponderado**: `(Σ valor_en_token1 − Σ d1) / Σ d0`.
- **IL** = `(amount0·p + amount1) − (d0·p + d1)`, ambos al **mismo precio del pool** (esto corrige un error previo que ellos mismos documentan en el código).
- **PnL** = `valor + recompensas − valorEntrada`. **APR** = `recompensas / valorEntrada / días · 365`.
- **Capital diario** (`capital.js`): para cada día, bloque de cierre UTC, saldos de wallet + posiciones (en wallet y en gauge) + AERO sin cobrar, valuado con el cierre diario de Coinbase.
- **Guardia de volatilidad / APR de pool**: `rewardGrowthGlobalX128` (`0x57806ada`) del pool ahora vs. hace 24 h (dos `eth_call` en bloques distintos) → AERO por unidad de liquidez por segundo.

### 2.4 Debilidades (relevantes para no copiarlas)
1. **Usa Coinbase** (API externa) para todo precio. No es "sin APIs".
2. **Heurísticas de reparto**: `spread()` reparte las recompensas acumuladas **uniformemente por hora** entre dos lecturas, y valúa **al precio de AERO de ahora**. El resultado por hora es una estimación, no un dato. El propio README lo marca "estimado". Esto **viola** la regla de The Cab "no inventar heurísticas" (`AGENTS.md`).
3. **PnL mezcla unidades** cuando token1 no es estable: `entryValue = ev1 · u1now` valúa la entrada con el USD *actual* del token1. Su comentario lo admite ("si token1 es estable, es exacto"). Para pares WETH/cbBTC el PnL queda sesgado.
4. **Estimación de bloque por fecha** (`blockAt`): usa ritmo de bloques y dos correcciones; es aproximado (±unos bloques). Correcto para fotos diarias, no para contabilidad exacta. Se resuelve con búsqueda binaria sobre timestamps.
5. **No calcula comisiones no cobradas de posiciones sin stake** (ni `feeGrowthInside`). Solo posiciones con gauge generan AERO; el resto queda sin fees pendientes.
6. **Aritmética en `Number` (double)**: `Number(liquidity)` y potencias de 1.0001. Error relativo ~1e-15: irrelevante para display, no apto para contabilidad reconciliable.
7. **Cobros y aportes**: se detectan por Transfers de tokens conocidos en una ventana de logs de ≤50.000 bloques; "detectados o cargados a mano". No hay clasificación de eventos.
8. **Sin lectura de gobernanza** (veAERO, votos, bribes, rebase): fuera de alcance.
9. Direcciones de contratos **hardcodeadas** (`DEPLOYMENTS`) para Aerodrome v1 y Slipstream: tras la migración a Aero hay que revalidarlas.

---

## 3. Cómo calcula The Cab

### 3.1 Estado actual de posiciones (`protocol-positions/`)
- `readAerodromeManualPositions.ts`: enumera con `tokenOfOwnerByIndex`, `positions()`, `getPool`, `slot0` vía Alchemy RPC. Cantidades con la misma fórmula V3 en doble precisión (`computePositionAmounts`, líneas ~244–290). **Suma `tokensOwed0/1`** a las cantidades (correcto solo para fees ya "bajadas" al NFT; no incluye las acumuladas en el pool, ver §4 B-9).
- Precios: `getCurrentTokenPricesByAddress` (Alchemy) con fallback a `overview_price_points`.
- Posiciones **stakeadas**: no se enumeran con `gauge.stakedValues`; se "promueven" desde filas manuales cuando una reconstrucción del historial ya identificó el `tokenId` (`promoteReconstructedStakedRows`, `detectProtocolPositions.ts` ~215–275). Depende del historial para saber que una posición existe **[verificado]**.
- **AERO pendiente (`earned`) de gauges de Slipstream: no se lee on-chain.** Solo `readMellowStrategyPositions.ts` lee `earned` de estrategias. Una búsqueda de `earned|pendingReward|unclaimed` en `protocol-positions/` y `overview/` no devolvió nada más **[verificado]**.

### 3.2 Contabilidad histórica (Engine V2)
Pipeline: Moralis → `canonical_*` → clasificador cronológico → `domain_events` → `enrichment_needs` → accounting → materializadores → read models.
- `deposit-accounting.ts`: agrega eventos por `tokenId`/`depositId`.
- `strategy-accounting.ts`: acciones Mellow por `strategy_exposure_id` (sin heurística de pool+tiempo, conforme a spec).
- `reward-accounting.ts`, `governance-accounting.ts`, `cash-residual-accounting.ts` (residuales aún incompletos, ver OVR-2).
- `pool-accounting.ts`: suma por pool depósitos manuales + estrategias + rewards.
- Valor de cada evento: precio histórico Alchemy en la hora del tx (`pricing.worker.ts`), con comparación contra Moralis (`compareProviderPrices`, tolerancia 100 bps).
- Todo importe USD se maneja como **string decimal sumado con `Number`** (`addNumberString`, `addDecimal`), los raw como `BigInt` solo en shares.

### 3.3 Lo que The Cab hace mejor que CryptoRange
- Identidad explícita (`tokenId`, `strategy_exposure_id`, `chainId`) en lugar de ventanas de tiempo.
- Clasifica retiros, claims, bribes, locks, votos, rebase (gobernanza completa).
- Precio **al momento del evento** (histórico), no al de hoy.
- Marca cobertura parcial / irresuelta en vez de inventar.

---

## 4. Fixes necesarios en The Cab

Prioridad: **P0** = produce números incorrectos hoy; **P1** = incorrecto en casos frecuentes o bloquea la migración; **P2** = UX/consistencia.

### 4.1 Cálculo (P0)

| ID | Problema | Evidencia | Fix |
|---|---|---|---|
| B-1 | El valor actual del pool suma los valores de cierre de depósitos **ya cerrados** (`1,804,546.85 USD` en vez de ~valor del portafolio) | `pool-accounting.ts` suma `currentOrCloseValueUsd ?? openedValueUsd` de **todos** los depósitos; **[del repo]** POOL-3 | Valor actual = solo depósitos abiertos (leído on-chain) + estrategias activas + residuales abiertos. Capital entrado y retirado se persisten por separado. |
| B-2 | El valor de estrategia en el pool usa **costo depositado**, no valor actual | `pool-accounting.ts`: `pool.strategyValueUsd += strategy.depositedValueUsd` **[verificado]** | Usar valor actual de las shares (lectura on-chain del vault) y dejar `depositedValueUsd` como costo base. |
| B-3 | `currentOrCloseValueUsd` de un depósito abierto toma el valor del **último retiro** | `deposit-accounting.ts`: `existing.currentOrCloseValueUsd = valueUsd ?? ...` en eventos `withdraw/decrease/close` **[verificado]** | El valor actual de una posición abierta viene de la lectura on-chain (`positions` + `slot0`), nunca de un evento histórico. |
| B-4 | **Matching por subcadena** de `eventType`: `includes("stake")` coincide también con `manual_gauge_unstake`; `includes("deposit")` coincide con `manual_pool_deposit_router`; `includes("withdraw")` marca **cerrado** aun siendo retiro parcial | `deposit-accounting.ts` líneas del bloque `if (event.eventType.includes(...))`; nombres de evento en `classification/*.ts` **[verificado el patrón; impacto depende de si esos eventos traen `valueUsd`: **[hipótesis]**]** | Reemplazar por un mapa explícito `eventType → efecto contable` (tabla cerrada, test exhaustivo que falla si hay un tipo sin mapear). Stake/unstake de gauge **no** son entrada/salida de capital. Retiro parcial ≠ cierre: cierra solo si `liquidity_after == 0`. |
| B-5 | Aritmética monetaria en `Number` con strings | `addNumberString`, `addDecimal` | Usar `bigint` en unidades mínimas por token y convertir a USD solo en el borde de display (o una librería decimal). Fase 3 (F3-T8). |
| B-6 | Sin lectura on-chain del AERO pendiente de gauges Slipstream | grep §3.1 **[verificado]** | `gauge.earned(wallet, tokenId)` en multicall (CryptoRange ya lo hace). |
| B-7 | Posiciones stakeadas dependen del historial para existir | §3.1 **[verificado]** | Enumerar con `gauge.stakedValues(wallet)` sobre los gauges del registro de pools. |
| B-8 | Residuales y rebalanceos no resueltos: retiro → swap → redepósito se ve como caída (OVR-2) | **[del repo]** | Residuales atribuidos por pool y token según la spec de producto §2.7–§2.8; sin ventanas de tiempo. |
| B-9 | Fees no cobradas de posiciones **sin stake** no se calculan | `tokensOwed` solo cubre fees ya "poked"; falta `feeGrowthInside` (pool.ticks + feeGrowthGlobal) **[hipótesis: confirmar con una posición real sin stake]** | Calcular `feeGrowthInside` como Uniswap V3 y sumar a `tokensOwed`. Validar contra `collect` simulado (`eth_call`). |
| B-10 | Precio de valor actual (Alchemy) y precio histórico (Alchemy) con proveedores y fallbacks distintos → saltos entre "valor hoy" y "valor al evento" | `getCurrentTokenPricesByAddress` + `overview_price_points` fallback | Se mantiene Alchemy para ambos; lo que se corrige es no mezclar "valor actual" (lectura en vivo) con "valor al evento" (histórico) y rotular la fuente en cada cifra. |

### 4.2 Métricas derivadas (P0/P1)

| ID | Problema | Fix |
|---|---|---|
| B-11 | APR de pool/depósito/estrategia `null` o implausible (POOL-4, DEP-4, DEP-7, STRAT-5) | `APR = retorno_total / capital_expuesto / días_invertidos · 365`, con **capital medio ponderado por tiempo** y `investedDays` calculado al materializar. Si cobertura ≠ full, mostrar el motivo, no el número. |
| B-12 | `Claimed Rewards` = `Total Return` en estrategias (STRAT-4) | Retorno total = claimed + pendiente + Δvalor, campos separados. |
| B-13 | Retorno acumulado con picos irreales (REW-5) | Denominador = capital expuesto en cada instante, no el actual. |
| B-14 | IL y efecto precio no existen (spec "Future V3 Accounting") | Calcular como CryptoRange **pero** con valores de entrada en USD **históricos** de ambos tokens (no el USD actual de token1). Descomponer: `ΔValor = fees/rewards + IL + efecto precio`. |
| B-15 | WETH dentro del LP "no disponible" (OVR-1) | Valorar por **dirección de token** desde el servidor, no por símbolo desde el front. |
| B-16 | KPIs filtrados por tabla en vez de globales (STRAT-3, REW-7) | KPIs de pantalla = totales globales; filtros solo afectan filas. |

### 4.3 Datos (P1)
| ID | Problema | Fix |
|---|---|---|
| B-17 | El historial wallet-centric no ve NFT recibidos por transferencia (p. ej. lock `113464`, BUG-EV2-002) | Ya existe `lock-identity-backfill`; verificar que cubra los NFT y locks de Aero (F2). |
| B-18 | Direcciones y ABIs de Aerodrome/Slipstream/VotingEscrow cambian con Aero | F0/F2: registro versionado por `protocolVersion`, verificado con tus tx y código en Basescan; historial de Aerodrome conservado. |

### 4.4 UI/pantallas (P2) — del repo
Ya relevados en `docs/informe-frontend-calculation-bugfix-plan.md`: POOL-1..11, DEP-1..8, STRAT-1..8, REW-1..7, GOV-1..8, ACT-1..11, OVR-1..3. La Fase 4 los integra; **no se duplican aquí**.

---

## 5. Qué adoptar de CryptoRange y qué no

**Adoptar**
- Enumeración de stakeadas con `gauge.stakedValues`.
- `earned` on-chain para AERO pendiente.
- Lectura de estado a bloque histórico (`eth_call` con `blockTag`) para valuaciones puntuales (sin heurística).
- `rewardGrowthGlobalX128` a dos bloques para APR de pool.
- Multicall3 con chunks y reintentos.
- Corrección de IL "ambos al mismo precio del pool".

**No adoptar**
- `spread()` (reparto uniforme de rewards por hora) y valuación de rewards al precio de hoy.
- `blockAt` por ritmo de bloques.
- Precios Coinbase.
- PnL con USD actual de token1 para valorar la entrada.
- Detección de aportes/retiros por ventanas de Transfers + carga manual.
- Aritmética en doble para contabilidad.
- Persistencia en JSON local.

---

## 6. Riesgo que no se puede ocultar

- **Aero cambió el protocolo** (Aerodrome y Velodrome se fusionaron el 2026-10-21/22 según [The Block](https://theblock.co/news/defi/2026-10-21-aerodrome-velodrome-merge-aero-421514) y [KuCoin](https://www.kucoin.com/blog/aerodrome-and-velodrome-merge-into-aero)); el AERO legacy se convierte 1:1 según [Kraken](https://support.kraken.com/articles/aero-migration). Los activos ya fueron migrados por el usuario: lo pendiente es que la app **reconozca las transacciones y contratos del protocolo nuevo** y enlace identidades solo con evidencia. No encontré documentación oficial de Aero, así que la fuente son las tx reales y el código verificado (gate de la Fase 0).
- Las direcciones de Slipstream difieren entre fuentes secundarias (factory, router, NPM). Verificar siempre en [aerodrome.finance/security](https://aerodrome.finance/security) y on-chain.

## 7. Cierre en fase 5: test que fija cada bug

Un test en verde fija la regla; no reemplaza la verificación en tres vías ni la firma manual. El commit es el que introdujo el test citado.

| ID | Commit | Test |
| --- | --- | --- |
| B-1 | e2b4116 | `pools/poolsSummary.test.ts` |
| B-2 | 3eb1009 | `materializers/dataview-materializers.test.ts` |
| B-3 | c926339 | `accounting/aero-position-closure.test.ts` |
| B-4 | f2bb47b | `trigger/tasks/engine-v2-aero-end-to-end.test.ts` |
| B-5 | — | `accounting/money.test.ts` |
| B-6 | a011a8b | `protocol-positions/detectProtocolPositions.test.ts` |
| B-7 | adf54f7 | `live/positions.test.ts` |
| B-8 | 844ad26 | `analysis/sourceOfFundsWaterfall.test.ts` |
| B-9 | 8c753dc | `live/positions.test.ts` |
| B-10 | b783401 | `prices/closest-price.test.ts` |
| B-11 | 747b599 | `pools/poolReturn.test.ts` |
| B-12 | 3eb1009 | `materializers/dataview-materializers.test.ts` |
| B-13 | c2ab2a3 | `rewards/rewards.service.test.ts` |
| B-14 | 31c451a | `live/overlay.pools.test.ts` |
| B-15 | c22d083 | `overview/capitalAllocation.utils.test.ts` |
| B-16 | 3eb1009 | `strategies/strategies.closed.test.ts, rewards/rewards.service.test.ts` |
| B-17 | 485d506 | `analysis/resolve-transferred-share-contents.test.ts` |
| B-18 | 29e53db | `protocols/aero/abiRegistry.test.ts` |
