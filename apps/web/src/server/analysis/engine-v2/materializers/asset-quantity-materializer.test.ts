import assert from "node:assert/strict";
import test from "node:test";

import { ASSET_QUANTITIES_SURFACE, ASSET_QUANTITIES_SUMMARY_KEY, materializeAssetQuantityRows } from "./asset-quantity-materializer";
import type { EngineV2MaterializationContext } from "./load-materialization-context";

const WALLET = "0x0000000000000000000000000000000000000001";
const CBBTC = "0xcbb7c0000ab88b473b1f5afd9ef808440eed33bf";
const USDC = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913";
const SHARE = "0x00000000000000000000000000000000000000aa";

const context = { tokenMetadataByAddress: new Map([[CBBTC, { tokenAddress: CBBTC, symbol: "cbBTC", decimals: 8 }]]) } as unknown as EngineV2MaterializationContext;
const move = (day: string, token: string, direction: "in" | "out", amountRaw: string) => ({
  occurredAt: new Date(`${day}T12:00:00.000Z`),
  fromAddress: "0x0000000000000000000000000000000000000002",
  receiptStatus: "1",
  transactionFeeNative: null,
  movements: [{ assetType: "erc20", tokenAddress: token, direction, amountRaw, movementKind: "transfer" }],
});
const history = {
  decimalsByToken: new Map([[USDC, 6], [SHARE, 18]]),
  transactions: [
    move("2026-07-01", CBBTC, "in", "300000000"),
    move("2026-07-02", CBBTC, "out", "100000000"),
    move("2026-07-02", USDC, "in", "5000000"),
    move("2026-07-02", SHARE, "in", "1000000000000000000"),
  ],
};
const strategyRow = {
  surface: "strategies", rowKey: "s1",
  rowJson: {
    wrapperAddress: SHARE, status: "open",
    lifecycle: [{ eventType: "strategy_deposit", occurredAt: "2026-07-02T10:00:00.000Z", tokenDeltas: [{ tokenAddress: CBBTC, amountFormatted: "1", direction: "out" }] }],
  },
};

test("one summary row and one row per asset token, each with chainId, coverage and reason codes", () => {
  const rows = materializeAssetQuantityRows({
    chainId: 8453, walletAddress: WALLET.toUpperCase().replace("0X", "0x"), rows: [strategyRow], history, context, reconciliation: null, asOf: new Date("2026-07-05T08:00:00Z"),
  });
  assert.deepEqual(rows.map((row) => row.rowKey), [ASSET_QUANTITIES_SUMMARY_KEY, `${ASSET_QUANTITIES_SURFACE}:${USDC}`, `${ASSET_QUANTITIES_SURFACE}:${CBBTC}`]);
  assert.ok(rows.every((row) => row.chainId === 8453 && row.surface === ASSET_QUANTITIES_SURFACE && row.walletAddress === WALLET));
  const [summary, usdc, cbbtc] = rows;
  assert.equal(summary.coverageStatus, "partial");
  assert.deepEqual(summary.rowJson, { chainId: 8453, asOfDay: "2026-07-05", asOf: "2026-07-05T08:00:00.000Z", tokenCount: 2, unresolvedTokens: [], reasonCodes: [] });
  assert.equal(cbbtc.coverageStatus, "partial");
  assert.deepEqual(cbbtc.rowJson, {
    chainId: 8453, tokenAddress: CBBTC, symbol: "cbBTC", decimals: 8,
    points: [
      { day: "2026-07-01", quantity: 3, walletQuantity: 3, positionQuantity: 0 },
      { day: "2026-07-02", quantity: 3, walletQuantity: 2, positionQuantity: 1 },
    ],
    reasonCodes: ["asset_quantity_position_basis"],
  });
  assert.equal(usdc.coverageStatus, "full");
  // The strategy share token stands for the position: it is not an asset row.
  assert.ok(!rows.some((row) => row.rowKey.endsWith(SHARE)));
});

test("a wallet without stored history writes no rows", () => {
  assert.deepEqual(materializeAssetQuantityRows({ chainId: 8453, walletAddress: WALLET, rows: [], history: null, context, reconciliation: null, asOf: new Date() }), []);
  assert.deepEqual(materializeAssetQuantityRows({ chainId: 8453, walletAddress: WALLET, rows: [], history: { ...history, transactions: [] }, context, reconciliation: null, asOf: new Date() }), []);
});

test("a lock flags AERO and a balance that differs from the chain flags its token", () => {
  const AERO = "0x940181a94a35a4569e4529a3cdfb74e38fd98631";
  const rows = materializeAssetQuantityRows({
    chainId: 8453, walletAddress: WALLET,
    rows: [{ surface: "governance", rowKey: "lock:1", rowJson: {} }],
    history: { decimalsByToken: new Map([[AERO, 18], [USDC, 6]]), transactions: [move("2026-07-01", AERO, "in", "1"), move("2026-07-01", USDC, "in", "1")] },
    context,
    reconciliation: { block: "1", transactionCount: 2, rows: [{ tokenAddress: USDC, rebuiltRaw: "1", onChainRaw: "2", differenceRaw: "1", status: "differs" }] },
    asOf: new Date("2026-07-03T00:00:00Z"),
  });
  const reasons = Object.fromEntries(rows.slice(1).map((row) => [row.rowKey.split(":")[1], (row.rowJson as { reasonCodes: string[] }).reasonCodes]));
  assert.deepEqual(reasons, { [AERO]: ["asset_quantity_lock_excluded"], [USDC]: ["asset_quantity_wallet_differs_from_chain"] });
});
