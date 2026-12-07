import assert from "node:assert/strict";
import test from "node:test";

import { accountCashAndResidualInventory } from "@/server/analysis/engine-v2/accounting";
import { extractCanonicalMovements } from "@/server/analysis/engine-v2/canonicalization";

import { classifyTransactionsChronologically, isThirdPartyTransaction, thirdPartyEventMovements } from "./chronological-classifier";
import { toClassifiedTransactionValues } from "./classified-transaction";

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
    chainId: 8453,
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
    chainId: 8453,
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
  const [classified] = classifyTransactionsChronologically({ transactions: [tx], walletAddress: wallet as never, chainId: 8453 });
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

const TRANSFER_TOPIC = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
const padTopic = (address: string) => "0x" + "0".repeat(24) + address.slice(2);
const sender = "0x00000000000000000000000000000000000000d1";

const transferLog = (token: string, logIndex: number, amount: string) => ({
  log_index: String(logIndex),
  address: token,
  topic0: TRANSFER_TOPIC,
  topic1: padTopic(sender),
  topic2: padTopic(wallet),
  data: "0x" + BigInt(amount).toString(16).padStart(64, "0"),
  decoded_event: {
    label: "Transfer",
    signature: "Transfer(address,address,uint256)",
    type: "event",
    params: [
      { name: "from", value: sender, type: "address" },
      { name: "to", value: wallet, type: "address" },
      { name: "amount", value: amount, type: "uint256" },
    ],
  },
});

// Another address calls `transfer` on the token contract: the wallet is only in the Transfer log.
const tokenSendTx = (logs: unknown[]) => ({
  hash: "0xsend",
  block_number: "11",
  transaction_index: "0",
  block_timestamp: "2026-01-02T00:00:00.000Z",
  from_address: sender,
  to_address: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
  value: "0",
  input: "0xa9059cbb",
  logs,
  internal_transactions: [],
}) as never;

const USDC = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913";
const SPAM = "0x00000000000000000000000000000000000000e5";

test("tokens of a known asset sent by another address are capital in", () => {
  const [classified] = classifyTransactionsChronologically({
    transactions: [tokenSendTx([transferLog(USDC, 0, "2500000")])],
    walletAddress: wallet as never,
    chainId: 8453,
  });
  assert.equal(classified.classification.eventType, "cash_in_token_transfer");
  assert.equal(classified.classification.eventFamily, "cashflow");
  assert.equal(classified.classification.coverageStatus, "full");

  const movements = extractCanonicalMovements({ walletAddress: wallet, transaction: classified.tx })
    .map((movement) => ({ direction: movement.direction, tokenAddress: movement.tokenAddress ?? null, amountRaw: movement.amountRaw ?? null }));
  const result = accountCashAndResidualInventory({
    events: [{
      id: "e3",
      chainId: 8453,
      walletAddress: wallet,
      eventType: classified.classification.eventType,
      eventFamily: classified.classification.eventFamily,
      occurredAt: new Date("2026-01-02T00:00:00.000Z"),
      txHash: "0xsend",
      sequenceIndex: 0,
      coverageStatus: "full",
      confidence: "high",
      reasonCodes: [],
      evidenceJson: { movements },
    }],
  });
  assert.deepEqual(result.cashFlows.map((flow) => [flow.flowKind, flow.tokenAddress, flow.amountRaw]), [["cash_in", USDC, "2500000"]]);
});

test("a token registered in the ABI registry as a pool counts as a known asset", () => {
  const pool = "0x00000000000000000000000000000000000000f7";
  const registry = new Map([[pool, { chainId: 8453, address: pool, expectedKind: "pool" }]]) as never;
  const [classified] = classifyTransactionsChronologically({
    transactions: [tokenSendTx([transferLog(pool, 0, "10")])],
    walletAddress: wallet as never,
    chainId: 8453,
    registry,
  });
  assert.equal(classified.classification.eventType, "cash_in_token_transfer");
});

test("unknown tokens sent by another address are excluded as unrecognized, never claimed as spam", () => {
  const [classified] = classifyTransactionsChronologically({
    transactions: [tokenSendTx([transferLog(SPAM, 0, "1000")])],
    walletAddress: wallet as never,
    chainId: 8453,
  });
  assert.equal(classified.classification.eventType, "excluded_unrecognized_asset_transfer");
  assert.equal(classified.classification.coverageStatus, "excluded");
  assert.deepEqual(classified.classification.reasonCodes, ["third_party_transaction", "unrecognized_asset"]);
});

test("known and unknown assets arriving together stay unresolved", () => {
  const [classified] = classifyTransactionsChronologically({
    transactions: [tokenSendTx([transferLog(USDC, 0, "1"), transferLog(SPAM, 1, "1")])],
    walletAddress: wallet as never,
    chainId: 8453,
  });
  assert.equal(classified.classification.eventType, "third_party_transaction_unattributed");
  assert.deepEqual(classified.classification.reasonCodes, ["third_party_transaction", "mixed_known_and_unknown_assets"]);
});

test("core tokens are only known on the chain they belong to", () => {
  const [classified] = classifyTransactionsChronologically({
    transactions: [tokenSendTx([transferLog(USDC, 0, "1")])],
    walletAddress: wallet as never,
    chainId: 10,
  });
  assert.equal(classified.classification.eventType, "excluded_unrecognized_asset_transfer");
});

const spoofedOutLog = (token: string, amount: string) => ({
  ...transferLog(token, 0, amount),
  topic1: padTopic(wallet),
  topic2: padTopic(sender),
  decoded_event: {
    label: "Transfer",
    signature: "Transfer(address,address,uint256)",
    type: "event",
    params: [
      { name: "from", value: wallet, type: "address" },
      { name: "to", value: sender, type: "address" },
      { name: "amount", value: amount, type: "uint256" },
    ],
  },
});

test("address poisoning: an unknown token faking a transfer out of the wallet moves nothing and is excluded", () => {
  const [classified] = classifyTransactionsChronologically({
    transactions: [tokenSendTx([spoofedOutLog(SPAM, "9343576616")])],
    walletAddress: wallet as never,
    chainId: 8453,
  });
  assert.equal(classified.classification.eventType, "excluded_unrecognized_asset_transfer");
  assert.equal(classified.classification.coverageStatus, "excluded");
});

test("address poisoning: a zero-amount transferFrom of a known token has no economic effect and is excluded", () => {
  const [classified] = classifyTransactionsChronologically({
    transactions: [tokenSendTx([spoofedOutLog(USDC, "0")])],
    walletAddress: wallet as never,
    chainId: 8453,
  });
  assert.equal(classified.classification.eventType, "zero_value_external_noop");
  assert.equal(classified.classification.coverageStatus, "excluded");
  assert.deepEqual(classified.classification.reasonCodes, ["third_party_transaction", "no_economic_effect"]);
});

test("a known asset pulled out of the wallet by a third party is a cash out", () => {
  const [classified] = classifyTransactionsChronologically({
    transactions: [tokenSendTx([spoofedOutLog(USDC, "500")])],
    walletAddress: wallet as never,
    chainId: 8453,
  });
  assert.equal(classified.classification.eventType, "cash_out_token_transfer");
  assert.equal(classified.classification.eventFamily, "cashflow");

  const movements = extractCanonicalMovements({ walletAddress: wallet, transaction: classified.tx })
    .map((movement) => ({ direction: movement.direction, tokenAddress: movement.tokenAddress ?? null, amountRaw: movement.amountRaw ?? null }));
  const result = accountCashAndResidualInventory({
    events: [{
      id: "e4",
      chainId: 8453,
      walletAddress: wallet,
      eventType: classified.classification.eventType,
      eventFamily: classified.classification.eventFamily,
      occurredAt: new Date("2026-01-02T00:00:00.000Z"),
      txHash: "0xsend",
      sequenceIndex: 0,
      coverageStatus: "full",
      confidence: "high",
      reasonCodes: [],
      evidenceJson: { movements },
    }],
  });
  assert.deepEqual(result.cashFlows.map((flow) => [flow.flowKind, flow.tokenAddress, flow.amountRaw]), [["cash_out", USDC, "500"]]);
});

test("a protocol NFT received from another address is a transfer-in that needs origin backfill, not capital in", () => {
  const votingEscrow = "0xebf418fe2512e7e6bd9b87a8f0f294acdc67e6b4";
  const nftLog = {
    log_index: "0",
    address: votingEscrow,
    topic0: TRANSFER_TOPIC,
    topic1: padTopic(sender),
    topic2: padTopic(wallet),
    topic3: "0x" + (110971n).toString(16).padStart(64, "0"),
    data: "0x",
    decoded_event: {
      label: "Transfer",
      signature: "Transfer(address,address,uint256)",
      type: "event",
      params: [
        { name: "from", value: sender, type: "address" },
        { name: "to", value: wallet, type: "address" },
        { name: "tokenId", value: "110971", type: "uint256" },
      ],
    },
  };
  const [classified] = classifyTransactionsChronologically({
    transactions: [tokenSendTx([nftLog])],
    walletAddress: wallet as never,
    chainId: 8453,
  });
  assert.equal(classified.classification.eventType, "nft_received_by_transfer");
  assert.equal(classified.classification.eventFamily, "activity");
  assert.equal(classified.classification.coverageStatus, "partial");
  assert.deepEqual(classified.classification.evidence.nfts, [{ contract: votingEscrow, tokenId: "110971" }]);
});

test("the stored classified row of a third-party transaction carries the guarded outcome, not the decoded call", () => {
  const tx = thirdPartyTx([{ from: contract, to: wallet, value: "1" }]);
  const [classified] = classifyTransactionsChronologically({
    transactions: [tx],
    walletAddress: wallet as never,
    chainId: 8453,
  });
  const row = toClassifiedTransactionValues({
    canonicalTransactionId: "canonical-1",
    chainId: 8453,
    walletAddress: wallet as never,
    tx,
    registry: new Map(),
    sequenceIndex: 0,
    thirdPartyClassification: classified.classification,
  });
  assert.equal(row.classification, "cash_in_native_internal");
  assert.equal(row.confidence, "high");
  assert.equal(row.needsResolution, false);
  assert.equal(row.reason, "third_party_transaction");
});

test("a received protocol NFT is stored as still needing resolution of its origin", () => {
  const nftTx = {
    hash: "0xnftrow",
    block_number: "11",
    transaction_index: "0",
    block_timestamp: "2026-01-02T00:00:00.000Z",
    from_address: relayer,
    to_address: contract,
    value: "0",
    input: "0x",
    logs: [{
      address: "0xebf418fe2512e7e6bd9b87a8f0f294acdc67e6b4",
      log_index: "1",
      topic3: "0x0000000000000000000000000000000000000000000000000000000000000007",
      decoded_event: { label: "Transfer", params: [{ name: "from", value: relayer }, { name: "to", value: wallet }, { name: "tokenId", value: "7" }] },
    }],
    internal_transactions: [],
  } as never;
  const [classified] = classifyTransactionsChronologically({ transactions: [nftTx], walletAddress: wallet as never, chainId: 8453 });
  assert.equal(classified.classification.eventType, "nft_received_by_transfer");
  const row = toClassifiedTransactionValues({
    canonicalTransactionId: "canonical-2",
    chainId: 8453,
    walletAddress: wallet as never,
    tx: nftTx,
    registry: new Map(),
    sequenceIndex: 0,
    thirdPartyClassification: classified.classification,
  });
  assert.equal(row.needsResolution, true);
});

test("a third-party domain event only carries the wallet's own successful non-zero movements", () => {
  const movement = (direction: string, amountRaw: string, movementKind = "transfer") => ({ direction, amountRaw, movementKind });
  const movements = [
    movement("in", "5"),
    movement("internal", "7"),
    movement("in", "9", "failed_internal_transfer"),
    movement("out", "0"),
  ];
  assert.deepEqual(thirdPartyEventMovements(movements, "full"), [movement("in", "5")]);
  assert.deepEqual(thirdPartyEventMovements(movements, "excluded"), [movement("in", "5"), movement("out", "0")]);
});
