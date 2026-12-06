# Baseline 2026-12 (F0-T4)

Captured with `tsx src/server/scripts/analysis-read-model-audit.ts` (read-only) against the configured database on 2026-12-06.

- `read-model-audit-aerodrome-0x0ecd939b.json`: Aerodrome-only reference wallet `0x0ecd…0954` (700 tx). Surfaces: activity 629, deposits 35, governance 71, pools 8, rewards 114, strategies 5.
- The Aero wallet `0xb4cd…7a10` has **no analysis rows** yet (0 surfaces); its baseline needs an analysis run first.

## Known differences to label (not regressions)
- Script expectation `5 open / 2 closed pools` is stale: DB shows 8 pools, all `active`, current value ≈ $1.997M, although the wallet moved every asset out on 2026-07-09. Status/value after the transfer-out is a suspected bug (B-3/B-4 family), unverified.
- Lock rows carry ids like `10879930269062516265282` with `lockedAeroAmount: null`; the real lock is #110971. Suspected id derivation bug, unverified.
- `governance_epoch_rows_are_materialized_when_votes_exist` fails: no epoch rows although votes exist.
