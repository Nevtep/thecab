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
