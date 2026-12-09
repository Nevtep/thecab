# Contratos y transacciones de Aero (F0-T1, primera pasada)

Fecha: 2026-12-06
Wallet de referencia: `0xB4cD…7a10` (la dirección completa se guarda en los fixtures de F0-T4).
Fuente: Blockscout (Base) leído el 2026-12-06: 385 tx desde 2026-07-09, decodificación de inputs y logs de las tx citadas.

> **Estado de la evidencia.** Todo lo de este documento está leído de tx reales decodificadas por Blockscout. **Falta** verificar el código fuente de cada contrato en Basescan y contrastar con documentación oficial de Aero (F0-T2). Lo que no está en una tx está marcado "sin evidencia". No se infiere nada por nombre.
> No pude confirmar si esta wallet es la misma de las 533 tx de los fixtures del repo (la dirección no aparece en el repo).

---

## 1. Línea de tiempo de la wallet

| Período | Qué hace | Contratos |
|---|---|---|
| 2026-07-09 → 2026-10-15 (Aerodrome) | `mint` en NPM, `deposit`/`withdraw` en gauges CL, `getReward`, `vote`, estrategias Mellow (`getRewards`, `withdraw`), swaps por **UniversalRouter**, LP v2 (Router `addLiquidity`/`removeLiquidity`, Gauge `deposit`) | NPM y gauges de Aerodrome, Voter, Mellow |
| 2026-10-15 20:36–20:47 | Sale de las estrategias Mellow (3 `withdraw`), mint de posiciones nuevas, retira LP v2 USDC/AERO, vota y reclama | Mellow, NPM, Router v2 |
| **2026-10-22 17:06–17:20 (migración)** | `reset`, `claimBribes`, `claim` (rebase), migración de lock, de AERO y de LP | `AerodromeMigration`, `LpMigrator` (§3) |
| 2026-10-22 17:24 → hoy (Aero) | 121 tx `execute` del **Metarouter**, 114 `approve` previos, `claimEmissions` en gauges, `setApprovalForAll` a gauges y VotingEscrow | Metarouter, NPM nuevo, gauges nuevos |

Conteo post-migración (tx desde 2026-10-22 17:06): 121 `Metarouter.execute`, 48 `approve` WETH, 43 `approve` cbBTC, 23 `approve` USDC, 5 `approve` token, 5 `NPM.multicall` (3 fallidas), 3 `claimEmissions`, 5 `setApprovalForAll`.

## 2. Contratos observados

| Rol | Dirección | Versión | Evidencia |
|---|---|---|---|
| AERO legacy | `0x940181a94a35a4569e4529a3cdfb74e38fd98631` | Aerodrome | Transfer en `depositLiquid` |
| **AERO nuevo** | `0x3f5bF3EdAc59d650D8fDf9657a71F2f904A3a4Ee` | Aero | Transfer en `depositLiquid` y `claimEmissions` |
| xAERO (token recibo de emisiones) | `0x6CdDa0E730744DC6fF67654B35350Adad05EceE7` | Aero | mint y burn en cada `claimEmissions` |
| Receptor intermedio de xAERO | `0x8C37F30F3c8fd48bEddb14086fa5148291D422C3` | Aero | recibe y quema xAERO; paso intermedio, no es de la wallet |
| VotingEscrow legacy | `0xeBf418Fe2512e7E6bd9b87a8F0f294aCDC67e6B4` | Aerodrome | eventos `Deposit`, `Merge`; coincide con el del repo (`informe-engine-v2-bugs-gaps.md`) |
| **VotingEscrow nuevo** ("sAERO") | `0xBF7977E1521e9a3032bf7243Ee4712f311f13915` | Aero | `Deposit` con `unstakeTime`; `setApprovalForAll` desde la wallet |
| **AerodromeMigration** | `0x22a2F7340a3fB4C7C389D91eE954766B12476721` | migración | `depositVeNFT`, `depositLiquid`, eventos `VeNFTMigrated`, `LiquidMigrated` |
| **LpMigrator** | `0x293Ba185d875B5c562B552082cfef630dab57baD` | migración | `migrateSlipstreamToSlipstream`, evento `MigratedSlipstreamToSliptream` |
| NPM legacy (AERO-CL-POS) | `0x827922686190790b37229fd06084350E74485b72` | Aerodrome | `DecreaseLiquidity`, `Collect`, burn del NFT |
| **NPM nuevo (AERO-CL)** | `0x4857DB576eE0e45F10525eC59527BfD10beeC60b` | Aero | `IncreaseLiquidity` y mint del NFT nuevo |
| **Metarouter** | `0x0fEf9e88A7b76BCDBF451780C6774FE32965Ee98` | Aero | `execute(bytes _commands, bytes[] _inputs, uint256 _deadline)`, evento `BatchExecuted` |
| Gauges CL nuevos | `0x14018f5AFaeCA44BB49d5036267d836723B57c91`, `0x4262b2d1415345b98E656a56c2f12cDBb1118539`, `0x46a9dCa72D78366571bE583aa69C1DC16E6889fB`, `0x74a30B3357121a822aDB91A539F4B11b5fb7cb3F` | Aero | Blockscout los marca `CLGauge`; `claimEmissions(address,address,uint256[])`, `setApprovalForAll` |
| Gauge V2 nuevo | `0xd424BA8ca9d4E278753DE76651a0095451e65cD1` | Aero | Blockscout lo marca `V2Gauge`; `claimEmissions(address,address)` |
| Pool CL legacy (WETH/USDC, tick −198700/−198000) | `0xb2cc224c1c9feE385f8ad6a55b4d94E92359DC59` | Aerodrome | `Burn`, `Collect` |
| Router previo | UniversalRouter | Aerodrome | 8 `execute` hasta 2026-09-22 |
| Destinatario no identificado | `0x9Beb95ccED809C0667bbb6577EE4066aC5cC1156` | Aero | recibe AERO en cada `claimEmissions` en cantidad distinta a la de la wallet. **Sin evidencia de su rol; no atribuir a la wallet.** |

Pools básicos (verificados en Sourcify, leídos el 2026-12-07 en Base):
- `FactoryRegistry` `0x7b2a2c12dc5ea2a31455952a05031c3e4bb28f3e` (`FACTORY_REGISTRY()` del LeafVoter); primer bloque con código: 52688310.
- `VolatilePoolFactory` `0x8e6a9fcd1d638cc760ffba397605fe3355de76d2` y `StablePoolFactory` `0x78589e876edcebdce72ee3436ab3c9ad3a7cef2d`; la tercera factory de destino del registro es `CLFactory` `0x9cb220581b91b0c83223012fe69688b92ad07a76`.
- Factories previas a la migración, según `factory()` de los pools de la wallet (leído el 2026-12-08): CL `0x5e7bb104d84c7cb9b682aac2f3d509f5f406809a` (incluye el pool legacy `0xb2cc224c…`) y básicos `0x420dd381b31aef6683db6b902084cb0ffece40da`. Sirven para distinguir en pantalla pools con el mismo par y fee.
- Los pools básicos no tienen `stable()` ni `tickSpacing()`; `POOL_TYPE()` devuelve `V2_VOLATILE` o `V2_STABLE`.
- La implementación del gauge V2 (`0xbce3a68f9c22d18ddfff308eb77ce32c31853b03`) no está verificada; su bytecode contiene `deposit(uint256)`, `withdraw(uint256)`, `claimEmissions(address,address)` y `stakingToken()`.

Pendiente: `0x5b14d6D1…` (`setApprovalForAll` 2026-10-24), `0x784E539F…` (pool que recibe el mint en el Metarouter) y el `Voter`/`RewardsDistributor` de Aero (no hubo `vote` posterior a la migración en las 385 tx).

---

## 3. Tx de migración (2026-10-22), decodificadas

Todas son de la wallet; se listan en orden.

### 3.1 Preparación en el protocolo legacy
| Hora | Hash | Función | Efecto |
|---|---|---|---|
| 17:06 | `0x43c2febe…` | `Voter.reset` | Limpia votos del lock |
| 17:07 | `0x360992d5…` | `Voter.claimBribes` | Reclama bribes legacy |
| 17:08 | `0xc2c28935…` | `RewardsDistributor.claim` | Reclama rebase legacy |

### 3.2 Lock: `AerodromeMigration.depositVeNFT` — `0xa6664b6d…` (17:09)
- Entrada: `_tokenId = 110971`, `_recipient = wallet`.
- Logs: `Transfer` del veNFT 110971 de la wallet a `0x0`; `Merge(_from=110971, _to=132032, _amountFrom=12742.7377…e18)` en el VotingEscrow legacy; en el **VotingEscrow nuevo** `Deposit(tokenId=10137, value=12742.7377…e18, unstakeTime=1909353600)`; `Transfer` del NFT **sAERO #10137** a la wallet; evento `VeNFTMigrated(_v2TokenId=110971, _amount, _out, _permanent=false, _liquid=false)`.
- **Lectura**: el lock **cambia de contrato y de `tokenId`** (110971 → 10137), mismo monto. El evento `VeNFTMigrated` trae el `tokenId` viejo; el **nuevo** sale del `Deposit` y el `Transfer` del VotingEscrow nuevo **en la misma tx**. Esa tx es la evidencia del enlace.
- Efecto contable esperado: traslado de lock (no creación de lock nuevo, no retiro). Costo base y rewards del lock 110971 se heredan por este enlace.

### 3.3 AERO líquido: `AerodromeMigration.depositLiquid` — `0x6ac5c603…` (17:10)
- `_amount = 41172.5567…e18` AERO legacy → `_out` igual en AERO nuevo (`LiquidMigrated(_amountIn == _out)`). El legacy queda en el VotingEscrow legacy (`Deposit` de un veNFT de la migración `132032`).
- **Lectura**: conversión 1:1 de token, sin P&L. Coincide con lo que reporta [Kraken](https://support.kraken.com/articles/aero-migration).
- Efecto contable: cambio de token neutral; el costo base del AERO legacy pasa al nuevo.

### 3.4 LP: `LpMigrator.migrateSlipstreamToSlipstream` — `0x4f9f08ec…` (17:20)
- `fromParams`: NPM legacy `0x8279…485b72` y tokenId; `toParams`: NPM nuevo `0x4857…C60b`.
- En una sola tx:
  1. NPM legacy: `DecreaseLiquidity(tokenId=78321973, amount0=15.1152682 WETH, amount1=9458.399658 USDC)`.
  2. `Collect` a favor del migrador: `15.2697561 WETH` y `9821.726785 USDC` (**incluye fees acumuladas**: Collect − Decrease = `0.1544880 WETH` y `363.327127 USDC`).
  3. NFT legacy 78321973 **quemado**.
  4. NPM nuevo: `IncreaseLiquidity(tokenId=62671, amount0=15.1073850 WETH, amount1=9274.366100 USDC, ticks −198700/−198000)`; NFT **62671** minteado a la wallet.
  5. Devuelve a la wallet `0.1623711 WETH` y `547.360685 USDC` (lo no depositado).
  6. Evento `MigratedSlipstreamToSliptream(sender, fromTokenId=78321973, toTokenId=62671)`.
- **Lectura**: el enlace viejo→nuevo es **explícito en un evento** del propio contrato. Mismos ticks, mismo par. El `tokenId` y el NPM cambian.
- Efecto contable esperado, sin heurísticas:
  - capital que sale: `DecreaseLiquidity` (lo depositado), valuado en el bloque de la tx;
  - **fees cobradas: `Collect − Decrease`** (ingreso, no capital);
  - capital que entra: `IncreaseLiquidity` del NPM nuevo, heredando el costo base;
  - devolución a la wallet: residual (token y monto exactos), no ingreso ni pérdida.
- Atención: hoy el accounting trata un `Collect` completo como un solo valor; aquí hay que **separar** principal de fees.

### 3.5 Fallos y aprobaciones intermedias
- `NPM.multicall` 17:14, 17:15 ok; 17:17, 17:18, 17:19 con `error` (3 fallidas). Una tx fallida no produce efecto contable (ya existe `ACT-3`). Hay que confirmar con logs qué hicieron las dos que pasaron (probablemente `decreaseLiquidity`/`collect` previos al migrador).
- `approve` NPM (17:13, 17:19) y `approve` AERO/VotingEscrow: neutrales.

---

## 4. Operación normal de Aero (post-migración)

### 4.1 Metarouter (`execute`)
- 121 tx. Firma tipo "router de comandos": `_commands` es un `bytes` con un código por comando y `_inputs` un `bytes` por comando. Es la forma de Universal Router, pero **no asumo la tabla de comandos**: hay que sacarla del código verificado.
- Casos observados:
  - `_commands = 0x24` (`0xdb5f7301…`, 2026-10-22 17:25): **mint de posición** en el NPM nuevo (NFT AERO-CL #63039 a la wallet) con USDC y cbBTC; resto de USDC devuelto a la wallet. Log `BatchExecuted`.
  - `_commands = 0x00` (`0x36096207…`, 2026-12-06 16:10): **swap en dos pools** (AERO → WETH → USDC), sin NFT.
- Consecuencia: **no se puede clasificar por selector** de la función de la wallet (`execute` es siempre igual). La clasificación debe apoyarse en **los logs** (`Mint`/`IncreaseLiquidity`/`DecreaseLiquidity`/`Swap`/`Transfer`) y en la decodificación de `_commands`/`_inputs` con la tabla oficial. Es el cambio de clasificador más grande.
- Tx a identificar con el Metarouter (a completar con tus tx): mint, increase, decrease, collect, swap simple, swap multi-pool, stake en gauge, combinaciones en un solo batch.

### 4.2 Emisiones: `claimEmissions`
- CLGauge: `claimEmissions(address, address, uint256[])`; V2Gauge: `claimEmissions(address, address)`.
- Patrón en **todas** las tx observadas (`0xac13a4ff…`, `0x71531d24…`, `0x0ab498d1…`, `0x1dfbaf99…`, `0x26420338…`):
  1. `xAERO` minteado a `0x8C37F3…` y quemado en la misma tx (paso intermedio);
  2. `AERO` nuevo minteado **a la wallet** por el mismo monto;
  3. `AERO` nuevo minteado a `0x9Beb95…` por **otro** monto (en los dos claims reales guardados como fixture es exactamente 1/20 del de la wallet);
  4. eventos `EmissionsClaimed`, `Minter:Minted`, `LeafVoter:Redeemed`, `LeafVoter:EmissionsMinted`.
- **Regla contable propuesta (a validar contigo)**: el reward de la wallet es el **AERO recibido por la wallet**; el xAERO se ignora como paso intermedio; lo recibido por `0x9Beb95…` **no** es de la wallet y no se contabiliza. `0x9Beb95…` es el contrato verificado *Splitter* (Q3).
- El AERO se emite al reclamar (`Minter:Minted`): el valor pendiente (`earned`) sigue siendo la fuente para "AERO sin cobrar" (F1).

### 4.3 Aprobaciones y custodia
- `setApprovalForAll` a gauges CL y al VotingEscrow nuevo: neutral. Es la autorización del NFT para stake/gestión; **no** es el stake.
- `0x09902477` en gauges `0x14018f…` y `0x4262b2…` (3 tx: 2026-10-28, 2026-11-03 ×2): **resuelto en F2**: es el selector de `claimEmissions(address,address,uint256[])`; no es stake ni unstake.

---

## 5. Qué implica para el plan

1. **Los eventos de migración sí traen el enlace**: `VeNFTMigrated`, `LiquidMigrated`, `MigratedSlipstreamToSliptream`. F2-T3 puede enlazar con evidencia explícita y no necesita ninguna heurística para esta wallet.
2. **`tokenId` y contrato cambian** en lock y LP: la identidad del depósito es `chainId:NPM:tokenId`, así que el nuevo NFT es otra entidad enlazada por `migrated_from`.
3. **Clasificación por logs, no por selector**, para el Metarouter.
4. **Separar principal y fees** dentro de `Collect` (migración y operación normal).
5. **Nuevas clases de evento**: `lock_migrated`, `liquid_migrated`, `lp_migrated`, y `reward_claim` con xAERO intermedio.
6. **Dos AERO**: el legacy `0x9401…` y el nuevo `0x3f5b…` deben tratarse como el mismo activo económico solo a partir de `LiquidMigrated` (1:1); el precio histórico anterior al 2026-10-22 se pide por el token legacy.
7. **Historial Aerodrome intacto**: lo anterior al 2026-10-22 17:06 usa los contratos legacy y la lógica actual.

## 6. Preguntas abiertas (bloquean F2)

| # | Pregunta | Cómo se cierra |
|---|---|---|
| Q1 | ~~¿Qué es `0x09902477` en los gauges CL nuevos?~~ **Resuelta**: `claimEmissions(address,address,uint256[])` | — |
| Q2 | ~~Tabla de comandos del Metarouter~~ **Resuelta**: tomada del código verificado (`protocols/aero/metarouterCommands.ts`). Falta contrastarla con logs reales de mint y swap | — |
| Q3 | ~~Rol de `0x9Beb95…`~~ **Resuelta**: contrato verificado *Splitter* (parte del equipo de las emisiones). Se confirma la regla: solo cuenta el AERO recibido por la wallet del usuario | — |
| Q4 | ¿Los votos y bribes de Aero se hacen en el mismo `Voter`? (no hay `vote` post-migración en esta wallet) | Otra wallet o la UI de Aero |
| Q5 | ¿Las estrategias Mellow siguen vigentes en Aero? (la wallet las retiró el 2026-10-15) | Docs/UI de Aero |
| Q6 | Semántica del lock nuevo: `unstakeTime` y `depositType` | ABI del VotingEscrow nuevo |
| Q7 | ~~¿Esta wallet es la de las 533 tx de los fixtures?~~ **Resuelta**: el fixture de Moralis (534 tx) es de la wallet **vieja** `0x0eCD…0954`, solo Aerodrome | — |

## 7. Wallet anterior y cadena de fondos (2026-07-09)

- `0x0eCD939b…0954` (wallet vieja, solo Aerodrome): 700 tx, 2026-02-22 → 2026-07-09. Últimas: `claimBribes`, `reset`, `transferFrom` del lock 110971 (veNFT) y transfers de WETH, USDC y AERO.
- **No envió a la wallet nueva directamente.** Todo fue a `0x053f6E8bd20Efa40247d23C933A3651CbD5AaD1D` (EOA, 03:40–03:49): el veNFT 110971, WETH, USDC, AERO y 0.0642 ETH (03:49).
- `0x053f…` fondeó a `0xB4cDced6…` con su primera tx (2026-07-09 04:50). `0x053f…` siguió activa (claims, `transferFrom` de VotingEscrow el 2026-07-19) y recibió ETH de `0xB4Cd97…` (05:54), una dirección **parecida pero distinta** de la nueva; verificar con el usuario (riesgo de dirección imitada).
- Consecuencia: la cuenta real pasó por **tres direcciones** (vieja → intermedia → nueva). El usuario recuerda haber creado la intermedia y fondeado con ETH para fees, así que **un fondeo de gas no es evidencia de propiedad ni de capital**. Si algún día se hace seguimiento entre direcciones, la evidencia sería *por qué direcciones pasaron los NFT* (custodia del lock 110971 y de los NFT de LP), no quién pagó el gas.
- **Fuera del plan actual** (decisión del usuario, 2026-12-06): cuentas multi-dirección y backtrace quedan como funcionalidad opcional futura. Este plan analiza una dirección a la vez.
- `0xB4Cd97…` (similar a la nueva): el usuario no puede confirmarla sin ver la dirección completa; queda sin vincular. Dirección completa en Blockscout: tx de las 05:54 del 2026-07-09 hacia `0x053f…`.
- Uso como fixture: la wallet vieja es la referencia **solo Aerodrome** para F2-T4.

## 8. Selectores y contratos sin clasificar hoy (escaneo de 3 wallets, 1212 tx)

Fuente: Blockscout (`method`/`raw_input`) sobre la wallet nueva, la vieja y la intermedia. El registro de ABIs del repo (`docs/api-research/abis/base-8453/`) tiene 21 contratos **legacy**; ninguno de los de abajo marcados "Aero" está.

| Selector | Contrato | Qué parece | Estado en el repo | Veces |
|---|---|---|---|---|
| `0x3593564c` `execute(bytes,bytes[],uint256)` | Metarouter `0x0fEf9e88…` | Router de comandos (swap `0x00`, mint `0x24`, …) | Selector conocido solo del router legacy (`0x24856bc3`); **tabla de comandos sin verificar (Q2)** | 121 (wallet nueva) |
| `0x09902477` `claimEmissions` | CLGauges nuevos `0x14018f5A…`, `0x4262b2d1…` | Reclamo de emisiones vía xAERO | **No está** | 3 |
| `0x8ed86282` `claimEmissions` | V2Gauge `0xd424BA8c…` | Reclamo en gauge V2 | **No está** | 2 |
| `0xc0ddab40` `depositVeNFT` | AerodromeMigration | Migración de lock | **No está** | 1 |
| `0x781ba9b8` `depositLiquid` | AerodromeMigration | Migración de AERO 1:1 | **No está** | 1 |
| `0x0553db0c` `migrateSlipstreamToSlipstream` | LpMigrator | Migración de LP | **No está** | 1 |
| `0xa22cb465` `setApprovalForAll` | NPM nuevo, VotingEscrow nuevo, 4 gauges (`0x14018f5A…`, `0x4262b2d1…`, `0x46a9dCa7…`, `0x74a30B33…`) y `0x5b14d6D1…` | Aprobación de NFT; `0x5b14d6D1…` no identificado | Estándar; sin clase "approval" para NFT de Aero | 8 |
| `0x5f575529` | `0x9dDA6Ef3…` (**no verificado**), wallet vieja 2026-07-05 | Posible swap/agregador (4byte: `swap(string,address,uint256,bytes)`) | **No está; contrato sin ABI** | 1 |

Ya cubiertos (legacy, con ABI en el repo): `0xb6b55f25`/`0x2e1a7d4d`/`0x1c4b774b` (gauges CL legacy `deposit`/`withdraw`/`getReward`), `0xfed9fbb0`/`0x79ee54f7`/`0x4422a8dd` (estrategias Mellow `mint`/`getRewards`/`withdraw`), `0xd294f093` (`claimFees`), `0x7ac09bf7`, `0x7715ee75`, `0x310bd74b`, `0x379607f5` (Voter/RewardsDistributor), `0xac9650d8` y `0xb5007d1f` (NPM legacy `multicall`/`mint`), `0x095ea7b3`, `0xa9059cbb`.

**Hallazgo**: después de la migración la wallet nueva casi solo usa Metarouter (121 `execute`), `claimEmissions` y aprobaciones. No hay `deposit`/`withdraw`/`mint` directos a NPM o gauges; el stake y el mint ocurren **dentro** del `execute`. Las interacciones directas post-migración (lo que hacía CryptoRange) no aparecen en esta wallet, así que no hay tx real para probarlas hasta conseguir una wallet que las use.

### Cómo cerrar la identificación (F2-T0)
1. Pedir ABIs verificados a Basescan/Blockscout para cada contrato nuevo (NPM, VotingEscrow, 4 CLGauge, V2Gauge, Splitter, xAERO, Migration, LpMigrator, Metarouter) y guardarlos en el registro del repo.
2. Para el Metarouter y cualquier contrato sin ABI: leer el código fuente verificado y, si no está verificado, decompilar bytecode (p. ej. Dedaub/Heimdall) **solo para generar la tabla de comandos**; luego validarla contra las tx reales por logs (cada comando debe explicar los `Transfer`/`Deposit`/`Collect` observados).
3. Repositorios públicos de Aero (contratos Slipstream/Metarouter) como fuente primaria de la tabla de comandos y de los eventos.
4. Salida: tabla `(contrato, selector|comando) → clase de evento`, con la tx de evidencia, y test por fila. Lo que no se pueda explicar queda `unresolved`.

Hallazgo F0-T2 (Blockscout `is_verified`): Metarouter, NPM nuevo, VotingEscrow nuevo, AERO nuevo, AerodromeMigration y LpMigrator tienen **código verificado**. Los cuatro CLGauge nuevos (`0x14018f5A…57c91`, `0x4262b2d1…8539`, `0x46a9dCa7…89fB`, `0x74a30B33…cb3F`), el V2Gauge `0xd424BA8c…5cD1` y `0x5b14d6D1…f8B5` **no están verificados**: requieren Heimdall en F2-T0 y quedan fuera del registro hasta probar su rol.

Actualización F2 (2026-12-07): los ABIs verificados se obtuvieron de Sourcify. Los gauges con un `claimEmissions` observado (`0x14018f5A…`, `0x4262b2d1…`, `0xd424BA8c…`) entraron al registro con rol `gauge`, sin ABI y marcados como no verificados. `0x46a9dCa7…`, `0x74a30B33…` y `0x5b14d6D1…` (solo `setApprovalForAll`) siguen fuera.

Logs reales del Metarouter (2026-12-07): mint `0x15572693…` y `0x200ba44f…`, swap `0x36096207…`, retiro `0x53bd1521…`. El unstake paga las emisiones pendientes en la misma tx sin comando `CLAIM_GAUGE_REWARDS`, y el gauge registra `EmissionsClaimed` con el `tokenId`. Los gauges `0x46a9dCa7…` y `0x74a30B33…` quedan registrados (no verificados).

Actualización (2026-12-07): la wallet **sí** hace interacciones directas después de la migración (retiro directo en gauge `0xd2d92c11…`, `multicall` en el NPM `0xa5321bd4…`, llamada directa a un pool básico `0x214cd827…`). `0x5b14d6D1…` es un CLGauge (no verificado), identificado por sus logs y registrado.

Actualización (2026-12-07, S13): los gauges, el pool básico y las factories de pools ya no se listan a mano. Todo pool y gauge Aero sale de los logs del `FactoryRegistry` (ver `fases/fase-2-soporte-protocolo-aero.md`); las direcciones de esta sección quedan como evidencia histórica.

Actualización (2026-12-09, fase 5): la lectura en vivo descubre posiciones con LpSugar (Aero `0x082965f28c1aF8c7e236F8A8909596B01D8C6e72`, Aerodrome `0x69dD9db6d8f8E7d83887A704f447b1a584b599A1`). Los pools básicos de Aero solo tienen `claimFees(address)` (y `claimFees(address,address)`): la forma sin argumentos revierte.
