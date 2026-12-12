# Fase 6: Multichain

**Objetivo**: que The Cab trate la wallet como una sola a través de todas las cadenas que soporta Aero.
**Depende de**: F5. **Estado**: agregada el 2026-12-07; en curso (PR de F6-T1..T4 y patas de Ethereum de F6-T5, 2026-12-11).

## Por qué se agrega

La diferencia principal entre Aero y Aerodrome es que Aero es multichain. El análisis de la migración se limitó a Base (`specs/017-aero-protocol-support/spec.md`) y este plan no la contemplaba. La spec de producto ya pedía una arquitectura `chain-aware` para este paso (`docs/spec/the-cab-product-technical-spec.md`, "Future Aero multi-chain compatibility").

## Regla de producto

Un bridge es un bridge: mueve saldo **dentro de la wallet**, de una cadena a otra. No es una salida ni un ingreso de capital.

En Aero el destinatario es la misma wallet en la otra cadena: la pantalla de trade unifica swaps y bridges como "MetaSwaps"; se elige token y cadena de origen y de destino, y la aplicación resuelve si es un swap o un bridge.

## Tareas

### F6-T1 Cadenas soportadas por Aero
- Obtener la lista y los contratos por cadena de fuentes oficiales y verificarlos on-chain. Sin lista escrita de memoria.
- Verificar qué cubren la fuente de historial (HyperSync), el RPC y la fuente de precios en cada una.

### F6-T2 Alcance en las specs
- Actualizar el alcance "on Base" de `specs/017-aero-protocol-support/` y revisar las specs que limitan la conciencia de cadena a la persistencia (`specs/010-deposits-lifecycle/`).

### F6-T3 Catálogo e historial por cadena
- Configuración de cadenas en un solo lugar; catálogo de pools y gauges, historial, clasificación y contabilidad por `chainId`.

### F6-T4 Posiciones y locks en todas las cadenas
- Listar las posiciones y los locks de la wallet en cada cadena soportada, indicando la cadena.
- Si una cadena no responde, mostrarla como no disponible, sin ocultar el resto.

### F6-T5 Bridges
- Decodificar el comando de bridge del Metarouter (`BRIDGE_TOKEN`): token, cantidad, cadena de destino y destinatario.
- Registrar la salida en origen y la entrada en destino como un traspaso interno, enlazadas con evidencia de la transacción o del protocolo de mensajería. Nada de emparejar por monto y cercanía en el tiempo.
- Comprobar el destinatario final: la propia wallet, directa o a través de su cuenta interchain verificada. Si no lo es, no se trata como traspaso interno. Si falta la entrada, queda visible como pendiente o sin resolver.
- Contabilizar el resto de la transacción (por ejemplo, el swap del mismo lote).

## Evidencia de partida

Tx en Base `0x9caa2ab4c874d6b27d36c96e7a32e0718ae7983b6a8dd9e5ad4621774870fd23` (2026-11-12): swap de 0,54 cbBTC (más 0,000176 ETH) a unos 38.543 USDC y `BRIDGE_TOKEN`, por el Metarouter. Hoy no se contabiliza ningún movimiento, así que el cbBTC sigue figurando en el saldo. Decodificado: el destinatario es la propia wallet y el dominio de destino es `1` (en la numeración de Hyperlane, Ethereum; el contrato de bridge informa `localDomain` 8453 en Base). La entrada en Ethereum está confirmada (ver la secuencia).

### La secuencia completa (verificada el 2026-12-07, todo del 2026-11-12)

El primer bridge se hizo por error. Así se deshizo:

| # | Cadena | Tx | Qué pasa | Firmada por la wallet |
|---|---|---|---|---|
| 1 | Base | `0x9caa2ab4…0fd23` | 0,54 cbBTC → USDC y bridge a Ethereum | Sí |
| 2 | Ethereum | `0xb57410e979f88ec23ac9863834bbfe6ebb2e76d35fb4aef8e4c1cc857c81b89f` | Llegan 38.537,44 USDC a la wallet | No |
| 3 | Ethereum | `0x8fed945ac246700ca8f10dfb73ef96adfc4e73942eae7128a7e289f365d5af32` | Salen 39.392,35 USDC (incluye unos 855 que ya estaban en Ethereum) con `EXECUTE_CROSS_CHAIN`, `FUND_ERC20` y `BRIDGE_TOKEN`; comisión 5,91 | Sí |
| 4 | Base | `0x53128ae5fef5a871d2b176aedf91bf963d46e21d3cd011fa8416c4142d136520` | 39.386,44 USDC llegan a `0x80904b15…aed6`, que **no** es la wallet | No |
| 5 | Base | `0x033e5883f31ffcc5a96fea440097d256268608a41df28ec4ee691c56efa0fb65` | Esa dirección cambia el USDC por 0,5510206 cbBTC, entregados a la wallet | No |
| 6 | Base | `0x7f0c8c185361b58177c082eba766bf9004fe9a97c054be09bf283682630a7f5f` | Swap de 0,5532035 cbBTC por 39.491,71 USDC | Sí |

### Lo que implica

- Un MetaSwap entre cadenas puede pasar por una dirección intermedia: el `BRIDGE_TOKEN` del paso 3 lleva destinatario cero y los fondos llegan a un contrato intermedio antes de volver a la wallet. Es una cuenta interchain de Hyperlane: en la tx 3, `RemoteCallDispatched` muestra como `owner` al Metarouter y como `salt` la dirección de la wallet.
- Las entradas (pasos 2 y 5) llegan en transacciones que la wallet no firmó. No deben contar como capital nuevo.
- Los extremos se enlazan por el mensaje entre cadenas, no por monto ni horario.

### Cómo se enlazan (verificado)

La tx 3 emite tres mensajes de Hyperlane hacia Base, cada uno con su `messageId` (`DispatchId` en origen, `ProcessId` en destino).

| `messageId` | Entregado en | Contenido |
|---|---|---|
| `0x9f7c8301…1968` | tx 4 | El USDC, con destinatario la cuenta interchain (`SentTransferRemote`) |
| `0x91c02de7…3308` | tx 5 | La llamada que hace el swap; la cuenta interchain emite el mismo compromiso `0x2b8fbe8e…a73b` enviado en la tx 3 |
| `0x8251e711…a6b3` | no buscada | Pendiente de identificar |

### Impacto contable observado (2026-12-10)

En la base local, con el motor v2 (`engine_v2_cash_flows`, wallet de referencia en Base):

| Tx | Lo que registra hoy | Lo que corresponde |
|---|---|---|
| 1 (`0x9caa2ab4…0fd23`) | `unresolved`, sin token ni valor (`swap_quantities_unresolved`, `metarouter_unresolved_commands`, `missing_asset_movements`) | Swap de cbBTC a USDC y salida del bridge hacia Ethereum, como traspaso interno |
| 5 (`0x033e5883…fb65`) | `cash_in` del cbBTC recibido (`third_party_transaction`) | Entrada del bridge de regreso, como traspaso interno: no suma capital aportado |

La salida no se contabiliza y la vuelta cuenta como aporte. El capital aportado queda inflado por el valor del cbBTC que vuelve, y toda métrica de rentabilidad que lo use sale peor de lo que es. En el análisis de rentabilidad de la wallet de referencia, ese aporte fantasma alcanzó para invertir la comparación contra holdear: con el error, la estrategia parecía rendir menos que holdear; sin él, rinde más.

Para cerrar F6-T5 hay que verificar que el `cash_in` de la tx 5 desaparezca y que la tx 1 deje de quedar `unresolved`.

### Estado de F6-T5 en Base (2026-12-10)

Hecho en la rama `aero/fase-6-bridges` (`odd/tasks/aero-fase-6-bridges.md`):

- `BRIDGE_TOKEN` se lee del log `SentTransferRemote` del warp route, que da dominio, destinatario y monto enviado. Si el destinatario es la wallet, el evento es `bridge_transfer_out`; si es otro, `cash_out_bridge_transfer`. Sin ese log, el lote queda `unresolved`. El swap del mismo lote se contabiliza aparte.
- La entrada se reconoce cuando la cuenta interchain de la wallet participa en la transacción. La dirección se deriva sin consultas: CREATE2 del router ICA de Base, con origen y router remoto tomados del log `Process` del Mailbox, el Metarouter como `owner` y la wallet como `salt`. Para la tx 5 da exactamente `0x80904b15…aed6`. El evento es `bridge_transfer_in`.
- La contabilidad los registra como `bridge_out` y `bridge_in`: no son capital aportado ni retirado.
- `EXECUTE_CROSS_CHAIN` y `REDEEM` siguen sin soporte (`unresolved`).

Queda pendiente:

- Las patas de Ethereum (tx 2 y 3) entran con el historial por cadena (F6-T3).

Verificado con el re-análisis real (2026-12-11, base local): la tx 1 queda como swap y `bridge_transfer_out`, completos; la tx 5 queda como `bridge_transfer_in`. La wallet de referencia pasa de 19 a 18 entradas de capital y no le queda ningún flujo `unresolved`.

## F6-T1: cadenas de Aero, verificadas (2026-12-11)

### Fuentes

| Id | Fuente |
|---|---|
| A1 | Docs de Aero, sección "Contract addresses": https://app.aero.xyz/docs/security/ (la tabla de referencia; el dominio oficial es aero.xyz) |
| A2 | Sitio de Aero: https://aero.xyz/llms-full.txt ("Supported chains: Base, Ethereum, Robinhood, ARC, OP Mainnet, Arbitrum, Ink, Elysium") |
| A3 | Repo `dromos-labs/metadex-public` (commit `2ce1816b20`), `deployment-addresses/{root,leaf,pools,metarouter}-<cadena>.json` |
| A4 | Repo `dromos-labs/metadex-slipstream-public` (commit `f99f209591`), `deployment-addresses/cl-<cadena>.json` y `cllitelaunch-arc.json` |
| H1 | Registro de Hyperlane, `hyperlane-xyz/hyperlane-registry` (commit `f71b7ff34c`), `chains/<cadena>/{metadata,addresses}.yaml` |
| E1 | Envio, redes de HyperSync: https://docs.envio.dev/docs/HyperSync/hypersync-supported-networks |
| P1 | Alchemy, cadenas soportadas: https://www.alchemy.com/docs/reference/node-supported-chains |
| P2 | Alchemy, funciones por cadena (incluye "Prices API"): https://www.alchemy.com/docs/reference/feature-support-by-chain |
| C1 | Circle, direcciones de USDC: https://developers.circle.com/stablecoins/usdc-contract-addresses |

La lista sale de la cadena misma: `chains()` del Voter raíz de Base (`0x49d7…31e6`) devuelve `[8453, 10, 1, 42161, 57073, 4663, 5042, 99901]`, las mismas ocho de A2. Leído el 2026-12-11 en `mainnet.base.org`.

### Contratos

Iguales en las ocho cadenas (A1, A3, A4; `eth_getCode` no vacío en las ocho):

| Contrato | Dirección | Bytecode |
|---|---|---|
| LeafVoter | `0x382409fad8503fbcdbb27a4211551fa03e884078` | 16985 bytes |
| NonfungiblePositionManager CL (`symbol()` = "AERO-CL") | `0x4857db576ee0e45f10525ec59527bfd10beec60b` | 24516 bytes |
| Metarouter | `0x0fef9e88a7b76bcdbf451780c6774fe32965ee98` | 22172 bytes |
| VolatilePoolFactory | `0x8e6a9fcd1d638cc760ffba397605fe3355de76d2` | 11002 bytes |
| StablePoolFactory | `0x78589e876edcebdce72ee3436ab3c9ad3a7cef2d` | 11002 bytes |

Solo en Base (cadena raíz): el token AERO (`0x3f5b…a4ee`), el VotingEscrow (sAERO, `0xbf79…3915`) y el Voter raíz. En las otras siete, `eth_getCode` de esas tres direcciones da 0 bytes. **Los locks existen solo en Base.** En las cadenas hoja la recompensa es xAERO, un token por cadena.

Distintos por cadena (A1, A3, A4). En cada fila se comprobó que `NPM.factory()` devuelve el CLFactory de la fila, que `CLFactory.voter()` y `FactoryRegistry.leafVoter()` devuelven el LeafVoter, que `LeafVoter.FACTORY_REGISTRY()` devuelve el FactoryRegistry, que `LeafVoter.RECEIPT_TOKEN()` devuelve el xAERO y que `FactoryRegistry.metaRouters()` devuelve `[Metarouter]`:

| chainId | Cadena | FactoryRegistry | Primer bloque | CLFactory | xAERO | RPC público usado |
|---|---|---|---|---|---|---|
| 8453 | Base | `0x7b2a2c12dc5ea2a31455952a05031c3e4bb28f3e` | 52688310 (código) | `0x9cb220581b91b0c83223012fe69688b92ad07a76` | `0x6cdda0e730744dc6ff67654b35350adad05ecee7` | mainnet.base.org |
| 10 | OP Mainnet | `0xb6f9705a631cc1c0e8570ffde48882c95e2df408` | 158285166 (código) | `0xfeab42d90055db3a0616249f76b6002d72266778` | `0xbdeaea5205d16f34cb40038052d91235d87b4c54` | mainnet.optimism.io |
| 1 | Ethereum | `0xdd1705e23762f4d6e44d8c31bd8ea80c54612239` | 26206275 (código y primer log) | `0xf4fd2e6c5b60c5b365cd1b96dd6245e6d60414c2` | `0x9e148c5716b5aadcfd3b71ceae9ee7a9e22c29e2` | eth.drpc.org |
| 42161 | Arbitrum | `0x9e635b2c689fc52201df7ef1c9fa607c2f58f666` | 515435147 (primer log) | `0x88a60ee77392577c355c0acb2a8d476d5a4ec03a` | `0x436a085b2751cb87db270ffa66f8d698f87bec82` | arb1.arbitrum.io/rpc |
| 57073 | Ink | `0xdd1705e23762f4d6e44d8c31bd8ea80c54612239` | 58673478 (código) | `0x7660bf2adefc687c22906112ca323d60a00358cf` | `0x9e148c5716b5aadcfd3b71ceae9ee7a9e22c29e2` | rpc-qnd.inkonchain.com |
| 4663 | Robinhood | `0xdd1705e23762f4d6e44d8c31bd8ea80c54612239` | 90246303 (primer log) | `0xc63d7338c178e805c544b8f897066bd3bbcbe136` | `0x9e148c5716b5aadcfd3b71ceae9ee7a9e22c29e2` | rpc.mainnet.chain.robinhood.com |
| 5042 | Arc | `0xce44907dc45d3bfa3f5f6035b0e6e8b22d780a42` | 20964868 (código) | `0x7f83235643181e440433400a027618cd50879751` | `0x20077cc0d5e385a0fe9c91bbc7dc744f51559307` | rpc.mainnet.arc.io |
| 99901 | Elysium | `0xdd1705e23762f4d6e44d8c31bd8ea80c54612239` | 1944910 (código) | `0xefd7a089d3057f05189b05f74ffcf30610c42891` | `0x9e148c5716b5aadcfd3b71ceae9ee7a9e22c29e2` | rpc-elysium-mainnet.t.conduit.xyz |

"Primer bloque" es desde dónde se lee el catálogo de pools y gauges: el primer bloque con código (búsqueda binaria de `eth_getCode`) o, donde el RPC público no guarda estado histórico (Arbitrum, Robinhood), el primer log del contrato según HyperSync. En Ethereum coinciden los dos.

Arc conserva además el despliegue previo "Aero Lite" (A3 `arclitelaunch-arc.json`, A4 `cllitelaunch-arc.json`): NPM `0xc84bb45d43cd25d02b83b4c085eaa4e08da8f473` (`factory()` = CLFactory Lite `0xb89df768af2cfe637ceb352c587fe8edaf491d03`). Una posición de Arc puede estar en cualquiera de los dos NPM.

### Cobertura de proveedores por cadena

| chainId | HyperSync (E1) | Alchemy RPC (P1, P2) | Alchemy Prices API (P2) | Hyperlane: dominio, Mailbox, router ICA v3 (H1) | Nativo (H1) |
|---|---|---|---|---|---|
| 8453 | base.hypersync.xyz | base-mainnet | sí | 8453, `0xea87…4f1d`, `0x0ca1…58c4` | ETH |
| 10 | optimism.hypersync.xyz | opt-mainnet | sí | 10, `0xd4c1…c80d`, `0x735d…68a9` | ETH |
| 1 | eth.hypersync.xyz | eth-mainnet | sí | 1, `0xc005…d239`, `0xd61f…30ea` | ETH |
| 42161 | arbitrum.hypersync.xyz | arb-mainnet | sí | 42161, `0x979c…abb9`, `0xa0f6…1c3c` | ETH |
| 57073 | ink.hypersync.xyz | ink-mainnet | **no** | 57073, `0x7f50…7b39`, `0x94d7…ecab` | ETH |
| 4663 | robinhood.hypersync.xyz | robinhood-mainnet | sí | 4663, `0x3a86…aa7`, `0x7b05…8710` | ETH |
| 5042 | arc.hypersync.xyz | arc-mainnet | sí | 5042, `0x7f50…7b39`, `0x68ee…6929` | USDC |
| 99901 | elysium.hypersync.xyz | elysium-mainnet (P2 sí; P1 no la lista) | sí según P2 | 99901, `0x7f50…7b39`, `0x632b…8bf9` | HYPE |

### Huecos y contradicciones

- Elysium no está en A3 ni en A4: sus direcciones salen solo de A1, y su chainId de H1 y de `eth_chainId`. On-chain cuadran.
- `registerleafchains-base.json` de A3 no lista Arc ni Elysium; `chains()` on-chain y A1 sí.
- Ink no tiene Alchemy Prices API: sus valores quedan sin precio (visible, no inventado).
- Alchemy se contradice sobre Elysium: si su RPC no responde, la cadena se muestra no disponible.
- Una misma dirección puede tener roles distintos en cadenas distintas; todo rol se identifica por `chainId` + dirección.
- El descubrimiento de posiciones en gauges usa Sugar, que solo está registrado en Base (A1 no lista Sugar en ninguna cadena). En las cadenas hoja se listan las posiciones que tiene la wallet; las que están en gauges quedan como no enumeradas (`staked_enumeration_unavailable`), visibles.

## Estado al 2026-12-11

- F6-T1 y F6-T2: hechas (sección de arriba y specs 017 FR-013..FR-015, 010 actualizada).
- F6-T3: la configuración de cadenas vive solo en `apps/web/src/chains/chains.ts`; registro de contratos, host de HyperSync, URL de Alchemy, Hyperlane, ABIs y enlaces al explorador la leen por `chainId`.
- F6-T4: `GET /api/wallet/chains` y la sección "Posiciones y locks por cadena" de Overview listan cada cadena con su estado (en vivo, últimos valores, no disponible) y el total de la wallet suma las cadenas con total conocido, marcado parcial si falta alguna.
- F6-T5, patas de Ethereum: tx 2 es `bridge_transfer_in` enlazada por messageId con la tx 1 de Base; tx 3 es `bridge_remote_call` más `bridge_transfer_out` a la interchain account, pendiente hasta ver su entrega. Probado con los recibos reales como fixtures.
- Bloqueo: la app de Alchemy del proyecto solo tiene habilitada Base (las demás cadenas responden 403 "not enabled for this app"). Hay que habilitarlas en el panel de Alchemy para re-analizar la wallet real en Ethereum y para que las otras cadenas aparezcan en vivo.

## Criterios de salida
- [x] Lista de cadenas y contratos con evidencia.
- [ ] Posiciones y locks de todas las cadenas soportadas visibles en la wallet de referencia. (Código listo; bloqueado por las redes no habilitadas en Alchemy.)
- [ ] La tx de bridge de partida cuadra: sale en Base y entra en la cadena de destino, sin cambiar el capital aportado.
- [ ] La secuencia completa cuadra: los saldos de cbBTC y USDC en ambas cadenas coinciden con la cadena y ninguna entrada suma capital aportado.
- [ ] Los totales por cadena suman el total de la wallet.
