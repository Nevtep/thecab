# Verificación en tres vías (fase 5)

**Resultado: las cantidades coinciden exactas** para las posiciones abiertas y el lock de la wallet Aero `0xb4cd…7a10`.

Alcance acordado con el usuario (2026-12-08): solo posiciones abiertas y lock de esa wallet. Cadena leída en el bloque 67953367 (2026-12-09); transacciones comparadas con sus recibos por RPC (los mismos logs que muestra Basescan).

| Posición | Contabilidad contra transacciones | Cadena contra transacciones | Apertura |
| --- | --- | --- | --- |
| WETH / cbBTC 10 #6339882 | Depósito y cobro de AERO exactos | Liquidez igual; rango igual al del mint | `0x352c32c1…` |
| WETH / USDC 50 #6729897 | Depósito exacto | Liquidez igual; rango igual al del mint | `0x200ba44f…` |
| USDC / cbBTC 50 #6730644 | Depósito exacto | Liquidez igual; rango igual al del mint | `0x15572693…` |
| AERO / USDC volátil | Dos depósitos, tres cobros de AERO y un cobro de comisiones exactos | Participaciones en gauge y en wallet iguales a las emitidas | `0x7c18d4fc…`, `0xc774df4f…` |
| Lock #20366 (Relay) | 12742,737717594777746486 AERO, igual a la lectura en vivo | El monto aparece en los logs de migración y de ingreso al Relay | `0xa6664b6d…`, `0xf29a981d…` |

## No cubierto

- Valores en USD (la parte de S0 sobre el error de precio).
- Posiciones cerradas, estrategias y la wallet Aerodrome.
- Completitud: la liquidez y las participaciones iguales descartan depósitos o retiros sin registrar en estas posiciones, no cobros sin registrar.

## Observado

La contabilidad no guarda `tickLower` ni `tickUpper` para estos tres depósitos; el rango en pantalla viene de la lectura en vivo.
