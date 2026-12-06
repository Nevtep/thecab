# 07 · Spike: ¿se puede reemplazar Moralis como fuente de historial? (2026-12-06)

**Pregunta**: la clave de Moralis quedó pausada (plan Free discontinuado). ¿Alchemy puede ocupar su lugar en el descubrimiento de tx de una wallet?

**Verdad de referencia**: las 534 tx de la wallet vieja `0x0eCD…0954` guardadas en `docs/api-research/moralis/` (páginas 0–5, bloques 36077567–46649775; 519 enviadas por la wallet, 15 recibidas).

## Resultados
| Fuente | Resultado en esa ventana | Veredicto |
|---|---|---|
| Moralis `/verbose` (fixture) | 534 tx | Referencia |
| Alchemy `alchemy_getAssetTransfers` (external, internal, erc20, erc721, erc1155; desde y hacia la wallet) | Encuentra 485 de las 534. **Pierde 49 (9,2 %)**, todas enviadas por la wallet (aprobaciones y otras llamadas sin movimiento de activos). Agrega 239 tx extra, casi todas ERC-20 entrantes (probable polvo o spam) | **Insuficiente solo**: perder tx rompe el accounting sin avisar |
| Blockscout `/addresses/{w}/transactions` (navegador del panel) | 534 tx en la ventana: 519 enviadas y 15 recibidas, **mismos conteos** que Moralis (comparación por conteo, no por hash) | Cubre el descubrimiento |
| Alchemy `eth_getTransactionReceipt` | Funciona (logs completos) en las 4 tx de muestra | Sirve para logs |
| Alchemy `trace_transaction`, `debug_traceTransaction` | **No disponibles en el plan Free** | Sin trazas internas con Alchemy Free |

## Límites de este spike
- Blockscout se consultó desde el navegador. Una llamada simple desde el servidor (curl) devolvió **403** al principio; no verifiqué si un servidor puede usarlo de forma estable (el sistema bloqueó el intento de variar el User-Agent y no lo rodeo). Puede requerir una clave oficial o una fuente alternativa.
- No comparé hash por hash Blockscout contra el fixture, solo conteos.
- No probé el `txlist` de Basescan/Etherscan, que el repo ya usa para ABIs; sirve como alternativa de descubrimiento si el plan lo permite en Base.
- Las transferencias ETH internas (`internal_transactions` de Moralis) quedan cubiertas solo por la categoría `internal` de `getAssetTransfers`, que da movimientos de valor, no el árbol de llamadas.

## Conclusión
Alchemy solo **no** reemplaza a Moralis. Una combinación sí es viable: **lista de tx desde un explorador (Blockscout o Basescan) + recibos y transferencias desde Alchemy**. Falta confirmar que el explorador sea consumible desde el servidor y su límite de uso. Hasta entonces no se retira Moralis del plan.

Script reproducible: `apps/web/src/server/scripts/spike-history-sources.ts` (solo lectura).
