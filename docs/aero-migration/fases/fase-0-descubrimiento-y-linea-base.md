# Fase 0: Descubrimiento Aero y línea base

**Objetivo**: saber con evidencia qué contratos y transacciones usa Aero, y fijar una línea base de la app actual para detectar regresiones.
**Riesgo**: bajo (docs, fixtures y scripts).
**Gate**: F1 y F2 no empiezan sin F0-T1 y F0-T2.

## Tareas

### F0-T1 Identificar las tx de Aero con tus transacciones reales
- Entrada tuya: hashes de tus transacciones de migración (tokens AERO/VELO, posiciones LP, locks) y 1–2 tx de uso normal en Aero (mint, stake, claim, vote).
- Para cada tx: decodificar input y logs, anotar contrato, función, eventos, ¿cambia `tokenId`?, ¿cambia gauge?, ¿qué token entra y sale?
- Verificar el ABI en Basescan (código verificado) y contrastar con documentación oficial si existe.
- **Salida**: `docs/aero-migration/contratos-y-tx-aero.md` con la tabla de categorías de [02-decision](../02-decision-estado-actual-en-vivo.md#transacciones-a-identificar-a-completar-con-tus-tx-reales-en-f0) completada o marcada "sin evidencia".
- **Hecho cuando**: cada categoría tiene tx de ejemplo, contrato, selector/evento y fuente de verificación, o está marcada sin evidencia.

### F0-T2 Registro versionado de contratos
- `apps/web/src/server/protocol-positions/protocolMetadata.ts` ya concentra direcciones de Aerodrome; extenderlo (o crear `protocols/registry.ts`) con `protocolVersion` (`aerodrome` | `aero`), dirección, ABI, bloque de inicio y de fin de vigencia.
- Nada hardcodeado fuera del registro. Lo no verificado queda como `TODO` bloqueante, no como una dirección de fuente secundaria.
- **Tests**: lookup por dirección y bloque; contratos sin versión rechazados.

### F0-T3 Spec: enmienda acotada para estado actual en vivo
- Decisión tomada: enmendar `AGENTS.md`/`specs/016` solo para rutas de *estado actual*; el resto sigue DB-only. Escribir la enmienda y `specs/017-aero-protocol-support/` (spec, plan, tasks) enlazando estos documentos.
- Comprobar si el endpoint de posiciones DeFi de Moralis cubre Aero/Slipstream (cierra la duda de fuente; la fuente por defecto es RPC Alchemy).
- Definir caché Redis y degradación a último valor de DB.

### F0-T4 Línea base de la app actual
- Wallets de referencia: la de las 533 tx, una con estrategias y una sin stake.
- Script reproducible `baseline:capture` que guarda los valores de cada pantalla y las filas de read models como JSON versionado en `engine-v2/regression/fixtures/baseline-2026-12/`.
- Cada diferencia conocida se rotula con su ID de bug (B-*, POOL-*, DEP-*…) para separar "bug esperado" de "regresión".
- **Hecho cuando**: dos corridas seguidas dan el mismo JSON.

### F0-T5 Verdad on-chain
- Para cada posición de las wallets de referencia, en un bloque fijo: `positions`, `slot0`, `earned`, saldos. Para 10–15 tx representativas: resultado contable esperado escrito a mano.
- **Salida**: `fixtures/truth-set-2026-12/*.json` con bloque, fuente y valor esperado por campo.

### F0-T6 Fuente de historial sin Moralis (adaptador HyperSync)
- Motivo y evidencia: [`07-spike-fuente-de-historial.md`](../07-spike-fuente-de-historial.md). Moralis Data API ya no es accesible; HyperSync reproduce las 534 tx de referencia sin diferencias.
- Alcance: interfaz `HistorySource` con adaptador HyperSync (tx, logs, bloque y timestamp), movimientos internos de ETH vía `alchemy_getAssetTransfers` (`internal`), y el normalizador al formato que ya consume el motor (`MoralisDecodedTransaction`, sin cambiar el motor); ABIs desde Sourcify/Blockscout en lugar del endpoint V1 de Basescan.
- Reglas: ninguna tx puede perderse en silencio (conteo contra la fuente secundaria cuando exista); paginación por `next_block`; límites de uso y reintentos 429/503; token en variable de entorno, nunca en logs.
- **Tests**: regresión contra el fixture de Moralis (534 tx: mismos hashes, mismos logs en las muestras), caso 429/503, caso sin token.
- **Decisión (2026-12-06)**: Moralis se **reemplaza y elimina por completo**, no se deja como respaldo. Toda operación de datos de proveedor va detrás de una interfaz neutral, de modo que cambiar Envio sea solo escribir otro adaptador.
- **Hecho cuando**: el análisis completo de la wallet nueva corre sin Moralis.

**Estado de implementación**
- Hecho: `apps/web/src/server/history-source/` (`types.ts` = contrato `HistorySource`; `hypersync.ts` = adaptador; `normalize.ts` = mapeo puro al formato del motor; `alchemy-internal-transfers.ts`; `index.ts` = único lugar donde se elige el proveedor, `getHistorySource()`). La colección (`engine-v2-collection.task.ts`) y la finalización usan la interfaz; `source_provider` y `source_endpoint` salen del adaptador (`hypersync`). Metadata de tokens ahora vía `alchemy_getTokenMetadata` y el origen de locks (transferencias del NFT) vía `HistorySource.findNftTransfers`.
- Verificado contra el fixture de 534 tx (`verify-history-source.ts`): 534/534 presentes; estado, timestamp, fee (incluye `l1_fee`), valor y cantidad de logs idénticos. Diferencia conocida: Moralis duplicaba como `internal_transactions` el valor de nivel superior de las tx recibidas; el adaptador solo emite transferencias internas reales (Alchemy), y el valor de nivel superior ya llega en `tx.value`.
- Pendiente para eliminar Moralis del todo (no se puede borrar antes porque Overview todavía lo usa): `providers/moralis/*` y su uso en `overview/getRecentOverview.ts` (saldos, historial reciente, posiciones DeFi), flags `moralis*` y reason codes de asset-trust (+ i18n), `MORALIS_API_KEY`/`TRIGGER_QUEUE_MORALIS_CONCURRENCY`, cola `moralis`, `moralisChain`, default `"moralis"` de `source_provider` (migración), scripts de smoke. El reemplazo de Overview es la lectura en vivo de la Fase 1 (Alchemy RPC + DB), y el de asset-trust requiere definir qué señal de spam se usa sin Moralis (hoy Alchemy no entrega ninguna; queda "no evaluado", nunca inventado). Se borra todo junto cuando Fase 1 deje Overview sin Moralis.
- Pendiente: ABIs desde Sourcify/Blockscout (cliente Basescan V1 roto), prueba de punta a punta con la wallet nueva.

## Riesgos
| Riesgo | Mitigación |
|---|---|
| No hay documentación oficial de Aero | Las tx reales y el código verificado son la fuente; lo no demostrable queda "sin evidencia" |
| Wallets de referencia sin casos de borde | Fork local (anvil) con wallets sintéticas, nunca fondos reales |
