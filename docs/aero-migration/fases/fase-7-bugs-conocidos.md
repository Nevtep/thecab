# Fase 7: Bugs conocidos

**Objetivo**: cerrar los problemas detectados en las pruebas que se dejaron para el final.
**Depende de**: F6. Es la última fase.

## Tareas

### F7-T1 Pools básicos en la lectura en vivo (antes F5-T7)
- Faltó en F1. Mostrar en Overview las posiciones de pools básicos (volátiles y estables) de Aero, en la wallet o en su gauge, incluidas en los totales.

### F7-T2 Locks en una sección propia de Overview
- Hoy el lock aparece como una posición más. Debe salir de la lista de posiciones y mostrarse en una sección de locks.

### F7-T3 Movimientos de tokens fuera de Aero
- Regla de producto: si una transacción no interactúa con Aero pero mueve tokens de la wallet, esos movimientos se asientan. Vale para cualquier contrato o plataforma (Uniswap, 1inch u otro), no solo agregadores.
- Hoy depende de la forma de la transacción: algunas salidas o canjes se registran, y otras quedan como `unclassified_transaction` sin mover saldos (por ejemplo, entran y salen tokens sin un log de `Swap` reconocido, o se paga con ETH).
- Los saldos siguen los movimientos observados aunque no se sepa qué fue la operación. La etiqueta (swap, ingreso, egreso) solo se asigna con evidencia; si no la hay, queda visible como sin clasificar.
- Incluir el ETH nativo, también el recibido por transferencias internas.
- A definir al implementar: el efecto sobre el capital aportado de un movimiento sin clasificar.
- Complemento: conciliar los saldos reconstruidos con los saldos on-chain y mostrar las diferencias, sin inventar su origen.

### F7-T4 Dos tablas de precios
- Movida a [F3-T0](fase-3-contabilidad-correcta.md) (2026-12-07): es crítica y la contabilidad y la conciliación dependen de ella.

### F7-T5 Recompensas de estrategias (Mellow), prioridad baja
- Wallet Aero: la línea base de fase 0 guardaba 18.949,70 USD y hoy hay 8.775,82 USD. Decisión del usuario (2026-12-08): 8.775 es el dato aceptado, tras la corrección y revisión de las recompensas; la línea base pudo estar mal.
- Pendiente: revisar si se calcula bien y qué período cubre.

### F7-T6 Observaciones del verificador de fase 5 (no bloqueantes)
- Un pool básico que Sugar nombra y cuyo `POOL_TYPE` falla se descarta sin código de cobertura (`live/basicPools.ts`). Ya ocurría antes de la fase 5.
- Con el RPC caído, el pedido compartido agota sus reintentos antes de que cada lector haga los suyos (`live/multicall.ts`).
- Sin demostrar: una llamada muy costosa en un `aggregate3` compartido podría hacer fallar las de otro lector, sin reintento propio. Requiere un nodo real.
- El cliente RPC no tiene timeout de `fetch` (`providers/alchemy/rpc.ts`). El límite de 15 s de las páginas de Sugar libera el turno, pero no aborta el pedido, y `count` no tiene límite.
- Páginas de Sugar (`live/sugar.ts`), con un nodo real sin medir: un `out of gas` que tarde 2 s o más por intento vence el límite antes de dividirse; un `execution aborted (timeout)` no se divide; y un `out of gas` en todos los tamaños todavía multiplica pedidos.

### F7-T7 Valor de estrategias de la wallet Aerodrome sin verificar
- La línea base muestra 172.161,80 de valor de estrategias en pools y hoy se ven 94.461,77. El historial local termina antes de los retiros.
- Para verificarlo hay que volver a analizar esa wallet y comparar (`../diff-baseline-vs-actual.md`).

**Estado de F7-T3 (2026-12-10)**, rama `aero/fase-7-movimientos-fuera-de-aero`:
- Una transacción sin clasificar mueve los saldos de todos sus tokens; no es ingreso, egreso ni swap, y no cambia el capital aportado (decisión del usuario: "Sí, solo saldos").
- El ETH nativo entra en los saldos, también por transferencias internas; las que revirtieron no cuentan. El wrap y unwrap de WETH hechos por la wallet mueven WETH.
- Cada análisis compara los saldos reconstruidos con los on-chain en el último bloque analizado y Overview muestra las diferencias junto a los saldos libres, sin explicarlas. Por consola: `pnpm accounting:balances <wallet>`.
- Gas (decisión del usuario, 2026-12-11, textual): "Del ETH libre (Recomendada)": "El gas sale del ETH libre de la wallet, primero lo que entró más reciente, y se registra como flujo gas_fee. No toca el valor ocioso de ningún pool." Si el ETH libre no alcanza, el resto igual baja el saldo de ETH, con el motivo `gas_fee_exceeds_free_native` a la vista.
- Falta: reanalizar las wallets de referencia y revisar las diferencias.

## Criterios de salida
- [x] El pool básico de la wallet de referencia aparece en Overview con su valor.
- [x] Los locks se ven en su sección y no como posiciones.
- [ ] Un swap hecho fuera de Aero mueve los saldos de ambos tokens.
- [ ] Los saldos reconstruidos coinciden con los on-chain en las wallets de referencia, o la diferencia queda visible.
