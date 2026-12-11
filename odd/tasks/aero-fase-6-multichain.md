# Aero fase 6 (part 2): multichain

Objective: treat the wallet as one across every chain Aero supports (F6-T1..T4), and close the Ethereum legs of the bridge sequence.
Branch: `aero/fase-6-multichain` from `upgrades`. Delivery: one PR to `upgrades`. Runner: `node --experimental-test-module-mocks --import tsx --test` (from `apps/web`).

## Specs

- S1 (F6-T1, verbatim): "Obtener la lista y los contratos por cadena de fuentes oficiales y verificarlos on-chain. Sin lista escrita de memoria."
- S2 (F6-T1, verbatim): "Verificar qué cubren la fuente de historial (HyperSync), el RPC y la fuente de precios en cada una."
- S3 (F6-T2, verbatim): "Actualizar el alcance \"on Base\" de specs/017-aero-protocol-support/ y revisar las specs que limitan la conciencia de cadena a la persistencia (specs/010-deposits-lifecycle/)."
- S4 (F6-T3, verbatim): "Configuración de cadenas en un solo lugar; catálogo de pools y gauges, historial, clasificación y contabilidad por `chainId`."
- S5 (F6-T4, verbatim): "Listar las posiciones y los locks de la wallet en cada cadena soportada, indicando la cadena."
- S6 (F6-T4, verbatim): "Si una cadena no responde, mostrarla como no disponible, sin ocultar el resto."
- S7 (exit criterion, verbatim): "Lista de cadenas y contratos con evidencia."
- S8 (exit criterion, verbatim): "Posiciones y locks de todas las cadenas soportadas visibles en la wallet de referencia."
- S9 (exit criterion, verbatim): "La secuencia completa cuadra: los saldos de cbBTC y USDC en ambas cadenas coinciden con la cadena y ninguna entrada suma capital aportado." (Ethereum legs: tx 2 and tx 3 of the phase table.)
- S10 (exit criterion, verbatim): "Los totales por cadena suman el total de la wallet."

## Tasks

| ID | Specs | Route | Status | Commit |
|---|---|---|---|---|
| T1 | S1, S2, S7 | inline (research by one read-only web worker, parent spot check) | in progress | |
| T2 | S3 | inline | pending | |
| T3 | S4 | inline | pending | |
| T4 | S5, S6, S8, S10 | inline | pending | |
| T5 | S9 | inline | pending | |

## Log

- L1 (user, 2026-12-11): "Objetivo: que The Cab trate la wallet como una sola a través de todas las cadenas que soporta Aero."
- L2 (2026-12-11): route. Research of official sources was delegated to one read-only worker (mapping trigger: many web lookups); the parent spot-checked `Voter.chains()` on Base (returns 8453, 10, 1, 42161, 57073, 4663, 5042, 99901) and `NPM.factory()` on Ethereum (returns the CLFactory `0xf4fd…14c2` listed in app.aero.xyz/docs/security). All writes are inline: no writer trigger (one sequential behavior chain, no parallel units).
