# Baseline 2026-12 (F0-T4)

Captured with `tsx src/server/scripts/analysis-read-model-audit.ts` (read-only) against the configured database on 2026-12-06.

- `read-model-audit-aerodrome-0x0ecd939b.json`: Aerodrome-only reference wallet `0x0ecd…0954` (700 tx). Surfaces: activity 629, deposits 35, governance 71, pools 8, rewards 114, strategies 5.
- `read-model-audit-aero-0xb4cdced6.json`: Aero wallet `0xb4cd…7a10`, first full analysis run **without Moralis** (HyperSync history, run `13a290b2`, local Postgres, 2026-12-06). Surfaces: activity 457, deposits 10, governance 26, pools 3, residuals 19, rewards 24, strategies 5. The script reads `WALLET_ADDRESS` from `.env.local` before its CLI argument, so pass the wallet as an env var. The six audit checks pass, but their expectations are for the old wallet, so treat the pass as non-evidence for this wallet; also the pre-Aero accounting caveats below still apply (the history is mostly pre-migration Aerodrome activity; migration txs are not yet modeled).

## Known differences to label (not regressions)
- Script expectation `5 open / 2 closed pools` is stale: DB shows 8 pools, all `active`, current value ≈ $1.997M, although the wallet moved every asset out on 2026-07-09. Status/value after the transfer-out is a suspected bug (B-3/B-4 family), unverified.
- Lock rows carry ids like `10879930269062516265282` with `lockedAeroAmount: null`; the real lock is #110971. Suspected id derivation bug, unverified.
- `governance_epoch_rows_are_materialized_when_votes_exist` fails: no epoch rows although votes exist.
