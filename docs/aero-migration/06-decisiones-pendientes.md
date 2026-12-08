# 06 · Decisiones pendientes del usuario

Cada una trae causa, propuesta (por defecto) y qué bloquea. Si aceptás todas las propuestas, alcanza con decir "ok a todo".

| # | Decisión | Causa | Propuesta | Bloquea |
|---|---|---|---|---|
| D1 | ~~Enmienda~~ **APROBADA 2026-12-06** — Enmienda de `AGENTS.md`/`specs/016` | Pediste lectura en vivo; hoy la spec dice rutas de request DB-only. Es tu spec, no la cambio sin tu OK explícito | Aprobar enmienda **acotada a estado actual** (valor, rango, AERO pendiente, locks); historial y contabilidad siguen DB-only | F0-T3, F1 |
| D2 | Comportamiento si el RPC falla o tarda | El vivo depende de Alchemy; sin plan B la pantalla queda vacía | Caché Redis 45 s por dirección y bloque; si falla, mostrar el último valor de DB con su edad y aviso | F1 |
| D3 | Umbral del análisis automático al login | Hoy `ANALYSIS_STATUS_STALE_DAYS=7`; pediste 24 h | 24 h, modo `incremental`, solo si no hay run activo; indicador "actualizando" sin bloquear | F1-T6 |
| D5 | Credenciales para depurar y desplegar | No hay `.env` en el worktree ni `vercel link`; la CLI de Trigger no está instalada | Vos creás un `.env.local` de **dev** y linkeás Vercel; yo no pido claves por chat. Despliegues siguen por push a `main` | Logs, F0-T4/T5 |
| D6 | Wallets de referencia (fixtures) | Q7 sin cerrar y falta una wallet que use gauges/NPM **directo** post-migración (CryptoRange-style) | Fixtures: vieja `0x0eCD…0954` (solo Aerodrome, 700 tx), nueva `0xB4cD…7a10` (Aero), una wallet con estrategias y una con interacciones directas si me pasás alguna. Sin esta última, las directas de Aero se prueban solo con ABIs | F0-T4, F2-T6 |
| D7 | Estrategias Mellow en Aero (Q5) | Retiraste todo el 2026-10-15; no sé si Aero las mantiene | Mantener las pantallas de Estrategias para historial; ocultar el bloque "activas" si no hay | F4 |
| D8 | Cómo mostrar la migración en la UI | Lock, AERO y LP cambian de id/contrato; no es aporte ni retiro de capital | Evento neutro "Migrado a Aero" enlazado por evidencia on-chain (`migrated_from`), con el sobrante devuelto (0.162 WETH, 547 USDC) como retiro de principal, no como reward | F2-T3, F3 |
| D9 | Precio del AERO anterior a la migración | Hay dos tokens (legacy `0x9401…`, nuevo `0x3f5b…`), 1:1 solo desde `LiquidMigrated` | Pedir precio del legacy antes del 2026-10-22 y del nuevo después; mismo activo económico solo desde el evento | F3 |
| D10 | Herramientas externas para F2-T0 | Para la tabla de comandos del Metarouter puede hacer falta decompilar | Autorizar leer fuentes en Basescan/Blockscout/GitHub y usar un decompilador público (solo se envían direcciones de contratos públicos, nunca datos tuyos) | F2-T0 |
| D11 | Nombres y copy | "Aero" vs "Aerodrome (legacy)" en pantallas, es/en | Rótulo "Aerodrome (legacy)" solo en entidades pre-migración; el resto "Aero" | F4 |
| D12 | Estrategia de entrega | El trabajo supera 400 líneas por mucho; las reglas piden elegir cadena de PRs | `feature-branch-chain` (una rama de integración, PRs por fase hacia ella, un merge final a `main`) para no desplegar Aero a medias, porque `main` despliega solo | Empezar F0 |
| D13 | Orden de arranque | F1 y F2 pueden ir en paralelo | F0 → F2-T0 y F1 en paralelo → F3 → F4 → F5 | Empezar |

## Ya decidido (no se reabre)
- Se mantienen Trigger y Postgres; Moralis se reemplaza por `HistorySource` (HyperSync, decisión F0-T6); el accounting se arregla en su lugar.
- Solo cuenta el AERO recibido por tu wallet en `claimEmissions`; el Splitter (`0x9Beb95…`) no es tuyo.
- Historial Aerodrome se mantiene (`protocolVersion`).
- Metarouter y selectores desconocidos: `unresolved`, nunca adivinados.
- Cuentas multi-dirección y backtrace: **fuera del plan actual**, funcionalidad opcional futura.

## Respuestas del usuario (2026-12-06) — todas las decisiones cerradas
- D1 aprobado (enmienda acotada a estado actual). D2 ok (caché 45 s, degradar a último valor con edad). D3 ok (24 h, incremental). D5 la `.env.local` ya existe en el root del repo principal con variables de Neon (comentadas); se usa sin exponer valores. D6 se pide una wallet con interacciones directas a Carlos (usó CryptoRange); además **las interacciones directas pasan a "nice to have"** y pueden probarse solo con ABIs. D7 ok: las estrategias automáticas de Mellow **todavía no existen en Aero**; se integran cuando las habiliten. Un "automático propio de The Cab" queda como idea futura fuera del plan. D8 ok (ver herramienta elegida en F2-T0). D9, D10, D11 ok. Las fases las implementa Claude con revisión del usuario.
- Fuera del plan actual: cuentas multi-dirección y estrategias automáticas.
- 2026-12-07: las interacciones directas NPM/gauge (F2-T6) **entran en la Fase 2**. Wallet de referencia aportada por Carlos para estas interacciones: `0x8d23…bbC8` (todavía sin analizar).
