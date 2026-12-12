import assert from "node:assert/strict";
import test from "node:test";

import { buildAssetQuantitySeries, parseAssetQuantityRows, quantityAtDay, quantityChange } from "./asset-quantity-history";

const CBBTC = "0xcbb7c0000ab88b473b1f5afd9ef808440eed33bf";
const WETH = "0x4200000000000000000000000000000000000006";
const NATIVE = "0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee";
const point = (day: string, quantity: number, positionQuantity = 0) => ({ day, quantity, walletQuantity: quantity - positionQuantity, positionQuantity });
const row = (tokenAddress: string, points: unknown[], reasonCodes: string[] = [], chainId = 8453) => ({ chainId, tokenAddress, symbol: null, decimals: 18, points, reasonCodes });
const rows = [
  { chainId: 8453, asOfDay: "2026-07-05", reasonCodes: [] },
  row(CBBTC, [point("2026-07-01", 3), point("2026-07-03", 2, 1)], ["asset_quantity_position_basis"]),
  row(WETH, [point("2026-07-02", 4)]),
  row(NATIVE, [point("2026-07-01", 1), point("2026-07-04", 0.5)]),
  row("0x00000000000000000000000000000000000000cc", [point("2026-07-01", 9)]),
  row("0x00000000000000000000000000000000000000dd", [point("2026-07-01", 1)], [], 1),
];

test("stored rows of another chain are not read, and no rows is unknown rather than zero", () => {
  const history = parseAssetQuantityRows(8453, rows)!;
  assert.equal(history.tokens.length, 4);
  assert.equal(parseAssetQuantityRows(8453, null), null);
  assert.equal(parseAssetQuantityRows(8453, [{ chainId: 8453, tokenAddress: CBBTC }]), null);
});

test("a day without a point holds the previous quantity, and before the first point it is zero", () => {
  const points = [point("2026-07-02", 4), point("2026-07-05", 1)];
  assert.deepEqual(["2026-07-01", "2026-07-02", "2026-07-04", "2026-07-05"].map((day) => quantityAtDay(points, day)), [0, 4, 4, 1]);
});

test("change is up, down or flat, and rounding noise is flat", () => {
  assert.deepEqual([quantityChange(1, 2), quantityChange(2, 1), quantityChange(1, 1 + 1e-12), quantityChange(0, 0)], ["up", "down", "flat", "flat"]);
});

test("the daily series per asset sums wrapped and native forms, and flags what the tokens flag", () => {
  const history = parseAssetQuantityRows(8453, rows)!;
  const series = buildAssetQuantitySeries({ chainId: 8453, history, heldAssetKeys: ["ETH", "BTC"], startDay: "2026-07-01", endDay: "2026-07-05" });
  const eth = series.find((item) => item.assetKey === "ETH")!;
  assert.deepEqual(eth.points.map((item) => item.quantity), [1, 5, 5, 4.5, 4.5]);
  assert.equal(eth.change, "up");
  assert.deepEqual(eth.coverage, { state: "full", reasonCodes: [] });
  const btc = series.find((item) => item.assetKey === "BTC")!;
  assert.deepEqual([btc.startQuantity, btc.endQuantity, btc.change], [3, 2, "down"]);
  assert.deepEqual(btc.coverage, { state: "partial", reasonCodes: ["asset_quantity_position_basis"] });
  // An idle token the wallet no longer holds is not listed; only the assets held or in a position.
  assert.deepEqual(series.map((item) => item.assetKey).sort(), ["BTC", "ETH"]);
});

test("an asset held in a position on a day of the range is listed even when it is not held now", () => {
  const history = parseAssetQuantityRows(8453, rows)!;
  const series = buildAssetQuantitySeries({ chainId: 8453, history, heldAssetKeys: [], startDay: "2026-07-01", endDay: "2026-07-05" });
  assert.deepEqual(series.map((item) => item.assetKey), ["BTC"]);
});

test("the series stops at the last stored day and the range past it is partial, never carried forward", () => {
  const history = parseAssetQuantityRows(8453, rows)!;
  const [eth] = buildAssetQuantitySeries({ chainId: 8453, history, heldAssetKeys: ["ETH"], startDay: "2026-07-03", endDay: "2026-07-09" });
  assert.deepEqual(eth.points.map((item) => item.day), ["2026-07-03", "2026-07-04", "2026-07-05"]);
  assert.deepEqual(eth.coverage, { state: "partial", reasonCodes: ["asset_quantity_history_not_current"] });
});

test("a held asset with no stored history is unavailable with its reason", () => {
  const history = parseAssetQuantityRows(8453, rows)!;
  const [unknown] = buildAssetQuantitySeries({ chainId: 8453, history, heldAssetKeys: ["token:0x00000000000000000000000000000000000000ee"], startDay: "2026-07-01", endDay: "2026-07-05" });
  assert.deepEqual([unknown.points, unknown.change, unknown.coverage], [[], null, { state: "unavailable", reasonCodes: ["asset_quantity_history_asset_missing"] }]);
});

test("rows as the materializer writes them are read back into the same series (writer and reader agree)", async () => {
  const { materializeAssetQuantityRows } = await import("@/server/analysis/engine-v2/materializers/asset-quantity-materializer");
  const stored = materializeAssetQuantityRows({
    chainId: 8453, walletAddress: "0x0000000000000000000000000000000000000001", rows: [], context: { tokenMetadataByAddress: new Map() } as never, reconciliation: null,
    asOf: new Date("2026-07-05T08:00:00Z"),
    history: {
      decimalsByToken: new Map([[CBBTC, 8]]),
      transactions: [{
        occurredAt: new Date("2026-07-01T12:00:00Z"), fromAddress: null, receiptStatus: "1", transactionFeeNative: null,
        movements: [{ assetType: "erc20", tokenAddress: CBBTC, direction: "in", amountRaw: "250000000", movementKind: "transfer" }],
      }],
    },
  });
  const history = parseAssetQuantityRows(8453, stored.map((item) => item.rowJson))!;
  const [btc] = buildAssetQuantitySeries({ chainId: 8453, history, heldAssetKeys: ["BTC"], startDay: "2026-07-01", endDay: "2026-07-05" });
  assert.deepEqual(btc.points.map((item) => item.quantity), [2.5, 2.5, 2.5, 2.5, 2.5]);
  assert.deepEqual(btc.coverage, { state: "full", reasonCodes: [] });
});
