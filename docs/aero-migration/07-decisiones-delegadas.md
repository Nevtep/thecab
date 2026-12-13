# 07 · Decisiones delegadas (2026-12-11) y guía de prueba

El 2026-12-11 el usuario delegó las decisiones pendientes: decidir por criterio y specs, y fundamentar. Esta es la lista. Cada decisión vive también en la lista de decisiones de su spec y en el PR que la implementó. Regla usada en todas: **ante evidencia faltante, el dato queda `unresolved`, parcial o no disponible, con código de razón** (`AGENTS.md`); nunca un valor inventado.

## Decididas por el usuario (no se reabren)
- AERO viejo y nuevo son el mismo token; el AERO sin vender pasa 1:1 y conserva su break-even.
- USD en Base = USDC, USDT, DAI (lista propia, contrastada con DefiLlama). EURC no es dólar.
- Ventas de AERO ganado: orden de llegada (FIFO por claim).
- Staking y Autopilot no cambian el break-even; todo token enviado fuera de la wallet es un retiro y cuenta como vendido al precio de la transferencia; lo que falta por recuperar se reduce.
- Pagos de Autopilot: ingreso de Gobernanza sin break-even, tipo "Autopilot".
- Break-even de capital incluye recompensas pendientes (AERO y comisiones), con desglose "con / sin pendientes".

## Decididas por mí, con fundamento

| Tema | Decisión | Por qué |
|---|---|---|
| Spec 021 D7 | El motor guarda los `Withdraw.amount0/amount1` del wrapper; la IL de estrategia con AERO usa el único log del wrapper pagado a la wallet | Sin ese dato la salida con AERO no se puede calcular sin adivinar. Varios logs, otro receptor o cantidades que no cuadran quedan `unresolved` |
| Spec 021 D1 | Misma etiqueta "Impermanent loss" que los depósitos, con nota de qué incluye la cifra de la estrategia | Columnas iguales en toda la vista; la nota evita sobre-interpretar |
| Spec 021 D2/D3 | Estrategias fuera de los bloques de pool y del break-even global | Aero no tiene estrategias hoy; la cifra de un vault incluye efectos internos que no se separan, y mezclarla rompería "reward de estrategia ≠ reward de depósito" (`AGENTS.md`) |
| Spec 021 D4/D6 | D4 queda "no verificado"; D6 aceptado como brecha de cobertura documentada | No hay transacciones Mellow de referencia en el repo; la cobertura parcial está marcada en la nota |
| Spec 020 Q7 | El break-even de capital por opción usa las FR-014/FR-015 ya implementadas | Era lo único que seguía en `break_even_price_not_implemented` |
| Spec 020 Q3 | Fuera de rango, no cerca, vol 24 h ≥ σ* y vol 7 d ≤ σ*: se aplica la fila "volatilidad sobre break-even" y se avisa que la ventana de 7 días discrepa | La prueba de "cerca" y la chance de toque ya usan 24 h: manda la ventana corta; sin badge nuevo |
| Spec 020 Q5 | Ventana de volatilidad con la última hora guardada de más de 6 h = faltante (`volatility_window_stale`) | El worker guarda precios horarios; más viejo no describe el estado actual |
| Spec 020 Q2, Q4, Q6, Q9, Q10, Q11 | Se mantienen como estaban implementadas | Coinciden con el caso de referencia de la spec; cambiarlas era inventar |
| Spec 020 Q8 | Salir y reclamar siguen deshabilitados (`action_not_in_rebalance_plan`) | Pertenecen al constructor de planes de la fase 8, con firma manual; no se arriesga en esta ronda |
| Spec 022 historial | Nueva superficie `asset_quantities` (cantidad diaria por activo, cadena y wallet) | Sin ella FR-001 y FR-005 no existen; sigue el patrón de `balance_check`, sin migración |
| Spec 022 LP | Dentro de un pool abierto la cantidad es la del último evento, marcada `asset_quantity_position_basis` | Reconstruir el desplazamiento entre eventos sería una regla inventada y necesita RPC histórico |
| Spec 022 locks | El AERO en staking se excluye y se marca | Entrar a staking parecería una pérdida |
| Spec 022 sombra | Un retiro pagado en un token que la sombra no tenía → `unavailable` | Elegir otro token a vender sería heurística |
| Rutas viejas del Overview | Ahora exigen la wallet de la sesión (401 si no) | Exponían contabilidad y gastaban cuota RPC; una sola regla para toda ruta con datos de wallet |
| Cifras de AERO | Se mantienen separadas "AERO retenido", "en staking" y "pendiente" | Tienen liquidez y fuente distintas; la fórmula las suma y lo dice |
| Vocabulario | Landing dice "asignaciones"; la etiqueta de respaldo dice "Staked AERO" | Sin evidencia de versión no se puede afirmar veAERO |
| Spec 018: bridgeado, claim compartido, pares con AERO, nombres de estados | Se mantiene lo implementado (parcial / `unresolved` / `unavailable`) | No hay evidencia que ordene un claim entre depósitos ni regla para resolver AERO volátil con recompensa en AERO |
| Spec 018 FR-016: una cadena, dust | Por cadena (identidad con `chainId`); activos con exposición positiva tienen fila | `AGENTS.md` exige `chainId` en toda identidad |
| Spec 019 rango en vivo | Sigue sin lectura en vivo del reparto | Falta confirmación on-chain de la fórmula; sin ella sería una heurística |

| UX de tablas | Un solo panel lateral `CabDetailSheet` (foco atrapado, Esc, flechas anterior/siguiente) en Positions, Pools, Rewards, Activity, Governance y Strategies; la fila entera se activa con clic o Enter/Espacio; el estado vive en la URL | El detalle inline obligaba a scrollear para verlo; un patrón único lo resuelve y la lista queda visible. El panel de rebalanceo (firma manual) no se tocó |
| UX en pantallas angostas | El panel ocupa toda la pantalla en vez de redirigir a la página completa | Mantiene la lista debajo y el botón atrás lo cierra; `/positions/<key>` sigue como "abrir en pantalla completa" (enmienda a spec 019 FR-015) |

## No cubierto ni verificado
- Pantallas nuevas en navegador con sesión real (requieren login). El panel lateral solo se probó en la página pública del design system.
- Wallet de referencia de las specs 020 y 021 y casos Mellow.
- Reglas de rebalanceo de la fase 8 (firma manual del usuario).
- Habilitar las 7 redes no-Base de Alchemy, mensajes de bridge, retorno histórico de pool migrado.

## Cómo probarlo localmente
```bash
git fetch && git checkout upgrades && git pull
pnpm install
cd apps/web && pnpm run test:unit && pnpm exec tsc --noEmit -p . && pnpm run i18n:check
```
Después de un re-análisis de la wallet aparecen las superficies nuevas (`asset_quantities`, resumen de AERO ganado). Hasta entonces se ven "no materializado" o "desactualizado", no ceros.
