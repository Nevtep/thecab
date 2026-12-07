# Fase 3: Contabilidad correcta

**Objetivo**: corregir el accounting existente, in-place, para que los resultados sean correctos y concilien entre pantallas.
**Depende de**: F1 (estado actual) y F2 (eventos de Aero). **Resuelve**: B-1…B-16.
**Método**: por cada bug, (1) test que reproduce el error y **falla**, (2) fix mínimo, (3) test en verde. Sin reescritura. Ubicación: `engine-v2/accounting/*` y `engine-v2/materializers/*`.
**Riesgo**: alto (un error de valores no se detecta sin tests). Verificación independiente al cierre.

## Orden de trabajo (de mayor impacto a menor)

### F3-T1 Verificar primero las hipótesis
- **B-4** (`includes("stake")` coincide con `unstake`; retiro parcial marca cerrado): construir los dos eventos con las formas reales que produce el clasificador y comprobar si hay doble conteo de capital. Si no se reproduce, se documenta y se cierra sin cambios.
- **B-9** (fees de posiciones sin stake): comparar el cálculo `feeGrowthInside` contra un `collect` simulado en una posición real.
- **Hecho cuando**: cada hipótesis queda como "confirmado" (con test RED) o "descartado" (con evidencia).

### F3-T2 Valor actual de pools y estrategias (B-1, B-2, B-3)
- Pool: `currentValueUsd = Σ depósitos abiertos (LiveSnapshot) + Σ estrategias activas (snapshot, por shares) + Σ residuales abiertos`. Capital entrado y retirado, por separado.
- Depósito abierto: valor actual del snapshot, nunca el último retiro.
- **Tests**: pool con 1 abierto + 5 cerrados suma solo el abierto; estrategia con valor ≠ costo; invariante de `pool.rewards = depósitos + estrategias`.

### F3-T3 Efecto contable por tipo de evento (B-4, si se confirma)
- Reemplazar `includes()` por una tabla cerrada `eventType → efecto` (`capital_in`, `capital_out`, `fee_income`, `reward_income`, `custody_change`, `neutral`) con un test que falle si aparece un tipo sin mapear. Stake/unstake = cambio de custodia.
- Estado por liquidez: cerrado solo si `liquidity_after == 0`.
- **Tests**: mint → stake → unstake → decrease parcial → decrease total.

### F3-T4 Rewards y pendientes (B-6, REW-6)
- Separar: fees de trading cobradas, emisiones cobradas, gobernanza; y **pendientes** (`earned`, fees pendientes del snapshot) rotulados como tales.
- Cero explícito (hay evidencia de que no hubo) vs. `unresolved`.
- **Tests**: claim multi-token; bribe sin pool atribuible queda `unresolved`.

### F3-T5 Métricas derivadas (B-11…B-14)
- `investedDays`; capital medio ponderado por tiempo; `APR = retorno / capital medio / días · 365`, `unavailable` con motivo si la cobertura no es `full` o los días son insuficientes.
- Retorno total con campos separados (cobrado, pendiente, variación de valor).
- IL y efecto precio: `holdValue` = tokens depositados al precio actual de ambos tokens; `ΔValor = fees + rewards + IL + efecto precio` con test de cierre.
- **Tests**: dentro de rango, fuera de rango, token con tendencia, identidad de descomposición.

### F3-T6 Residuales y rebalanceos (B-8, OVR-2)
- El rebalanceo es un **procedimiento del usuario**, no una operación de la plataforma ni una transacción: retiro, swap y nuevo depósito, en una o en varias transacciones. No requiere que la posición haya quedado en un solo activo (también se rebalancea para mover el rango).
- La regla es la de la [spec de producto](../../spec/the-cab-product-technical-spec.md) §2.7 y §2.8; este plan no agrega condiciones:
  - Todo retiro deja saldo atribuido a `(wallet, pool, token)`. No vence y no se usan ventanas de tiempo.
  - Swap por el otro token del par = rebalanceo de ese pool; no exige misma tx ni evidencia de `tokenId` en el swap.
  - Swap a un token ajeno = liquidación; a un token de otro pool seguido = reasignación cuando se pueda sostener; transferencia fuera de la wallet = salida de capital.
  - Si el swap supera el saldo atribuido, el excedente se reparte en este orden: ingresos externos del mismo token, inventario derivado de liquidaciones y, por último, prorrata entre otros residuales del token. Nunca queda atribución negativa.
- Los eventos primitivos (retiro, swap, depósito) siguen visibles; el rebalanceo es una lectura sobre ellos.
- **Tests**: rebalanceo en una tx; en txs separadas y días distintos; con posición aún en ambos activos; swap mayor que el residual (cada paso del orden de reparto); swap a token ajeno; transferencia saliente.

### F3-T7 Gobernanza (GOV-2, 3, 5, 6, 7)
- Lock con monto y veAERO del snapshot, votos por epoch, unidades reales, atribución evidenciada, retorno estimado con base definida.

### F3-T8 Aritmética monetaria (B-5)
- Sumas monetarias sin `Number` sobre strings (BigInt en unidades mínimas o decimal exacto), en `accounting/` y en los agregados de `materializers/`. Conversión a número solo al formatear.
- **Tests**: 10⁶ sumas pequeñas sin deriva.

### F3-T9 Conciliación interna
- Comando `accounting:reconcile <wallet>` y test con los invariantes: (1) Σ valor de pools = valor de posiciones en Overview, (2) rewards de pool = Σ depósitos + Σ estrategias, (3) `capitalIn − capitalOut + Δvalor = valor actual` por depósito con evidencia completa, (4) cada evento con efecto contable está en una sola cuenta.

## Criterios de aceptación
- [ ] Cada bug confirmado tiene su test RED→GREEN; los descartados, evidencia.
- [ ] Los 4 invariantes pasan en las wallets de referencia o fallan con motivo documentado.
- [ ] Diferencias contra baseline explicadas por ID de bug.
- [ ] Verificador independiente ejecutado (una ronda de corrección de bloqueantes).

## Riesgos
| Riesgo | Mitigación |
|---|---|
| Cambian totales que ya conocés | Se explica cada diferencia por ID de bug |
| Un fix rompe otra pantalla | Tests de contrato por ruta + baseline |
| Eventos sin precio | `unavailable` y cobertura parcial, nunca 0 |

## Pendientes registrados (2026-12-07)
- [ ] Mover un stake a Autopilot no es un retiro: los AERO pasan del sAERO de la wallet al del Relay a cambio de PT/YT.
- [ ] Shares de estrategia transferidos entre wallets: la wallet de origen sigue con la exposición "activa" y la de destino queda con shares **negativos** y también "activa" (evidencia 2026-12-07: `0x0eCD…0954` y `0xB4cD…7a10`, 4 wrappers Mellow con montos idénticos de signo opuesto y saldo on-chain 0 en ambas; suman ~USD 94k que no existen en esas wallets).
- [ ] Revisar depósitos manuales que figuran abiertos y la wallet ya no posee (pool `0x70acdf…` en `0x0eCD…0954`).
- [ ] Conciliar el consumo del inventario residual hasta el bloque del snapshot; mientras tanto, un pool con residual no muestra valor actual en vivo (Fase 1 lo deja persistido y fechado).
