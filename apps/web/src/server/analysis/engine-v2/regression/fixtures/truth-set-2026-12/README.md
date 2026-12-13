# Truth set 2026-12 (F0-T5)

Captured with `tsx src/server/scripts/truth-set-onchain.ts <wallet> <out>` (read-only, Base RPC, fixed block recorded in each file). Values come from the node (`eth_call`, receipts), not from the engine or HyperSync.

- `onchain-aero-0xb4cdced6.json`: Aero wallet, block 67034614. Free balances (ETH, AERO new/legacy, USDC, WETH, cbBTC), NFT holdings in the 4 NPM/VotingEscrow contracts, and 15 representative txs (one per selector) with receipt-derived ERC-20 net deltas and NFT moves for the wallet.
- `onchain-aerodrome-0x0ecd939b.json`: old wallet, same method: everything moved out (all balances and NFTs zero except dust ETH).
- `cl-positions-base.json` (2026-12-11): 22 Aero CL positions held by gauges (no wallet involved), each with `positions`, `slot0` and the amounts `decreaseLiquidity` returns when simulated from the owner gauge at the recorded block. Tested in `src/server/live/clMath.truthSet.test.ts`.

## Known limits (not hand-waved)
- NFTs staked in gauges are held by the gauge, so `balanceOf` hides them; `slot0`/`earned`/gauge stakes need the gauge ABIs (unverified, F2-T0). New VotingEscrow lock detail is not read (ABI unverified).
- Tx deltas are receipt-derived, not hand-written accounting; they give the expected asset movements, not cost basis or classification.

## Baseline vs truth (Aero wallet, first run)
| Item | Engine baseline | On-chain | Verdict |
|---|---|---|---|
| Governance lock | 1 lock, legacy VE `0xebf4…` #110971, `active`, amounts null | legacy VE balance 0; new VE `0xBF79…` holds #10137 | Engine misses the Aero lock and keeps the legacy one active (migration not modeled) |
| Pools | 3 rows; two "Unresolved pool" keyed by token addresses (AERO new/legacy); `USDC / AERO Volatile` active, value 0 | no free NPM positions in either version | Token addresses are being treated as pools (bug); active status unverified (v2 LP/gauge stake not read) |
| Free balances | not a surface | WETH 356 wei, USDC 13 units dust, ETH ~0.0084 | Reference for the Overview live read |
