import assert from "node:assert/strict";
import test from "node:test";

import { compareWalletBalances, rebuildWalletBalances } from "@/server/analysis/engine-v2/accounting/wallet-balances";

const WALLET = "0x0000000000000000000000000000000000000001";
const OTHER = "0x0000000000000000000000000000000000000002";
const USDC = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913";
const ETH = "0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee";

test("rebuilt balances add every observed movement and subtract the fees the wallet paid", () => {
  const balances = rebuildWalletBalances({
    walletAddress: WALLET,
    transactions: [
      {
        fromAddress: OTHER, receiptStatus: "1", transactionFeeNative: "0.5",
        movements: [{ assetType: "native", tokenAddress: null, direction: "in", amountRaw: "3000000000000000000", movementKind: "native_transfer" }],
      },
      {
        fromAddress: WALLET, receiptStatus: "1", transactionFeeNative: "0.000000000000000100",
        movements: [
          { assetType: "native", tokenAddress: null, direction: "out", amountRaw: "1000000000000000000", movementKind: "native_transfer" },
          { assetType: "erc20", tokenAddress: USDC, direction: "in", amountRaw: "250", movementKind: "transfer" },
          { assetType: "erc721", tokenAddress: OTHER, direction: "in", amountRaw: "1", movementKind: "transfer" },
          { assetType: "native", tokenAddress: null, direction: "in", amountRaw: "7", movementKind: "failed_internal_transfer" },
          { assetType: "erc20", tokenAddress: USDC, direction: "internal", amountRaw: "999", movementKind: "transfer" },
        ],
      },
      // Reverted: nothing moved, but the wallet paid the fee.
      {
        fromAddress: WALLET, receiptStatus: "0", transactionFeeNative: "0.000000000000000050",
        movements: [{ assetType: "erc20", tokenAddress: USDC, direction: "out", amountRaw: "100", movementKind: "transfer" }],
      },
    ],
  });

  assert.deepEqual(Object.fromEntries(balances), {
    [ETH]: (2000000000000000000n - 150n).toString(),
    [USDC]: "250",
  });
});

test("the comparison shows each difference and never explains it", () => {
  const rows = compareWalletBalances({
    rebuilt: new Map([[USDC, "250"], [ETH, "10"]]),
    onChain: new Map([[USDC, "250"], [ETH, "12"]]),
    unavailable: new Set(),
  });

  assert.deepEqual(rows, [
    { tokenAddress: USDC, rebuiltRaw: "250", onChainRaw: "250", differenceRaw: "0", status: "match" },
    { tokenAddress: ETH, rebuiltRaw: "10", onChainRaw: "12", differenceRaw: "2", status: "differs" },
  ]);
});

test("a token whose on-chain balance could not be read is reported as unavailable", () => {
  const rows = compareWalletBalances({
    rebuilt: new Map([[USDC, "250"]]),
    onChain: new Map(),
    unavailable: new Set([USDC]),
  });

  assert.deepEqual(rows, [{ tokenAddress: USDC, rebuiltRaw: "250", onChainRaw: null, differenceRaw: null, status: "on_chain_unavailable" }]);
});
