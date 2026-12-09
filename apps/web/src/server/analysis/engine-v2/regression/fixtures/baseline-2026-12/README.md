# Baseline 2026-12 (F0-T4)

Captured with `tsx src/server/scripts/analysis-read-model-audit.ts` (read-only) against the configured database on 2026-12-06.

- `read-model-audit-aerodrome-0x0ecd939b.json`: Aerodrome-only reference wallet `0x0ecd…0954` (700 tx). Surfaces: activity 629, deposits 35, governance 71, pools 8, rewards 114, strategies 5.
- `read-model-audit-aero-0xb4cdced6.json`: Aero wallet `0xb4cd…7a10`, first full analysis run **without Moralis** (HyperSync history, run `13a290b2`, local Postgres, 2026-12-06). Surfaces: activity 457, deposits 10, governance 26, pools 3, residuals 19, rewards 24, strategies 5. The script reads `WALLET_ADDRESS` from `.env.local` before its CLI argument, so pass the wallet as an env var. The six audit checks pass, but their expectations are for the old wallet, so treat the pass as non-evidence for this wallet; also the pre-Aero accounting caveats below still apply (the history is mostly pre-migration Aerodrome activity; migration txs are not yet modeled).

## Known differences to label (not regressions)
- Script expectation `5 open / 2 closed pools` is stale: DB shows 8 pools, all `active`, current value ≈ $1.997M, although the wallet moved every asset out on 2026-07-09. Status/value after the transfer-out is a suspected bug (B-3/B-4 family), unverified.
- Lock rows carry ids like `10879930269062516265282` with `lockedAeroAmount: null`; the real lock is #110971. Suspected id derivation bug, unverified.
- `governance_epoch_rows_are_materialized_when_votes_exist` fails: no epoch rows although votes exist.

## Phase 4 comparison (2026-12-08)

Read models were rebuilt in memory from the local database (read-only, no chain calls) with the code before phase 4 (`e0149b8`) and with the phase 4 branch, on the same input.

| Wallet | Difference | Cause |
| --- | --- | --- |
| `0x0ecd…0954` | rebalance rows 32 → 35 (activity 599 → 602) | rebalance rules and token legs (T13, T17) |
| `0x0ecd…0954` | idle balance rows 5 → 2 | idle balance rules (T13) |
| `0x0ecd…0954` | pool current value 162,039.88 → 161,826.47 | U4: the 213.41 of idle balance is shown apart |
| `0xb4cd…7a10` | rebalance rows 69 → 74 (activity 820 → 825) | rebalance rules and token legs (T13, T17) |
| `0xb4cd…7a10` | idle balance rows 8 → 3, idle value 0 → 28,425.42 | idle balance rules (T13). Mostly 0.525 cbBTC in WETH / cbBTC 10; not checked against the wallet |

Deposits, rewards, governance, strategies and pool counts did not change.

The JSON files in this folder are **not** comparable row by row with that run:

- `0x0ecd…0954`: the local database holds 567 transactions up to 2026-06-02 (collected through Moralis), while the baseline was captured with 700. This also explains the two deposits that still look open: no later transaction is stored. Strategy reward value is lower than in the baseline (4,697.68 vs 31,498.52); each current row equals its AERO amount at one price per day, but the baseline has no rows to prove where the difference came from.
- `0xb4cd…7a10`: the history was analyzed again after phases 1 to 3, which added Aero classification (unmapped protocol calls 105 → 5).

