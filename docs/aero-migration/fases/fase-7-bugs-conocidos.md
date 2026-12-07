# Fase 7: Bugs conocidos

**Objetivo**: cerrar los problemas detectados en las pruebas que se dejaron para el final.
**Depende de**: F6. Es la última fase.

## Tareas

### F7-T1 Pools básicos en la lectura en vivo (antes F5-T7)
- Faltó en F1. Mostrar en Overview las posiciones de pools básicos (volátiles y estables) de Aero, en la wallet o en su gauge, incluidas en los totales.

### F7-T2 Locks en una sección propia de Overview
- Hoy el lock aparece como una posición más. Debe salir de la lista de posiciones y mostrarse en una sección de locks.

### F7-T3 Transacciones por agregadores u otras plataformas
- Una transacción hecha fuera de Aero puede quedar sin clasificar y no mover los saldos. Se observó con transacciones sintéticas; no se confirmó en las wallets de referencia.
- Evaluar una conciliación de saldos de todas las plataformas: comparar los saldos reconstruidos con los saldos on-chain y mostrar las diferencias, sin inventar su origen.

## Criterios de salida
- [ ] El pool básico de la wallet de referencia aparece en Overview con su valor.
- [ ] Los locks se ven en su sección y no como posiciones.
- [ ] Decisión tomada sobre la conciliación; si se implementa, las diferencias de saldo quedan visibles.
