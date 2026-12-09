import assert from "node:assert/strict";
import test from "node:test";

import { depositDecomposition, exitPrices, holdValueUsd } from "./depositReturn";

const delta = (tokenAddress: string, direction: string, amountFormatted: string, usdValue?: number) => ({ tokenAddress, direction, amountFormatted, usdValue });
const lifecycle = [
  { eventType: "mint_position", signedTokenDeltas: [delta("0xa", "out", "1", 100), delta("0xb", "out", "100", 100)] },
  { eventType: "withdraw", signedTokenDeltas: [delta("0xa", "in", "0.5", 100), delta("0xb", "in", "150", 150)] },
];

test("price effect and IL close the value change exactly, with a trending token", () => {
  const hold = holdValueUsd(lifecycle, exitPrices(lifecycle));
  assert.equal(hold, 1 * 200 + 100 * 1);
  const result = depositDecomposition({ rewardsUsd: 20, feesUsd: 5, realizedPnlUsd: 50, unrealizedPnlUsd: 0, netCapitalUsd: 200, holdUsd: hold, unattributedReasonCodes: [] });
  assert.equal(result.assetPriceEffectUsd, 100);
  assert.equal(result.rebalanceEffectUsd, -50);
  assert.equal(result.totalReturnUsd, 75);
  assert.equal(
    result.rewardsUsd + result.feesUsd + result.assetPriceEffectUsd + result.rebalanceEffectUsd + result.realizedPnlUsd + result.unrealizedPnlUsd + result.unattributedUsd,
    result.totalReturnUsd,
  );
});

test("without a price for a deposited token the value change stays unsplit", () => {
  assert.equal(holdValueUsd(lifecycle, () => null), null);
  const result = depositDecomposition({ rewardsUsd: 0, feesUsd: 0, realizedPnlUsd: 0, unrealizedPnlUsd: -30, netCapitalUsd: 200, holdUsd: null, unattributedReasonCodes: [] });
  assert.deepEqual([result.unrealizedPnlUsd, result.assetPriceEffectUsd, result.totalReturnUsd], [-30, 0, -30]);
});

test("a deposited leg with an unknown quantity leaves the split unknown", () => {
  const lifecycle = [{ eventType: "mint_position", signedTokenDeltas: [
    { tokenAddress: "0xa", direction: "out", amountFormatted: "1" },
    { tokenAddress: "0xb", direction: "out", amountFormatted: null },
  ] }];
  assert.equal(holdValueUsd(lifecycle, () => 2), null);
});

test("quantities carried by a transfer or migration leave the split unknown", () => {
  const lifecycle = [
    { eventType: "transfer_in" },
    { eventType: "increase_liquidity", signedTokenDeltas: [{ tokenAddress: "0xa", direction: "out", amountFormatted: "1" }] },
  ];
  assert.equal(holdValueUsd(lifecycle, () => 2), null);
});

test("capital added without evidence of its quantities leaves the split unknown", () => {
  const lifecycle = [
    { eventType: "mint_position", signedTokenDeltas: [{ tokenAddress: "0xa", direction: "out", amountFormatted: "1" }] },
    { eventType: "increase_liquidity", signedTokenDeltas: [] },
  ];
  assert.equal(holdValueUsd(lifecycle, () => 2), null);
});
