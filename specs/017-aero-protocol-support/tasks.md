# Tasks 017

Source of truth for tasks: `docs/aero-migration/fases/fase-0…fase-5`. Status:

- [x] F0-T1 Contracts and tx evidence (`docs/aero-migration/contratos-y-tx-aero.md`)
- [x] F0-T2 Versioned contract registry (`apps/web/src/server/protocols/registry.ts`, tests)
- [x] F0-T3 Spec amendment and this spec
- [~] F0-T4 Baseline: Aerodrome wallet captured (apps/web/src/server/analysis/engine-v2/regression/fixtures/baseline-2026-12); Aero wallet captured after the first HyperSync-based run
- [~] F0-T5 On-chain truth set: balances, NFT holdings and 15 receipt-derived txs captured (apps/web/src/server/analysis/engine-v2/regression/fixtures/truth-set-2026-12); gauge stakes, slot0/earned pending verified gauge ABIs (F2-T0)
- [~] F0-T6 History source without Moralis (HyperSync adapter): `history-source/` module, collection, token metadata and NFT transfers done and verified against the 534-tx fixture; remaining Moralis code is only used by Overview and is removed together with F1 — see docs/aero-migration/07-spike-fuente-de-historial.md
