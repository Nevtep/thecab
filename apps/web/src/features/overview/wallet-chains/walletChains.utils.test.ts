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
      positions: [{ chainId: 8453, kind: "concentrated", protocolVersion: "aero", positionManager: "0xnpm", tokenId: "7", pool: "0xpool", token0: "0xa", token1: "0xb", custody: "gauge", inRange: true, valueUsd: 10 }],
      locks: [{ chainId: 8453, protocolVersion: "aero", tokenId: "9", lockedAmount: 2, isPermanent: true, endTimestamp: "0", relayName: null, valueUsd: 3 }],
      valueUsd: 13,
    }),
    chain({ chainId: 1, status: "unavailable", coverage: "unavailable", ageSeconds: null, capturedAt: null, valueUsd: null, reasonCodes: ["chain_unavailable"] }),
  ]);
  assert.deepEqual(rows.map((row) => [row.chainId, row.status, row.coverage, row.valueUsd]), [[8453, "live", "full", 13], [1, "unavailable", "unknown", null]]);
  assert.deepEqual(rows[0]!.items.map((item) => [item.key, item.kind, item.custody, item.valueUsd]), [
    ["8453:concentrated:0xnpm:7", "concentrated", "gauge", 10],
    ["8453:lock:aero:9", "lock", null, 3],
  ]);
  assert.deepEqual(rows[1]!.items, []);
});

test("rows are keyed by position manager and by lock generation, so equal token ids never collide", () => {
  const [row] = toWalletChainRows([chain({
    chainId: 5042,
    positions: [
      { chainId: 5042, kind: "concentrated", protocolVersion: "aero", positionManager: "0xfull", tokenId: "1", pool: "0xp", token0: "0xa", token1: "0xb", custody: "wallet", inRange: true, valueUsd: 1 },
      { chainId: 5042, kind: "concentrated", protocolVersion: "aero", positionManager: "0xlite", tokenId: "1", pool: "0xp", token0: "0xa", token1: "0xb", custody: "wallet", inRange: true, valueUsd: 1 },
    ],
    locks: [
      { chainId: 5042, protocolVersion: "aerodrome", tokenId: "4", lockedAmount: 1, isPermanent: true, endTimestamp: "0", relayName: null, valueUsd: 1 },
      { chainId: 5042, protocolVersion: "aero", tokenId: "4", lockedAmount: 1, isPermanent: true, endTimestamp: "0", relayName: null, valueUsd: 1 },
    ],
  })]);
  assert.deepEqual(row!.items.map((item) => item.key), [
    "5042:concentrated:0xfull:1", "5042:concentrated:0xlite:1", "5042:lock:aerodrome:4", "5042:lock:aero:4",
  ]);
});
