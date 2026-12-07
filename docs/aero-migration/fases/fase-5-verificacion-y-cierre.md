# Fase 5: Verificación y cierre

**Objetivo**: demostrar que los valores son correctos en todas las pantallas y cerrar el trabajo con evidencia.
**Depende de**: F3 y F4.

## Verificación en tres vías

Para cada wallet de referencia y entidad (depósito, estrategia, pool, lock):
1. **On-chain directo** (F0-T5): cantidades y estado en un bloque fijo.
2. **Contabilidad** (F3): valores derivados de eventos.
3. **Transacciones reales**: comparación con Basescan de las tx representativas (hash, bloque, montos de logs).

Pasa si las cantidades coinciden exactamente y el USD coincide dentro del error de precio, explicado por escrito.

## Tareas

### F5-T1 Regresión determinista
- Reutilizar `engine-v2/regression/*` (fixtures, `known-bugs-regression`, `read-model-regression`). Añadir un caso por bug B-* confirmado y por ID de UI, los invariantes de F3-T9, y las reglas de `AGENTS.md`: pool = depósitos + estrategias, deposit solo sus rewards, strategy solo sus rewards.
- Incluir los casos de Aero de F2 y el historial de Aerodrome intacto.

### F5-T2 Diferencial contra la línea base
- Repetir `baseline:capture` y generar `diff-baseline-vs-actual.md`: por pantalla, valor antes/después y el ID que lo explica o "SIN EXPLICAR".
- **Criterio**: cero diferencias "SIN EXPLICAR".

### F5-T3 Costo y rendimiento de la lectura en vivo
- Medir llamadas RPC por carga de pantalla, latencia del snapshot (caché fría y tibia) y cuota proyectada. Umbrales a fijar contigo antes de medir.
- Si no se cumplen: activar la alternativa de F0-T3 (snapshot refrescado por Trigger y leído de DB).

### F5-T4 Firma manual
- Checklist por pantalla en `specs/017-aero-protocol-support/quickstart.md`: wallet conectada, valores contra Basescan y la UI de Aero, rangos, abierto/cerrado, locks, rebalanceo, cobertura parcial, historial de Aerodrome. Evidencia: capturas + hashes.
- Sin tu firma no se marca completa la fase.

### F5-T5 Verificación independiente
- Un verificador distinto de quien escribió el código ejecuta las sondas de F5-T1/T2 sobre el feature completo y devuelve veredicto por requisito. Una ronda de corrección de bloqueantes y un re-chequeo limitado a ellos; lo que siga abierto se reporta como "Necesita tu decisión".

### F5-T6 Documentación
- Actualizar `AGENTS.md` (plan activo → spec 017), docs de contratos de Aero y el `quickstart`; cerrar los ítems del informe de bugs con su commit.

### F5-T7 Pools básicos en la lectura en vivo (faltó en F1)
- Mostrar las posiciones de pools básicos/volátiles de Aero (en la wallet o en su gauge) en la lectura de estado actual, incluidas en los totales de Overview.

## Criterios finales
- [ ] Tres vías concilian en las wallets de referencia.
- [ ] Diferencial sin "SIN EXPLICAR".
- [ ] Rendimiento de lectura en vivo dentro de los umbrales, o alternativa activada.
- [ ] Firma manual en todas las pantallas.
- [ ] Verificador sin bloqueantes abiertos.
