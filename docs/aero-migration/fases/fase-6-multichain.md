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
- Comprobar el destinatario del comando (en MetaSwaps es la propia wallet). Si en una transacción no lo fuera, no se trata como traspaso interno. Si falta la entrada, queda visible como pendiente o sin resolver.
- Contabilizar el resto de la transacción (por ejemplo, el swap del mismo lote).

## Evidencia de partida

Tx en Base `0x9caa2ab4c874d6b27d36c96e7a32e0718ae7983b6a8dd9e5ad4621774870fd23` (2026-11-12): swap de 0,54 cbBTC (más 0,000176 ETH) a unos 38.543 USDC y `BRIDGE_TOKEN`, por el Metarouter. Hoy no se contabiliza ningún movimiento, así que el cbBTC sigue figurando en el saldo. Decodificado: el destinatario es la propia wallet y el dominio de destino es `1` (en la numeración de Hyperlane, Ethereum; el contrato de bridge informa `localDomain` 8453 en Base). Falta confirmar la entrada en la cadena de destino.

### Vuelta a Base

Según el usuario, ese bridge se hizo por error y después hubo un bridge de USDC de Ethereum a Base, que terminó entrando en la wallet. Falta verificar las transacciones (hashes pendientes). Es el caso de prueba completo de ida y vuelta: el cbBTC sale por el swap, el USDC va y vuelve como traspaso interno y la única diferencia entre ida y vuelta son los costos. La entrada en Base no debe contar como capital nuevo.

## Criterios de salida
- [ ] Lista de cadenas y contratos con evidencia.
- [ ] Posiciones y locks de todas las cadenas soportadas visibles en la wallet de referencia.
- [ ] La tx de bridge de partida cuadra: sale en Base y entra en la cadena de destino, sin cambiar el capital aportado.
- [ ] La ida y vuelta Base → Ethereum → Base cuadra: no queda cbBTC y el USDC que vuelve no suma capital aportado.
- [ ] Los totales por cadena suman el total de la wallet.
