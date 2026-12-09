# Diferencial contra la línea base (F5-T2)

**Resultado: criterio NO cumplido.** Queda al menos una diferencia SIN EXPLICAR y no hay filas de la línea base para explicarla.

Capturado el 2026-12-09 con `analysis-read-model-audit.ts` en modo solo lectura sobre la base local, contra `engine-v2/regression/fixtures/baseline-2026-12/`. Compara conteos y totales guardados, no pantallas: los valores en vivo no entran.

## Wallet Aero `0xb4cd…7a10`

| Dato | Base | Actual | Explicación |
| --- | --- | --- | --- |
| Actividad | 457 | 825 | Otro historial guardado y clasificación de Aero (F2); reglas de rebalanceo (F3/F4) |
| Depósitos | 10 | 55 | Posiciones de Aero reconocidas (F2, B-18) |
| Gobernanza | 26 | 52 | Lock y recompensas de Aero (F2, F3) |
| Pools (abiertos / cerrados) | 1 / 2 | 4 / 8 | F2; los tokens ya no se toman como pools |
| Saldos residuales | 19 | 3 | Reglas de saldo ocioso (B-8) |
| Estrategias | 5 | 5 | Sin cambio |
| Recompensas de depósitos | 9 (4.091,33) | 78 (38.337,00) | Depósitos de Aero reconocidos (F2) |
| Recompensas de gobernanza | 4 (351,83) | 25 (435,73) | F2, F3 |
| Recompensas de estrategias | 11 (18.949,70) | 16 (8.775,82) | **SIN EXPLICAR**: hay más filas y menos de la mitad del valor |
| Valor actual de pools | 0 | 184.891,83 | Posiciones de Aero valorizadas (B-18) |

## Wallet Aerodrome `0x0ecd…0954`

La base local llega hasta el 2026-06-02 (567 transacciones); la línea base se capturó con 700. Las filas que faltan no se pueden comparar.

| Dato | Base | Actual | Explicación |
| --- | --- | --- | --- |
| Actividad / depósitos / pools | 629 / 35 / 8 | 619 / 30 / 7 | Historial local más corto |
| Gobernanza | 71 | 83 | F3 (historial de locks) |
| Recompensas (total) | 114 | 107 | Historial local más corto |
| Valor manual de pools | 1.824.364,71 | 161.826,47 | B-1, B-3: ya no suma depósitos cerrados |
| Valor de estrategias en pools | 172.161,80 | 94.461,77 | **SIN VERIFICAR**: el historial local termina antes de los retiros |
| Valor de estrategias por recompensas | 31.498,52 | 29.903,40 | Historial local más corto (48 → 45 filas) |

## Para cerrar el criterio

Volver a analizar las dos wallets de referencia y repetir la captura. La diferencia de recompensas de estrategias de la wallet Aero necesita, además, comparar transacción por transacción: la línea base no guarda filas.
