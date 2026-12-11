import assert from "node:assert/strict";
import test from "node:test";

import type { ChainHoldings } from "@/server/live/multichain";

import { toWalletChainRows } from "./walletChains.utils";

const chain = (input: Partial<ChainHoldings> & { chainId: number }): ChainHoldings => ({
  chainName: `chain ${input.chainId}`, status: "live", ageSeconds: 0, capturedAt: "2026-12-11T00:00:00.000Z", coverage: "full", reasonCodes: [], positions: [], locks: [], valueUsd: 0, ...input,
});

test("every chain keeps its row, an unavailable one included, with its positions and locks", () => {
  const rows = toWalletChainRows([
    chain({
      chainId: 8453,
      positions: [{ chainId: 8453, kind: "concentrated", protocolVersion: "aero", tokenId: "7", pool: "0xpool", token0: "0xa", token1: "0xb", custody: "gauge", inRange: true, valueUsd: 10 }],
      locks: [{ chainId: 8453, protocolVersion: "aero", tokenId: "9", lockedAmount: 2, isPermanent: true, endTimestamp: "0", relayName: null, valueUsd: 3 }],
      valueUsd: 13,
    }),
    chain({ chainId: 1, status: "unavailable", coverage: "unavailable", ageSeconds: null, capturedAt: null, valueUsd: null, reasonCodes: ["chain_unavailable"] }),
  ]);
  assert.deepEqual(rows.map((row) => [row.chainId, row.status, row.coverage, row.valueUsd]), [[8453, "live", "full", 13], [1, "unavailable", "unknown", null]]);
  assert.deepEqual(rows[0]!.items.map((item) => [item.key, item.kind, item.custody, item.valueUsd]), [
    ["8453:concentrated:7", "concentrated", "gauge", 10],
    ["8453:lock:9", "lock", null, 3],
  ]);
  assert.deepEqual(rows[1]!.items, []);
});
