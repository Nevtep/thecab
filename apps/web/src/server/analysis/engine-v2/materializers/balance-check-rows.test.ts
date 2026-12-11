import assert from "node:assert/strict";
import test from "node:test";

import { BALANCE_CHECK_SURFACE, materializeBalanceCheckRows } from "./dataview-materializers";
import type { EngineV2MaterializationContext } from "./load-materialization-context";

const WALLET = "0x0000000000000000000000000000000000000001";
const USDC = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913";
const WETH = "0x4200000000000000000000000000000000000006";
const ETH = "0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee";

const context = {
  poolStateByPoolId: new Map(),
  tokenMetadataByAddress: new Map([
    [USDC, { tokenAddress: USDC, symbol: "USDC", decimals: 6 }],
    [WETH, { tokenAddress: WETH, symbol: "WETH", decimals: 18 }],
  ]),
  governanceLockByLockKey: new Map(),
  governanceLockByTokenId: new Map(),
  strategyStateByExposureId: new Map(),
  strategyStateByWrapperAddress: new Map(),
} as EngineV2MaterializationContext;

test("the balance check keeps a summary and one row per token that does not match", () => {
  const rows = materializeBalanceCheckRows({
    chainId: 8453,
    walletAddress: WALLET,
    context,
    reconciliation: {
      block: "123",
      transactionCount: 3,
      rows: [
        { tokenAddress: USDC, rebuiltRaw: "2500000", onChainRaw: "1000000", differenceRaw: "-1500000", status: "differs" },
        { tokenAddress: WETH, rebuiltRaw: "5", onChainRaw: "5", differenceRaw: "0", status: "match" },
        { tokenAddress: ETH, rebuiltRaw: "10", onChainRaw: null, differenceRaw: null, status: "on_chain_unavailable" },
      ],
    },
  });

  assert.ok(rows.every((row) => row.surface === BALANCE_CHECK_SURFACE && row.chainId === 8453));
  const summary = rows.find((row) => row.rowKey === "balance_check:summary")!.rowJson;
  assert.deepEqual(summary, { status: "differs", block: "123", matchCount: 1, differsCount: 1, unavailableCount: 1 });

  const tokens = rows.filter((row) => row.rowKey !== "balance_check:summary").map((row) => row.rowJson);
  assert.deepEqual(tokens, [
    {
      tokenAddress: USDC, tokenSymbol: "USDC", status: "differs",
      rebuiltRaw: "2500000", onChainRaw: "1000000", differenceRaw: "-1500000",
      rebuiltDecimal: "2.5", onChainDecimal: "1", differenceDecimal: "-1.5",
    },
    {
      tokenAddress: ETH, tokenSymbol: "ETH", status: "on_chain_unavailable",
      rebuiltRaw: "10", onChainRaw: null, differenceRaw: null,
      rebuiltDecimal: "0.00000000000000001", onChainDecimal: null, differenceDecimal: null,
    },
  ]);
});

test("a failed comparison is stored as unavailable, never as a match", () => {
  const rows = materializeBalanceCheckRows({ chainId: 8453, walletAddress: WALLET, context, reconciliation: "failed" });

  assert.deepEqual(rows.map((row) => [row.rowKey, row.rowJson]), [[
    "balance_check:summary",
    { status: "unavailable", block: null, matchCount: 0, differsCount: 0, unavailableCount: 0 },
  ]]);
});

test("a wallet without analysed history has no balance check", () => {
  assert.deepEqual(materializeBalanceCheckRows({ chainId: 8453, walletAddress: WALLET, context, reconciliation: null }), []);
});

test("a check over transactions without a confirmed receipt is unavailable, even when every token matches", () => {
  const rows = materializeBalanceCheckRows({
    chainId: 8453,
    walletAddress: WALLET,
    context,
    reconciliation: {
      block: "123",
      transactionCount: 3,
      unconfirmedReceiptCount: 2,
      rows: [{ tokenAddress: WETH, rebuiltRaw: "5", onChainRaw: "5", differenceRaw: "0", status: "match" }],
    },
  });

  assert.deepEqual(rows.map((row) => row.rowJson), [
    { status: "unavailable", block: "123", matchCount: 1, differsCount: 0, unavailableCount: 0, unconfirmedReceiptCount: 2 },
  ]);
});

test("an incomplete rebuild is stored and makes the check unavailable", () => {
  const rows = materializeBalanceCheckRows({
    chainId: 8453,
    walletAddress: WALLET,
    context,
    reconciliation: {
      block: "123",
      transactionCount: 3,
      missingFeeCount: 1,
      rows: [{ tokenAddress: ETH, rebuiltRaw: "0", onChainRaw: "0", differenceRaw: null, status: "rebuilt_incomplete" }],
    },
  });

  assert.deepEqual(rows.map((row) => row.rowJson.status), ["unavailable", "rebuilt_incomplete"]);
  assert.deepEqual(rows[0]!.rowJson, {
    status: "unavailable", block: "123", matchCount: 0, differsCount: 0, unavailableCount: 0, incompleteCount: 1, missingFeeCount: 1,
  });
});
