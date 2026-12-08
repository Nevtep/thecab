/** A lock or position the wallet sends away, and rebases claimed in any shape of call. */
import assert from "node:assert/strict";
import test from "node:test";
import { encodeFunctionData, parseAbi } from "viem";

import type { Address, MoralisDecodedLog, MoralisDecodedTransaction } from "@/server/analysis/decoded-history";

import { accountGovernance, accountManualDeposits, type EngineV2DomainEventLike } from "../accounting";
import { classifyTransactionsChronologically } from "../classification/chronological-classifier";
import { loadSnapshotAbiRegistry } from "./classification-snapshot";

const WALLET = "0x000000000000000000000000000000000000a11e";
const OTHER = "0x000000000000000000000000000000000000b0b0";
const VE_AERO = "0xebf418fe2512e7e6bd9b87a8f0f294acdc67e6b4";
const NPM = "0x827922686190790b37229fd06084350e74485b72";
const DISTRIBUTOR = "0x227f65131a261548b057215bb1d5ab2997964c7d";
const transferAbi = parseAbi(["function transferFrom(address from, address to, uint256 tokenId)"]);

function classify(to: string, input: string, logs: MoralisDecodedLog[]) {
  const [item] = classifyTransactionsChronologically({
    transactions: [{ hash: "0xabc", from_address: WALLET, to_address: to, receipt_status: "1", input, block_timestamp: "2026-07-09T03:40:00.000Z", logs } as MoralisDecodedTransaction],
    walletAddress: WALLET as Address, chainId: 8453, registry: loadSnapshotAbiRegistry(),
  });
  return [item!.classification, ...(item!.additionalClassifications ?? [])];
}

const nftTransfer = (contract: string): MoralisDecodedLog => ({
  address: contract,
  decoded_event: { label: "Transfer", signature: "Transfer(address,address,uint256)", params: [{ name: "from", value: WALLET }, { name: "to", value: OTHER }, { name: "tokenId", value: "7" }] },
});
const send = (contract: string) => classify(contract, encodeFunctionData({ abi: transferAbi, functionName: "transferFrom", args: [WALLET as Address, OTHER as Address, 7n] }), [nftTransfer(contract)]);

const asEvent = (classification: ReturnType<typeof classify>[number], over: Partial<EngineV2DomainEventLike> = {}): EngineV2DomainEventLike => ({
  id: "sent", chainId: 8453, walletAddress: WALLET, eventType: classification.eventType, eventFamily: classification.eventFamily,
  occurredAt: new Date("2026-07-09T00:00:00.000Z"), txHash: "0xabc", sequenceIndex: 1, coverageStatus: classification.coverageStatus,
  confidence: classification.confidence, reasonCodes: classification.reasonCodes, metadataJson: classification.metadataJson ?? {},
  evidenceJson: { movements: classification.movements ?? [] }, ...over,
});

test("sending a lock away closes it with the quantity its history gives", () => {
  const [sent] = send(VE_AERO);
  assert.equal(sent!.eventType, "nft_sent_by_transfer");

  const created = asEvent(sent!, {
    id: "created", eventType: "governance_lock_created", eventFamily: "governance", sequenceIndex: 0, reasonCodes: [],
    metadataJson: { votingEscrowAddress: VE_AERO, lockTokenId: "7", lockAmountRaw: "100" }, evidenceJson: {},
  });
  const result = accountGovernance({ events: [created, asEvent(sent!)] });

  assert.equal(result.locks[0]!.status, "withdrawn");
  assert.equal(result.events[1]!.amountRaw, "100");
});

test("sending a position away closes the deposit without inventing a value", () => {
  const [sent] = send(NPM);
  assert.equal(sent!.eventType, "nft_sent_by_transfer");

  const mint = asEvent(sent!, {
    id: "mint", eventType: "manual_position_created", eventFamily: "deposit", sequenceIndex: 0, coverageStatus: "full", reasonCodes: [],
    metadataJson: { positionManagerAddress: NPM, tokenId: "7", valueUsd: "100" }, evidenceJson: {},
  });
  const [deposit] = accountManualDeposits({ events: [mint, asEvent(sent!)] });

  assert.equal(deposit!.status, "closed");
  assert.equal(deposit!.currentOrCloseValueUsd, null);
  assert.equal(deposit!.capitalOutUsd, "0");
  assert.equal(deposit!.coverageStatus, "partial");
  assert.ok(deposit!.reasonCodes.includes("transferred_to_external_wallet"));
});

test("every rebase the distributor logs is recorded, whatever call claimed it", () => {
  const claimed = (tokenId: string, amount: string): MoralisDecodedLog => ({
    address: DISTRIBUTOR,
    decoded_event: { label: "Claimed", signature: "Claimed(uint256,uint256,uint256,uint256)", params: [{ name: "tokenId", value: tokenId }, { name: "amount", value: amount }] },
  });
  const abi = parseAbi(["function claimMany(uint256[] _tokenIds)"]);
  const events = classify(DISTRIBUTOR, encodeFunctionData({ abi, functionName: "claimMany", args: [[7n, 9n]] }), [claimed("7", "17"), claimed("9", "3")]);

  assert.deepEqual(events.map((event) => [event.eventType, event.metadataJson?.lockTokenId, event.metadataJson?.amountRaw]), [
    ["governance_rebase_claim", "7", "17"], ["governance_rebase_claim", "9", "3"],
  ]);
});
