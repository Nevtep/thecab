import assert from "node:assert/strict";
import test from "node:test";

import { buildAssetQuantityHistory, rebuildWalletBalancesByDay } from "@/server/analysis/engine-v2/accounting/asset-quantities";
import type { PositionHistory } from "@/server/analysis/position-quantities";

const WALLET = "0x0000000000000000000000000000000000000001";
const OTHER = "0x0000000000000000000000000000000000000002";
const CBBTC = "0xcbb7c0000ab88b473b1f5afd9ef808440eed33bf";
const USDC = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913";
const NATIVE = "0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee";

const tx = (day: string, movements: Array<{ token: string; direction: "in" | "out"; amountRaw: string }>, extra: Partial<{ fromAddress: string; fee: string | null; receiptStatus: string }> = {}) => ({
  occurredAt: new Date(`${day}T12:00:00.000Z`),
  fromAddress: extra.fromAddress ?? OTHER,
  receiptStatus: extra.receiptStatus ?? "1",
  transactionFeeNative: extra.fee ?? null,
  movements: movements.map((movement) => ({
    assetType: movement.token === NATIVE ? "native" : "erc20",
    tokenAddress: movement.token === NATIVE ? null : movement.token,
    direction: movement.direction,
    amountRaw: movement.amountRaw,
    movementKind: "transfer",
  })),
});

test("wallet balances are kept at the end of each UTC day on which they change", () => {
  const { byToken } = rebuildWalletBalancesByDay({
    walletAddress: WALLET,
    transactions: [
      tx("2026-07-01", [{ token: CBBTC, direction: "in", amountRaw: "200000000" }]),
      tx("2026-07-01", [{ token: CBBTC, direction: "out", amountRaw: "50000000" }]),
      tx("2026-07-03", [{ token: CBBTC, direction: "out", amountRaw: "150000000" }, { token: USDC, direction: "in", amountRaw: "5000000" }]),
    ],
  });
  assert.deepEqual(byToken.get(CBBTC), [{ day: "2026-07-01", raw: 150000000n }, { day: "2026-07-03", raw: 0n }]);
  assert.deepEqual(byToken.get(USDC), [{ day: "2026-07-03", raw: 5000000n }]);
});

const decimalsOf = (token: string) => (token === CBBTC ? 8 : token === USDC ? 6 : token === NATIVE ? 18 : null);
const base = { chainId: 8453, walletAddress: WALLET, asOfDay: "2026-07-10", positions: [] as PositionHistory[], excludedTokens: new Set<string>(), decimalsOf };

test("a wallet quantity is known even when no price exists: no price enters the history", () => {
  const history = buildAssetQuantityHistory({ ...base, transactions: [tx("2026-07-01", [{ token: USDC, direction: "in", amountRaw: "5000000" }])] });
  assert.equal(history.chainId, 8453);
  assert.equal(history.walletAddress, WALLET);
  assert.deepEqual(history.tokens.map((token) => ({ token: token.tokenAddress, points: token.points, reasons: token.reasonCodes })), [
    { token: USDC, points: [{ day: "2026-07-01", quantity: 5, walletQuantity: 5, positionQuantity: 0 }], reasons: [] },
  ]);
  assert.deepEqual(history.reasonCodes, []);
});

test("a quantity inside an open position is added on the days it is held, and flagged as the entry quantity", () => {
  const positions: PositionHistory[] = [{
    closedDayUtc: "2026-07-06",
    events: [
      { occurredAt: new Date("2026-07-02T10:00:00Z"), dayUtc: "2026-07-02", tokenAddress: CBBTC, signedAmount: 1 },
    ],
  }];
  const history = buildAssetQuantityHistory({
    ...base,
    positions,
    transactions: [
      tx("2026-07-01", [{ token: CBBTC, direction: "in", amountRaw: "300000000" }]),
      tx("2026-07-02", [{ token: CBBTC, direction: "out", amountRaw: "100000000" }]),
      tx("2026-07-06", [{ token: CBBTC, direction: "in", amountRaw: "100000000" }]),
    ],
  });
  const cbbtc = history.tokens.find((token) => token.tokenAddress === CBBTC)!;
  assert.deepEqual(cbbtc.points, [
    { day: "2026-07-01", quantity: 3, walletQuantity: 3, positionQuantity: 0 },
    { day: "2026-07-02", quantity: 3, walletQuantity: 2, positionQuantity: 1 },
    { day: "2026-07-06", quantity: 3, walletQuantity: 3, positionQuantity: 0 },
  ]);
  assert.deepEqual(cbbtc.reasonCodes, ["asset_quantity_position_basis"]);
});

test("the position receipt tokens are not assets, and a token without decimals is listed instead of guessed", () => {
  const receipt = "0x00000000000000000000000000000000000000aa";
  const unknown = "0x00000000000000000000000000000000000000bb";
  const history = buildAssetQuantityHistory({
    ...base,
    excludedTokens: new Set([receipt]),
    transactions: [tx("2026-07-01", [
      { token: receipt, direction: "in", amountRaw: "10" },
      { token: unknown, direction: "in", amountRaw: "10" },
      { token: USDC, direction: "in", amountRaw: "1000000" },
    ])],
  });
  assert.deepEqual(history.tokens.map((token) => token.tokenAddress), [USDC]);
  assert.deepEqual(history.unresolvedTokens, [unknown]);
  assert.deepEqual(history.reasonCodes, ["asset_quantity_decimals_unknown"]);
});

test("the native balance is incomplete when a fee is missing, and unconfirmed receipts flag every token", () => {
  const history = buildAssetQuantityHistory({
    ...base,
    transactions: [
      tx("2026-07-01", [{ token: NATIVE, direction: "in", amountRaw: "1000000000000000000" }]),
      tx("2026-07-02", [{ token: USDC, direction: "in", amountRaw: "1000000" }], { fromAddress: WALLET, fee: null }),
      tx("2026-07-03", [], { receiptStatus: "unknown" }),
    ],
  });
  const native = history.tokens.find((token) => token.tokenAddress === NATIVE)!;
  assert.deepEqual(native.reasonCodes, ["asset_quantity_native_fee_missing", "asset_quantity_unconfirmed_receipts"]);
  assert.deepEqual(history.tokens.find((token) => token.tokenAddress === USDC)!.reasonCodes, ["asset_quantity_unconfirmed_receipts"]);
});

test("a governance lock and a balance that differs from the chain are flagged on their tokens only", () => {
  const history = buildAssetQuantityHistory({
    ...base,
    lockedTokens: new Set([USDC]),
    differingTokens: new Set([CBBTC]),
    transactions: [tx("2026-07-01", [{ token: USDC, direction: "in", amountRaw: "1" }, { token: CBBTC, direction: "in", amountRaw: "1" }])],
  });
  assert.deepEqual(history.tokens.find((token) => token.tokenAddress === USDC)!.reasonCodes, ["asset_quantity_lock_excluded"]);
  assert.deepEqual(history.tokens.find((token) => token.tokenAddress === CBBTC)!.reasonCodes, ["asset_quantity_wallet_differs_from_chain"]);
});

test("a wallet-only day keeps the position quantity that is still open", () => {
  const history = buildAssetQuantityHistory({
    ...base,
    positions: [{ closedDayUtc: null, events: [{ occurredAt: new Date("2026-07-02T10:00:00Z"), dayUtc: "2026-07-02", tokenAddress: CBBTC, signedAmount: 1 }] }],
    transactions: [
      tx("2026-07-02", [{ token: CBBTC, direction: "in", amountRaw: "100000000" }]),
      tx("2026-07-04", [{ token: CBBTC, direction: "in", amountRaw: "50000000" }]),
    ],
  });
  assert.deepEqual(history.tokens[0].points.map((point) => [point.day, point.quantity]), [["2026-07-02", 2], ["2026-07-04", 2.5]]);
});
