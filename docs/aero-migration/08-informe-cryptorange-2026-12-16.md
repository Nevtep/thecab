# Informe: lo nuevo de CryptoRange y qué conviene llevar a The Cab

Fecha: 2026-12-18
Fuente: `brugiafredo/cryptorange-web`, de `226810e` (2026-12-03) a `919c566` (2026-12-16), 73 commits, sin `research/`, `bot/`, `apps/mac` ni tests. Continúa a `01-informe-calculos-the-cab-vs-cryptorange.md`.

## 1. Qué agregó Carlos

| # | Función | Qué ve el usuario | Base de datos |
|---|---|---|---|
| 1 | Libro de operaciones (`ops.js`) | Una fila por NFT de apertura a cierre: puesto, generado, impermanencia, neto, efecto precio, contra lo que pusiste | Eventos on-chain (NPM, gauge, `ClaimRewards`) y precios horarios anclados al `slot0` del pool |
| 2 | Costos reales | Gas (incluye L1 fee) y costo de swaps por operación | Recibos; swaps solo en la misma tx y el mismo pool |
| 3 | Operaciones: gráfico y filtros | Ganancia acumulada, mejor/peor punto, drawdown; filtros por par, ancho, duración y período | Libro (1) |
| 4 | Estadísticas: ¿ganaste plata? | Capital inicio→fin contra USD, ETH, BTC y contra no tocar nada | Snapshots horarios de capital, flujos de la wallet, libro |
| 5 | Analítica | Cascada ingresos → IL → gas/swaps → neto; cortes por ancho y duración; tesorería AERO (qué hubiera pasado pasando cada cobro a USDC/PAXG/ETH/BTC) | Libro y precios al momento del cobro |
| 6 | Cuánto rinde (por posición) | Ganado, $/1.000/día, paga ahora vs promedio del pool, neto actual | Registro de ganancias y libro |
| 7 | Ingresos vs impermanencia | Gráfico por posición en 1m/5m/1h/1d | `gauge.earned()` en bloques históricos y modelo de IL con velas de Coinbase |
| 8 | Semáforo de entrada | Conviene / Cuidado / Esperar, ancho para ~2 días adentro | Modelo de paseo aleatorio y umbrales sacados de las ganadoras y perdedoras del usuario |
| 9 | Pools | Pago real por ancho de rango por $1.000, promedios de 7 y 30 días, pago por día, filtro «según lo que me fue bien» | `rewardGrowthGlobalX128` del pool y valor de una unidad de liquidez en el rango |
| 10 | Swaps | Pool que más paga para el monto real; precio de referencia fresco (60 s) | Cotización de cada pool |
| 11 | Ganancias a PAXG | Cobrar AERO a USDC, PAXG o dejarlo en AERO | Ruta fija con pool USDC/PAXG verificado |
| 12 | Widget iPhone y vista reducida | Neto en curso, neto histórico del pool, neto global | Libro (1) |
| 13 | MCP de solo lectura | Un agente consulta estado, operaciones, resumen y pools | Caché, sin reescanear la cadena |
| 14 | Seguridad | Sesión por cookie HttpOnly, ACCESS_KEY obligatoria, cuotas por ruta | — |
| 15 | Refresco estable | No redibuja si no cambió nada ni mientras el usuario interactúa | — |

## 2. Qué ya tiene The Cab

- Contabilidad por flujos de toda la wallet, en cantidades de activo (spec 022): más completa que el libro de CryptoRange, que solo mira posiciones.
- Break-even de AERO (spec 018), también para estrategias (spec 021).
- Vista unificada de posiciones (spec 019) y panel de decisión fuera de rango (spec 020).
- Rebalanceo en una transacción (fase 8).
- Gobernanza, staking y Autopilot como ingreso; recompensas por dueño explícito; actividad.
- Estado actual en vivo por RPC con caché de 45 s.

## 3. Mejoras propuestas para The Cab

Ordenadas por valor y por qué tan exacto es el dato. Las de la tabla A salen de la cadena; las de la tabla B son modelos o estimaciones y, por `AGENTS.md`, necesitan tu aprobación antes de implementarse.

### A. Datos exactos

| Prioridad | Mejora | Por qué | Dónde en The Cab |
|---|---|---|---|
| 1 | **Resultado por operación** (apertura → cierre de cada NFT): generado, impermanencia, costos, neto, contra lo que pusiste | Es lo que Carlos usa como fuente única para todo. The Cab ya tiene los eventos clasificados pero muestra resultados por pool y por wallet, no por operación | Nuevo read model sobre el engine v2; pantalla Posiciones |
| 2 | **Costos reales por operación**: gas con L1 fee y costo del swap del rebalanceo | Hoy el neto no descuenta lo que cuesta rebalancear. Con el rebalanceo propio (fase 8) The Cab conoce exactamente sus swaps, sin la limitación de «misma tx» de CryptoRange | Engine v2, accounting |
| 3 | **Pago actual del pool por $1.000 según el ancho**, desde `rewardGrowthGlobalX128`, mientras el precio esté dentro del rango | Mejor que el APR del pool: dice cuánto paga *tu* ancho de rango hoy. Sirve al panel de decisión y al rebalanceo para elegir rango. Se muestra con esa condición; los promedios de 7/30 días van en B | Lector de estado actual; panel de decisión; panel de rebalanceo |
| 4 | **Ganancia acumulada con drawdown** y filtros por par, ancho y duración | Responde «¿mi estrategia de rebalanceo funciona?» de un vistazo | Overview o Posiciones, sobre (1) |
| 5 | **Tesorería AERO**: qué hubiera valido cada cobro si se pasaba a USDC/ETH/BTC en el momento | Encaja con la idea de cantidades de spec 022 y con el break-even; los precios históricos ya están guardados | Pantalla de recompensas |
| 6 | **Elegir el pool con mejor salida para el monto** y re-leer `slot0` antes de firmar | Mejora directa del rebalanceo (fase 8): menos impacto de precio | `features/rebalance` |
| 7 | **No redibujar si los datos no cambiaron** | Evita saltos durante el refresco del estado en vivo | Queries del overview |

### B. Modelos y estimaciones (requieren aprobación)

| Mejora | Qué asume | Riesgo |
|---|---|---|
| Semáforo de entrada y ancho para ~2 días adentro | Volatilidad sin tendencia (paseo aleatorio); umbrales 1,2 / 1,0 y límite de σ entre ganadoras y perdedoras | Da una señal con apariencia de certeza que es un modelo |
| Promedios de pago 7/30 días por ancho de rango, valuados al AERO promedio | El crecimiento global de recompensas no dice cuánto cobró un rango concreto si estuvo fuera de precio parte del período; supone que estuvo siempre dentro | Sobrestima el pago de rangos angostos |
| Captura %, mes estimado, recompensas prorrateadas | Proporciones y proyecciones | Números inventados si se muestran sin etiqueta |
| Detección de cobro por caída del 98 % y filtro de snapshots que saltan 35 % | Umbrales arbitrarios | Contradice «no inventar heurísticas» |

Si se adopta alguna de B, debe mostrarse con etiqueta «estimado» y su supuesto, como hace CryptoRange en los tooltips.

### C. Fuera de alcance por ahora

- Cobrar a PAXG: es una escritura on-chain nueva; conviene después de estabilizar el rebalanceo.
- Widget de iPhone y MCP de solo lectura: útiles, pero requieren tokens de acceso propios y una revisión de seguridad.

## 4. Recomendación

Empezar por A1 + A2 como una sola spec («resultado por operación»): es la base que hace posibles A4, el neto del widget y cualquier semáforo futuro, y The Cab ya tiene los eventos para calcularlo exacto. Después, A3 dentro del panel de decisión y del rebalanceo.
