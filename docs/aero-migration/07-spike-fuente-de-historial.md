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

## Adenda (2026-12-06): Moralis sin plan de Data API y alternativas probadas
- El panel de Moralis de la cuenta `nevtep.dev@gmail.com` solo muestra **Data Feeds**; no hay facturación ni planes de Data API. La clave que usa The Cab (`/verbose`) no tiene cómo reactivarse desde el panel.
- **Etherscan V2 (`chainid=8453`) con la clave configurada**: `Free API access is not supported for this chain`. Base no está en el plan gratuito.
- **Basescan V1 (`api.basescan.org/api`)**: `You are using a deprecated V1 endpoint`. **El cliente de explorador del repo (`providers/explorer/client.ts`) usa esa URL, así que hoy no puede traer ABIs ni recibos.** Hallazgo para F2-T0 y F3: migrar a V2 o a Blockscout/Sourcify.
- **GoldRush (Covalent)**: el gratis hoy es un trial de 14 días con 25.000 créditos; descartado para uso continuo.
- **Plug (plug.to)**: es una capa de ejecución (transacciones programables y automatización), no una fuente de datos. Sirve a la idea futura de un automático propio de The Cab, no al historial.
- **Candidatos a probar**: Envio HyperSync (plan gratuito con uso justo, requiere token gratuito, filtra transacciones y logs en Base; trazas en Base sin confirmar) y Blockscout vía clave oficial (acceso desde servidor sin verificar).

## Resultado: Envio HyperSync cubre el descubrimiento (2026-12-06)
Misma wallet vieja y mismo fixture de 534 tx de Moralis (`spike-hypersync.ts`, `spike-hypersync-logs.ts`, solo lectura, plan gratuito):

| Prueba | Resultado |
|---|---|
| Tx de la wallet (`from` o `to`) en la ventana del fixture | **534 de 534, 0 faltantes, 0 extra, comparado hash por hash** |
| Historial completo de la wallet | 790 tx (coincide con el total de Blockscout), en 2 requests y unos 3,5 s |
| Logs por tx (`join_mode: JoinAll`) | 468 tx con logs, 2.869 logs; las 4 tx de muestra coinciden con los recibos de Alchemy (1, 8, 1 y 1 logs) |
| Trazas (internal transactions) en Base | La consulta funciona pero devuelve **0 trazas** aunque la wallet envió cientos de tx en esa ventana: Base no tiene trazas en este endpoint |

**Qué cubre y qué no**
- Cubre: lista completa de tx (incluidas las sin movimiento de activos), campos de la tx (input, estado, bloque) y logs. El motor ya decodifica inputs y logs con su registro de ABIs.
- No cubre: transferencias internas de ETH. Se complementan con `alchemy_getAssetTransfers` categoría `internal` (verificada en el spike: funciona en el plan Free), que da movimientos de valor.
- Sin garantías de servicio: el plan gratuito es "uso justo" y no hay límite numérico publicado; el token de prueba mostró "boosted 30 min".

**Decisión final (2026-12-06)**: Moralis se reemplaza y se **elimina por completo** (no queda como respaldo). HyperSync entra detrás de la interfaz `HistorySource`; si en el futuro hay que cambiar Envio, solo se escribe otro adaptador y se lo elige en `history-source/index.ts`. Implementación y estado en F0-T6.

**Recomendación** (original): reemplazar Moralis en la colección por HyperSync (+ Alchemy para internas y precios) detrás de una interfaz de "fuente de historial", y migrar los ABIs a Sourcify/Blockscout porque el cliente actual usa el endpoint V1 deprecado. Queda como tarea **F0-T6** en [`fases/fase-0`](fases/fase-0-descubrimiento-y-linea-base.md).
