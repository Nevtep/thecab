import assert from "node:assert/strict";
import test from "node:test";

import { accountCashAndResidualInventory } from "@/server/analysis/engine-v2/accounting";
import { extractCanonicalMovements } from "@/server/analysis/engine-v2/canonicalization";

import { classifyTransactionsChronologically, isThirdPartyTransaction } from "./chronological-classifier";

const wallet = "0x00000000000000000000000000000000000000aa";
const relayer = "0x00000000000000000000000000000000000000b1";
const contract = "0x00000000000000000000000000000000000000c1";

const thirdPartyTx = (internal: Array<{ from: string; to: string; value: string }>) => ({
  hash: "0xthird",
  block_number: "10",
  transaction_index: "0",
  block_timestamp: "2026-01-01T00:00:00.000Z",
  from_address: relayer,
  to_address: contract,
  value: "10",
  // Voter.vote(uint256,address[],uint256[]) selector: another wallet's protocol call.
  input: "0x7ac09bf7",
  logs: [],
  internal_transactions: internal,
}) as never;

test("a third-party transaction only records the ETH the wallet received", () => {
  const [classified] = classifyTransactionsChronologically({
    transactions: [thirdPartyTx([{ from: contract, to: wallet, value: "1" }])],
    walletAddress: wallet as never,
  });
  assert.equal(classified.classification.eventType, "cash_in_native_internal");
  assert.equal(classified.classification.eventFamily, "cashflow");
  assert.deepEqual(classified.classification.reasonCodes, ["third_party_transaction"]);

  const movements = extractCanonicalMovements({ walletAddress: wallet, transaction: classified.tx })
    .map((movement) => ({ direction: movement.direction, tokenAddress: movement.tokenAddress ?? null, amountRaw: movement.amountRaw ?? null }));
  const result = accountCashAndResidualInventory({
    events: [{
      id: "e1",
      chainId: 8453,
      walletAddress: wallet,
      eventType: classified.classification.eventType,
      eventFamily: classified.classification.eventFamily,
      occurredAt: new Date("2026-01-01T00:00:00.000Z"),
      txHash: "0xthird",
      sequenceIndex: 0,
      coverageStatus: "full",
      confidence: "high",
      reasonCodes: [],
      evidenceJson: { movements },
    }],
  });
  assert.deepEqual(result.cashFlows.map((flow) => [flow.flowKind, flow.amountRaw]), [["cash_in", "1"]]);
});

test("a third-party transaction without a payment to the wallet stays unattributed", () => {
  const [classified] = classifyTransactionsChronologically({
    transactions: [thirdPartyTx([{ from: contract, to: relayer, value: "1" }])],
    walletAddress: wallet as never,
  });
  assert.equal(classified.classification.eventType, "third_party_transaction_unattributed");
  assert.equal(classified.classification.coverageStatus, "unresolved");
});

test("transactions sent by or to the wallet are not treated as third-party", () => {
  assert.equal(isThirdPartyTransaction({ from_address: wallet, to_address: contract } as never, wallet as never), false);
  assert.equal(isThirdPartyTransaction({ from_address: relayer, to_address: wallet.toUpperCase() } as never, wallet as never), false);
  assert.equal(isThirdPartyTransaction({ from_address: relayer, to_address: contract } as never, wallet as never), true);
});

test("a third-party transaction that spends wallet tokens and refunds ETH stays unresolved and books no cash-in", () => {
  const usdc = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913";
  const pad = (address: string) => "0x" + "0".repeat(24) + address.slice(2);
  const tx = {
    ...(thirdPartyTx([{ from: contract, to: wallet, value: "1" }]) as object),
    // transferFrom(wallet -> contract, 500 USDC) executed by a solver using the wallet's approval.
    logs: [{
      log_index: "0",
      address: usdc,
      topic0: "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef",
      topic1: pad(wallet),
      topic2: pad(contract),
      data: "0x" + (500n).toString(16).padStart(64, "0"),
      decoded_event: {
        label: "Transfer",
        signature: "Transfer(address,address,uint256)",
        type: "event",
        params: [
          { name: "from", value: wallet, type: "address" },
          { name: "to", value: contract, type: "address" },
          { name: "amount", value: "500", type: "uint256" },
        ],
      },
    }],
  } as never;
  const [classified] = classifyTransactionsChronologically({ transactions: [tx], walletAddress: wallet as never });
  assert.equal(classified.classification.eventType, "third_party_transaction_unattributed");
  assert.deepEqual(classified.classification.reasonCodes, ["third_party_transaction", "mixed_wallet_flows"]);

  // Same movements the classification task persists as evidence.
  const movements = extractCanonicalMovements({ walletAddress: wallet, transaction: tx })
    .map((movement) => ({ direction: movement.direction, tokenAddress: movement.tokenAddress ?? null, amountRaw: movement.amountRaw ?? null }));
  const result = accountCashAndResidualInventory({
    events: [{
      id: "e2",
      chainId: 8453,
      walletAddress: wallet,
      eventType: classified.classification.eventType,
      eventFamily: classified.classification.eventFamily,
      occurredAt: new Date("2026-01-01T00:00:00.000Z"),
      txHash: "0xthird",
      sequenceIndex: 0,
      coverageStatus: "unresolved",
      confidence: "none",
      reasonCodes: classified.classification.reasonCodes,
      evidenceJson: { movements },
    }],
  });
  assert.equal(result.cashFlows.some((flow) => flow.flowKind === "cash_in"), false);
});
