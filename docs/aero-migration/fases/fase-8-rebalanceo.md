# Fase 8: Rebalanceo de posiciones

**Objetivo**: rebalancear una posición concentrada de Aero desde The Cab en una sola transacción: elegir el nuevo rango en un gráfico, sumar saldos libres de la wallet si se quiere, y firmar.
**Depende de**: nada de la contabilidad para construir la transacción; F7-T3 para que el historial refleje bien los swaps. **Estado**: implementada el 2026-12-11 salvo F8-T7 (firma manual del usuario); ver «Resultados al 2026-12-11».

## Cuándo

Antes de multichain, solo en Base:

- La transacción no depende de la contabilidad ni de las otras cadenas: lee el estado en vivo de la posición y el pool, que ya funciona en Base.
- Las posiciones de la wallet están hoy en Base, así que da valor enseguida.
- Multichain (F6) toca historial, clasificación y bridges; el rebalanceo sumado a eso agrandaría una fase ya grande.
- Construirlo con la configuración por cadena desde el principio hace que F6 solo tenga que agregar entradas.

Condición: F7-T3 primero o en paralelo, para que los swaps del rebalanceo muevan bien los saldos en el historial.

## Por qué

Hoy The Cab solo lee. Rebalancear obliga a salir a CryptoRange o a la app de Aero. Esta fase agrega la primera escritura on-chain de The Cab, así que exige simulación previa, límites de slippage y una vista previa que muestre exactamente qué se va a firmar.

## Referencias analizadas

### CryptoRange (`github.com/brugiafredo/cryptorange-web`, `public/wallet.js`)

- **Una transacción** al Metarouter de Aero (`0x0fEf9e88…Ee98`, `execute(bytes,bytes[],uint256)`), el mismo contrato que usa aero.xyz.
- **Secuencia**:
  1. `UNSTAKE_GAUGE` si la posición está en el gauge; también paga el AERO pendiente.
  2. `DECREASE_CL_LIQUIDITY` (toda la liquidez), `COLLECT_CL_FEES` y `BURN_CL_POSITION`.
  3. `FUND_ERC20` por cada saldo libre que se agregue.
  4. Uno o más `CL_SWAP_EXACT_IN` hasta la proporción del rango nuevo.
  5. `MINT_CL_POSITION` con todo lo que tiene el router.
  6. `STAKE_GAUGE` con id 0, que es la posición recién creada.
  7. El router devuelve el sobrante a quien firma y revierte si queda un NFT en él.
- **Cantidades**:
  - `BalanceSpend`: modo 0 es una cantidad exacta; modo 1 es una fracción del saldo del router, en pips (1e6).
- **Swap para la proporción**:
  - Calcula el exceso del token sobrado.
  - Lo corrige 6 veces con un modelo de impacto de precio de un solo tick.
  - Usa 0,5 % de slippage y contrasta con el precio de Coinbase.
- **Permisos**, cada uno se omite si ya existe:
  - `gauge.setApprovalForAll(router)` una vez por gauge, o `NPM.approve(router, tokenId)` si la posición no está en el gauge.
  - `approve` por la cantidad exacta de cada token libre que se agrega.
- **Seguridad**:
  - Simula con `eth_simulateV1` desde la wallet, sobre el bloque en que se leyó el estado y con los permisos faltantes delante, antes de mostrar el plan y otra vez antes de enviar.
  - Rechaza destinos, selectores y comandos fuera de una lista blanca.
  - Bloquea si sigue abierta la penalidad de Aero por retiro temprano.
  - Reconstruye la operación con precios frescos al firmar.
- **Rango**:
  - Usa porcentajes simétricos, asimétricos, precios exactos o de un solo lado.
  - Los ticks se calculan con `floor`/`ceil` al múltiplo del `tickSpacing`.
- **Limitaciones**:
  - Solo Base, con las direcciones fijas en el código.
  - El repositorio no tiene archivo de licencia; su autor autorizó al usuario a usar el código (2026-12-10). Se porta a TypeScript con viem y a las capas de The Cab, con sus tests.

### App de Aero (`app.aero.xyz`)

- **Rango**: la pantalla de depósito lo elige en un gráfico.
  - Muestra la distribución de liquidez del pool y el historial de precio (1D, 1W, 1M, 3M), con el rango marcado sobre ambos.
  - Hay campos de precio mínimo y máximo con botones `−`/`+` que avanzan de a un tick.
  - Ofrece atajos (±0,5 %, ±1,5 %, ±3,5 %, completo) y permite invertir la cotización (USDC ⇄ cbBTC).
- **Sin confirmar**: si la app ofrece un rebalanceo en una sola transacción. No se encontró documentación oficial.

### The Cab hoy

- Tabla de comandos verificada del Metarouter: `apps/web/src/server/protocols/aero/metarouterCommands.ts`.
- Transacciones reales decodificadas en fixtures: retiro, mint y swap, por separado.
- **Lectura en vivo**: posiciones, gauges, `sqrtPrice`, `tickSpacing` y precios (`server/live/`).
- **Wallet**: wagmi conectado solo a Base y usado solo para iniciar sesión; no hay ninguna escritura.
- **Cadenas**: configuradas en `src/chains/chains.ts`, que hoy tiene solo Base, y en el registro de contratos por `chainId` (`server/protocols/registry.ts`).

## Diseño

### Capas

| Capa | Contenido | Depende de |
|---|---|---|
| Dominio (puro, testeable) | Precio ⇄ tick y ajuste al `tickSpacing`; cantidades por liquidez; proporción objetivo; cálculo del swap; plan de comandos | Nada |
| Puertos | `RebalanceChainConfig`, lector de estado del pool, cotizador, simulador, firmante | Dominio |
| Adaptadores | Lector en vivo existente, Quoter de Slipstream por `eth_call`, `eth_call` del Metarouter, wagmi | Puertos |
| API | `POST /api/rebalance/plan`: arma el plan y el calldata; solo lee | Adaptadores |
| UI | Selector de rango (design system) y contenedor de la funcionalidad en `features/rebalance` | API, wagmi |

- **Codificación**: el calldata se codifica con el mismo `METAROUTER_COMMANDS` que usa el clasificador.
- **Prueba de ida y vuelta**: cada plan se decodifica con el decodificador existente y debe dar la misma secuencia. Si falla, no se firma.
- **Swap**:
  - Cálculo en dos pasos: el modelo de liquidez en rango da el monto; el Quoter de Slipstream da la salida real y el `minOut`.
  - No se usan precios externos para fijar el `minOut`.
- **Lista blanca**: el cliente solo firma transacciones dirigidas a contratos del registro de esa cadena, con comandos de una lista cerrada.

### Experiencia

- **Entrada**: botón "Rebalancear" en la tarjeta de cada posición, en Overview y Pools, que abre un panel lateral.
- **Selector de rango**, componente presentacional nuevo en `design-system/charts`:
  - Distribución de liquidez del pool, historial de precio y banda del rango, arrastrable por sus bordes. Cada borde se ajusta al tick válido más cercano.
  - Campos de precio mínimo y máximo con `−`/`+` de a un tick, más el precio actual. La cotización se puede invertir.
  - Atajos: "como ahora", ±1 tick, ± el movimiento diario típico y completo. Son atajos; el control principal es el gráfico.
- **Fondos**:
  - Interruptor "sumar saldos libres" y, por token, la cantidad a agregar.
  - Muestra el saldo disponible y nunca asume gastar todo.
- **Vista previa**:
  - Rango actual y nuevo, y lo que sale de la posición (tokens, comisiones y AERO).
  - Los swaps con su impacto, la posición nueva con su proporción y lo que vuelve a la wallet.
  - Los permisos pendientes y el resultado de la simulación.
- **Firma**:
  - Primero los permisos que falten, cada uno explicado; después una sola firma del `execute`.
  - Antes de firmar se reconstruye el plan con el estado del momento.
  - Si el precio cambió más que el slippage elegido, se avisa y no se firma.
- **Después**: se invalida la lectura en vivo de la wallet y se muestra el enlace a la transacción. El historial la clasifica en el próximo análisis.
- **Estilo**: marca, tokens de color, i18n en español e inglés y componentes del design system de The Cab, sin estilos propios de CryptoRange ni de Aero.

### Preparado para multichain

- **Configuración**: todo lo específico de una cadena vive en una entrada por `chainId`.
  - Contratos: Metarouter, NPM, fábrica CL, Quoter y WETH.
  - Cadena de viem, RPC, explorador y Sugar.
  - Agregar una cadena es agregar esa entrada y un test que verifique cada dirección on-chain.
- **Gauges**: se leen de `pool.gauge()` y se validan con `gauge.pool()`, como hace CryptoRange; nunca se fijan en el código.
- **Identidades**: la configuración de wagmi se genera desde la lista de cadenas soportadas. Toda identidad (posición, plan, consulta) lleva `chainId`.
- **Red de la wallet**: la UI muestra en qué cadena está la posición y pide cambiar de red si la wallet está en otra.
- **Fuera de alcance**: el rebalanceo entre cadenas. Los comandos de bridge del Metarouter existen, pero no se usan en esta fase.

## Tareas

### F8-T1 Verificar la semántica del Metarouter
- Confirmar con el código verificado y con una simulación sobre un fork:
  - que `UNSTAKE_GAUGE` paga el AERO;
  - qué significan los booleanos finales de `UNSTAKE_GAUGE` y `DECREASE_CL_LIQUIDITY`;
  - que el router devuelve el sobrante y revierte si queda un NFT en él;
  - que `STAKE_GAUGE` con id 0 usa la posición recién creada.
- Confirmar la dirección del Quoter de Slipstream en Base.

### F8-T2 Clasificación de un rebalanceo
- Comprobar que el historial clasifica bien los rebalanceos ya hechos con CryptoRange (CryptoRange cuenta 4 en la posición USDC/cbBTC).
  - Cierre de la posición vieja, AERO cobrado, swaps, posición nueva y stake.
  - Sin capital aportado ni retirado.
- Si falla, corregirlo antes de habilitar la firma.

### F8-T3 Dominio
- Conversión precio ⇄ tick, cantidades y proporción, cálculo del swap y plan de comandos.
- Tests con valores conocidos y con la ida y vuelta por el decodificador.

### F8-T4 API del plan
- Lectura del estado y cotización, armado del plan, permisos necesarios y simulación desde la wallet.

### F8-T5 Selector de rango
- Componente del design system con su página de muestra.
- Datos: liquidez por tick del pool (fuente a definir: Sugar o TickLens) e historial de precio de la tabla de precios.

### F8-T6 Flujo de rebalanceo
- Panel, fondos, vista previa, permisos y firma con wagmi; manejo de errores con mensajes traducidos.
- La configuración de wagmi se genera desde la lista de cadenas.

### F8-T7 Firma manual
- Rebalancear una posición chica en Base y comparar contra la cadena: posición nueva, stake, sobrante en la wallet y la clasificación después del análisis.

## Riesgos

- Es la primera vez que The Cab arma transacciones que mueven fondos. Un error en el `minOut`, el destinatario o el plan se paga con dinero.
  - Mitigación: simulación obligatoria, lista blanca y decodificación de ida y vuelta.
  - Mitigación: verificador independiente antes de habilitar la firma.
- Penalidad de Aero por retiro temprano del gauge: se lee y bloquea; no se firma con `allowPenalty`.
- Pools con poca liquidez: el impacto del swap se muestra, y si supera el límite elegido no se firma.

## Resultados al 2026-12-11

### F8-T1: semántica del Metarouter

Fuentes: código verificado del Metarouter en Sourcify (`0x0fef9e88a7b76bcdbf451780c6774fe32965ee98`, Base) y `metadex-slipstream-public` (commit `f99f2095918cab69eafeffa2c3d0a8762de737b7`, `deployments/cl-base.json`).

- `UNSTAKE_GAUGE` llama `gauge.withdrawFrom(tokenId, owner)`. El AERO va al router solo si el dueño aprobó al router con `approvedForClaim`; si no, va directo a la wallet. En los gauges CL el retiro también cobra las comisiones pendientes al mismo destinatario.
- El booleano de `UNSTAKE_GAUGE` (`allowPenalty`) solo lo miran los gauges V2 (`isPenaltyActive`); los gauges CL lo ignoran y aplican la penalidad si `penaltyRate > 0`, `minStakeBlocks > 0` y `block < depositBlock + minStakeBlocks` (`gaugeFactory.effectivePenaltyConfig(gauge)` y `gauge.depositBlock(tokenId)`). Por eso la penalidad se lee y bloquea la firma, y `allowPenalty` va siempre en `false`.
- El booleano de `DECREASE_CL_LIQUIDITY` (`decreaseAllLiquidity`) lee la liquidez en vivo y retira toda; si ya no hay, no hace nada.
- Al terminar, el router devuelve a quien firmó todo ERC20 y nativo que haya tocado, y revierte con `NftNotCleared` si le queda un NFT.
- `STAKE_GAUGE` con id 0 toma la posición creada en la misma ejecución (la que el `MINT_CL_POSITION` dejó en el router).
- Quoter de Slipstream en Base: el Metaquoter `0x1ddfec5058180c207f55bb77d95acdd0d8227868` (`cl-base.json`, clave `metaquoter`; `factoryRegistry()` coincide con el del Metarouter, leído on-chain). `scripts/verify-rebalance-chains.ts` verifica todas las direcciones de la entrada de cada cadena: `8453: ok`.

Simulación: no hubo fork. Se simuló con `eth_call` y `eth_simulateV1` desde la wallet, por el Alchemy del proyecto, sin enviar nada, sobre las tres posiciones de la wallet (WETH/cbBTC sin stake, WETH/USDC y USDC/cbBTC en stake): las tres dan `ok`. En la USDC/cbBTC, `eth_simulateV1` mostró la secuencia completa: el AERO va del gauge directo a la wallet; el NFT viejo pasa gauge → router → se quema; el swap y el mint pasan por el router; el NFT nuevo pasa router → gauge; el sobrante vuelve a la wallet. La misma ejecución sin el `STAKE_GAUGE` revierte con `NftNotCleared`.

### F8-T2: clasificación de rebalanceos ya hechos

Lectura de solo lectura de la base: ninguna de las 151 llamadas de la wallet al Metarouter es un rebalanceo en una sola transacción (ninguna combina `DECREASE_CL_LIQUIDITY` y `MINT_CL_POSITION`). Los rebalanceos de la posición USDC/cbBTC están hechos en tres transacciones: retiro, swap y posición nueva. Esas tres se clasifican bien:

- retiro: `manual_position_withdraw`, `manual_gauge_unstake` y `manual_gauge_reward_claim` (AERO cobrado);
- swap: `swap`;
- posición nueva: `manual_position_created` y `manual_gauge_stake`;
- flujos de caja: solo gas y el swap; sin capital aportado ni retirado.

Lo que no se pudo comprobar: la clasificación del rebalanceo en una sola transacción que arma esta fase, porque todavía no existe uno real. Queda para F8-T7. Aparte, una transacción de swap del 2026-11-12 tiene un flujo `bridge_out` de USDC; es de F6 y no de esta fase.

### Decisiones de diseño

- Liquidez por tick: ni Sugar ni TickLens. El despliegue de Base no lista un TickLens; se leen `pool.ticks(t).liquidityNet` de 60 espaciados a cada lado del precio por multicall y se reconstruye la liquidez activa. Si falla un tick, el gráfico queda sin datos; no se asume cero.
- Historial de precio: el precio del pool sale de los precios diarios en USD de los dos tokens de la tabla de precios, del mismo día. Un día sin los dos precios se omite, y el cambio entre dos días que no son consecutivos no cuenta como movimiento diario. Sin ningún par de días consecutivos, el atajo no se ofrece.
- Monto del swap: bisección sobre el modelo de liquidez en rango, sin la liquidez de la propia posición, que sale antes del swap. El Quoter da la salida y el `minOut`.
- Salida de la posición: no se estima con `tokensOwed`. Se simula sola (unstake, retiro, cobro y quema) sobre el bloque del plan y se suman las transferencias al router: así entran todas las comisiones pendientes, y se respeta `approvedForClaim(wallet, router)` del gauge, que decide si el gauge le paga las comisiones y el AERO al router o a la wallet. Si la salida no se puede simular, no se arma el plan (`EXIT_SIMULATION_FAILED`).
- El Metaquoter cotiza en la misma simulación, después de la salida, así que ve el pool sin la liquidez de la posición. Su salida fija el `minOut` y su precio final fija el impacto y los mínimos del mint. Reemplaza al «peor entre Quoter y modelo» del ciclo anterior.
- La firma reconstruye el plan con el pedido que el usuario revisó, no con el formulario actual; una respuesta vieja o anterior a un cambio se descarta.
- La lista blanca se aplica en el servidor y otra vez en el navegador antes de cada firma, atada a la posición, al pool, al espaciado, a los montos exactos de fondos, al rango revisado y a los mínimos exactos del plan; un token fondeado dos veces, un segundo swap o un segundo mint se rechazan. En el navegador, la cadena, la wallet, la posición, el rango y los fondos salen del pedido que el usuario revisó, no de la respuesta del servidor que se está controlando.
- El swap se codifica como fracción en pips del saldo del router; el monto que se cotiza, se muestra y entra en el mint es el que el router gasta de verdad (`Math.mulDiv(saldo, pips, 1e6)` de `FundsLib`, redondeado hacia abajo).
- Sin swap solo si ya están todos los tokens que pide el rango nuevo: un rango que contiene el precio y falta uno de los dos tokens siempre lleva swap.
- Mínimos: el menor monto dentro de la banda de slippage, con el redondeo entero del cálculo y sin descuento adicional.
- Lote sin swap: además de los mínimos en cero, se exige que algún mínimo falle un punto básico más allá de la banda en cada dirección; si los montos no dependen del precio ahí (un solo token de entrada y de salida), se bloquea con `NO_PRICE_PROTECTION`.
- La lista blanca exige los comandos de cierre (unstake si está en stake, retiro, cobro, quema), un único mint con todo el saldo del router en los dos tokens, el stake si el plan lo pide, y el swap con el token y la fracción codificada del plan. Cada transacción sale de la wallet de la posición: se verifica la cuenta conectada justo antes de cada envío y se pasa explícita.
- Protección de precio: los mínimos son el único límite de precio del lote. Si alguno queda en cero para un token que se espera recibir (banda de slippage más ancha que el rango), el plan se bloquea con `NO_PRICE_PROTECTION`. Ejemplo real: un rango de 50 ticks con 0,5 % de slippage queda bloqueado.
- En el navegador, la posición, el pool, los tokens, el espaciado y el gauge salen del estado que el panel cargó para la posición abierta. Una transacción enviada conserva su hash y su enlace aunque no se pueda leer la confirmación.
- AERO pendiente: con `approvedForClaim(wallet, router)` el gauge lo paga al Metarouter; la vista lo indica y aclara que no se mide cuánto llega a la wallet.

### Preguntas abiertas para el usuario

1. Stake de la posición nueva: hoy queda en el gauge solo si la original lo estaba. ¿Una posición sin stake debe poder rebalancearse a una con stake, o al revés?
2. Atajo «± el movimiento diario típico»: se toma como la mediana del cambio diario absoluto del precio del pool en los últimos 90 días de la tabla de precios. ¿Es la definición que querés?
3. Clasificación: ¿cuáles son los 4 rebalanceos de CryptoRange en la posición USDC/cbBTC? En el historial de la wallet no aparece ninguno en una sola transacción; los que hay son de tres transacciones (ver F8-T2).

### No verificado

- F8-T7: la firma la hace el usuario. Falta comparar contra la cadena la posición nueva, el stake, el sobrante y la clasificación después del análisis.
- La interfaz no se revisó en un navegador; solo hay tests de unidad, servicio, ruta y mapeo.

## Criterios de salida

- [ ] Rebalanceo en Base en una sola firma, más los permisos que falten, verificado contra la cadena.
- [x] La simulación falla antes de firmar cuando el precio se movió más que el slippage (bloqueo `PRICE_MOVED` al reconstruir el plan).
- [x] El rango se elige en el gráfico y cae siempre en ticks válidos.
- [ ] El historial clasifica el rebalanceo sin capital aportado ni retirado.
- [x] Agregar una cadena requiere solo su configuración y la verificación de sus contratos.
