import assert from "node:assert/strict";
import test from "node:test";

import { classifyDecodedTransaction } from "@/server/analysis/decoded-history/classifier";
import type { Address } from "@/server/analysis/decoded-history/types";

const WALLET = "0x00000000000000000000000000000000000000aa";
const ROUTER = "0x00000000000000000000000000000000000000bb";
const USDC = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913";
const TRANSFER = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
const topicOf = (address: string) => `0x${address.slice(2).padStart(64, "0")}`;

const sendUsdc = (internalTransactions: Array<{ from: string; to: string; value: string; error?: string }>) => ({
  hash: "0x01",
  from_address: WALLET,
  to_address: ROUTER,
  value: "0",
  input: "0x12345678",
  receipt_status: "1",
  logs: [{
    address: USDC,
    log_index: "0",
    topic0: TRANSFER,
    topic1: topicOf(WALLET),
    topic2: topicOf(ROUTER),
    data: "0x64",
  }],
  internal_transactions: internalTransactions,
});

const classify = (tx: ReturnType<typeof sendUsdc>) =>
  classifyDecodedTransaction({ tx: tx as never, walletAddress: WALLET as Address, registry: new Map(), chainId: 8453 }).classification;

test("a token sent for native ETH outside Aero is not a cash-out: both legs stay unclassified", () => {
  assert.equal(classify(sendUsdc([{ from: ROUTER, to: WALLET, value: "5" }])), "unclassified_transaction");
});

test("a token sent with nothing back is still a cash-out", () => {
  assert.equal(classify(sendUsdc([])), "cash_out_token_transfer");
  // A reverted internal transfer paid nothing.
  assert.equal(classify(sendUsdc([{ from: ROUTER, to: WALLET, value: "5", error: "Reverted" }])), "cash_out_token_transfer");
});
