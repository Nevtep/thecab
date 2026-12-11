/**
 * Truth set for the CL liquidity math (F1-T1): real Aero positions held by
 * gauges, with the amounts the position manager itself returns for removing
 * all their liquidity (`decreaseLiquidity` simulated with `eth_call` from the
 * owner at the same block). Captured 2026-12-11; see the fixture's `source`.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";

import { computePositionAmounts } from "@/server/protocol-positions/readAerodromeManualPositions";

import { getAmountsForLiquidity } from "./clMath";

type Vector = {
  tokenId: string;
  token0Decimals: number;
  token1Decimals: number;
  tickLower: number;
  tickUpper: number;
  tick: number;
  liquidity: string;
  sqrtPriceX96: string;
  range: "below" | "inside" | "above";
  decreaseLiquidity: { amount0: string; amount1: string };
};

const vectors = (JSON.parse(readFileSync(
  resolve(process.cwd(), "src/server/analysis/engine-v2/regression/fixtures/truth-set-2026-12/cl-positions-base.json"),
  "utf8",
)) as { positions: Vector[] }).positions;

test("the truth set has at least 20 real positions in, below and above range, with 6- and 18-decimal tokens", () => {
  assert.ok(vectors.length >= 20);
  assert.deepEqual(new Set(vectors.map((vector) => vector.range)), new Set(["below", "inside", "above"]));
  const decimals = new Set(vectors.flatMap((vector) => [vector.token0Decimals, vector.token1Decimals]));
  assert.ok(decimals.has(6) && decimals.has(18));
});

test("exact Q64.96 amounts equal what the position manager returns for every real position", () => {
  for (const vector of vectors) {
    const amounts = getAmountsForLiquidity({
      sqrtRatioX96: BigInt(vector.sqrtPriceX96),
      tickLower: vector.tickLower,
      tickUpper: vector.tickUpper,
      liquidity: BigInt(vector.liquidity),
    });
    assert.deepEqual(
      { amount0: amounts.amount0.toString(), amount1: amounts.amount1.toString() },
      vector.decreaseLiquidity,
      `tokenId ${vector.tokenId}`,
    );
  }
});

/**
 * The former double-precision math (`Math.pow(1.0001, tick / 2)` and
 * `Number(liquidity)`) on the same positions: 5 of the 28 non-zero amounts are
 * exact in raw units; the median relative error is about 1e-10 and the worst
 * about 8e-8 (2026-12-11 capture). Documented in
 * docs/aero-migration/fases/fase-1-lectura-onchain-estado-actual.md.
 */
test("the double-precision math is close but not exact on the same positions", () => {
  let exactAmounts = 0;
  let worst = 0;
  for (const vector of vectors) {
    const approx = computePositionAmounts({
      liquidity: BigInt(vector.liquidity),
      sqrtPriceX96: BigInt(vector.sqrtPriceX96),
      currentTick: vector.tick,
      tickLower: vector.tickLower,
      tickUpper: vector.tickUpper,
      token0Decimals: vector.token0Decimals,
      token1Decimals: vector.token1Decimals,
      tokensOwed0: 0n,
      tokensOwed1: 0n,
    });
    const pairs: Array<[number | null, string, number]> = [
      [approx.token0Amount, vector.decreaseLiquidity.amount0, vector.token0Decimals],
      [approx.token1Amount, vector.decreaseLiquidity.amount1, vector.token1Decimals],
    ];
    for (const [value, raw, decimals] of pairs) {
      const truth = Number(raw) / 10 ** decimals;
      if (truth === 0) {
        assert.equal(value, 0, `tokenId ${vector.tokenId}`);
        continue;
      }
      const error = Math.abs(value! - truth) / truth;
      if (BigInt(Math.round(value! * 10 ** decimals)) === BigInt(raw)) exactAmounts += 1;
      worst = Math.max(worst, error);
    }
  }
  assert.ok(worst > 0, "double precision differs from the on-chain amounts");
  assert.ok(worst < 1e-7, `worst relative error ${worst}`);
  assert.ok(exactAmounts < vectors.length * 2);
});
