# Fase 6: Multichain

**Objetivo**: que The Cab trate la wallet como una sola a través de todas las cadenas que soporta Aero.
**Depende de**: F5. **Estado**: agregada el 2026-12-07; sin empezar.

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

## Criterios de salida
- [ ] Lista de cadenas y contratos con evidencia.
- [ ] Posiciones y locks de todas las cadenas soportadas visibles en la wallet de referencia.
- [ ] La tx de bridge de partida cuadra: sale en Base y entra en la cadena de destino, sin cambiar el capital aportado.
- [ ] La secuencia completa cuadra: los saldos de cbBTC y USDC en ambas cadenas coinciden con la cadena y ninguna entrada suma capital aportado.
- [ ] Los totales por cadena suman el total de la wallet.
