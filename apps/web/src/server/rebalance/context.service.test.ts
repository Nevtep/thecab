import assert from "node:assert/strict";
import test from "node:test";

import { getSqrtRatioAtTick } from "@/server/live/clMath";

import { readRebalanceContext } from "./context.service";
import type { RebalanceState } from "./state";

const state: RebalanceState = {
  status: "ok",
  chainId: 8453,
  block: 1000n,
  walletAddress: "0xaa",
  position: { tokenId: 42n, staked: true, liquidity: 5n, tickLower: -20, tickUpper: 20, tokensOwed0: 0n, tokensOwed1: 0n, positionApproved: false },
  pool: {
    address: "0xpool",
    token0: { address: "0xt0", symbol: "WETH", decimals: 18, walletBalance: 1n, allowanceToRouter: 0n },
    token1: { address: "0xt1", symbol: "USDC", decimals: 6, walletBalance: 2n, allowanceToRouter: 0n },
    tickSpacing: 10,
    feePips: 500,
    sqrtPriceX96: getSqrtRatioAtTick(5),
    tick: 5,
    liquidity: 100n,
  },
  gauge: null,
};

test("the context carries the position, the liquidity profile and the paired price history", async () => {
  const asked: unknown[] = [];
  const context = await readRebalanceContext({ chainId: 8453, walletAddress: "0xaa", tokenId: 42n }, {
    readState: async () => state,
    readTicks: async (input) => {
      asked.push(input);
      return new Map([[10, 20n]]);
    },
    readPrices: async ({ tokenAddresses }) => tokenAddresses.map((token) => ({
      tokenAddress: token,
      pricedAt: new Date("2026-12-01T00:00:00Z"),
      priceUsd: token === "0xt0" ? "3000" : "1",
    })),
    now: () => new Date("2026-12-11T00:00:00Z"),
  });
  assert.equal(context.status, "ok");
  if (context.status !== "ok") return;
  const ticks = (asked[0] as { ticks: number[] }).ticks;
  assert.deepEqual([ticks.length, ticks[0], ticks.at(-1)], [2 * 60, -590, 600], "every edge crossed walking 60 spacings out");
  assert.deepEqual(context.liquidity?.find((segment) => segment.tickLower === 10), { tickLower: 10, tickUpper: 20, liquidity: 120n });
  assert.deepEqual(context.priceHistory, [{ timestamp: "2026-12-01", price: 3000 }]);
  assert.equal(context.state.position.tokenId, 42n);
});

test("a state error is passed through and nothing else is read", async () => {
  let read = false;
  const context = await readRebalanceContext({ chainId: 8453, walletAddress: "0xaa", tokenId: 42n }, {
    readState: async () => ({ status: "error", code: "NOT_OWNER" }),
    readTicks: async () => { read = true; return new Map(); },
    readPrices: async () => { read = true; return []; },
    now: () => new Date(),
  });
  assert.deepEqual(context, { status: "error", code: "NOT_OWNER" });
  assert.equal(read, false);
});

test("a failed tick read leaves the liquidity chart unavailable instead of assuming zero", async () => {
  const context = await readRebalanceContext({ chainId: 8453, walletAddress: "0xaa", tokenId: 42n }, {
    readState: async () => state,
    readTicks: async () => null,
    readPrices: async () => [],
    now: () => new Date("2026-12-11T00:00:00Z"),
  });
  assert.equal(context.status === "ok" && context.liquidity, null);
});
