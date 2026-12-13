/**
 * The Ethereum legs of the bridge sequence (docs/aero-migration/fases/fase-6-multichain.md,
 * tx 2 and tx 3; odd/tasks/aero-fase-6-multichain.md S9). Both transactions are real Ethereum
 * receipts; the variants without logs or links are SYNTHETIC edits of them.
 */
import assert from "node:assert/strict";
import test from "node:test";

import type { Address, MoralisDecodedTransaction } from "@/server/analysis/decoded-history";
import { aeroFacts } from "@/server/protocols/aero/basicPoolChain";
import { withBundledAbis } from "@/server/protocols/aero/bundledAbis";
import { METAROUTER_FIXTURE_WALLET, metarouterTx } from "@/server/protocols/aero/metarouterFixtureTx";
import { registry as baseRegistry } from "@/server/protocols/aero/syntheticMetarouterTx";

import { classifyTransactionsChronologically, type CrossChainMessages } from "./chronological-classifier";

const ETHEREUM_USDC = "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48";
const BASE_USDC = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913";
/** The wallet's interchain account on Base for calls from Ethereum (real tx 0x033e5883 on Base). */
const WALLET_ACCOUNT_ON_BASE = "0x80904b15b8ba41d9905ab962ce648819f213aed6";
/** `messageId` of the Base bridge-out (tx 1), processed on Ethereum in tx 2. */
const BASE_BRIDGE_MESSAGE = "0x33d84c0505376a5f128ee2d3bf540435d604d0a1e2f37b46dfde10ccd95e55b5";
const NO_MESSAGES: CrossChainMessages = { dispatched: new Set(), delivered: new Set() };

function classify(tx: MoralisDecodedTransaction, chainId: number, crossChainMessages: CrossChainMessages = NO_MESSAGES) {
  const [item] = classifyTransactionsChronologically({
    transactions: [tx],
    walletAddress: METAROUTER_FIXTURE_WALLET as Address,
    chainId,
    registry: chainId === 8453 ? baseRegistry() : withBundledAbis(chainId, new Map()),
    basicFacts: aeroFacts(),
    crossChainMessages,
  });
  return [item!.classification, ...(item!.additionalClassifications ?? [])];
}

const flows = (movements: Array<{ direction?: string; tokenAddress?: string | null; amountRaw: string | null; assetType: string }> | undefined) =>
  (movements ?? []).map((movement) => `${movement.direction}:${movement.assetType === "native" ? "native" : movement.tokenAddress}:${movement.amountRaw}`).sort();

test("tx 3: a bridge to the wallet's interchain account on Base is a transfer inside the wallet, and the remote call is the wallet's own", () => {
  const events = classify(metarouterTx("ethereum-bridge-out"), 1);

  assert.deepEqual(events.map((event) => [event.eventType, event.eventFamily, event.coverageStatus, event.reasonCodes]), [
    ["bridge_remote_call", "transfer", "full", []],
    ["bridge_transfer_out", "transfer", "partial", ["bridge_delivery_pending"]],
  ]);
  assert.deepEqual(flows(events[0]!.movements), ["out:native:209748799225017"]);
  assert.deepEqual(flows(events[1]!.movements), [`out:${ETHEREUM_USDC}:39392350597`, "out:native:43694650045566"]);
  assert.equal(events[0]!.metadataJson?.destinationDomain, 8453);
  assert.equal(events[0]!.metadataJson?.account, WALLET_ACCOUNT_ON_BASE);
  assert.equal(events[0]!.metadataJson?.commitment, "0x2b8fbe8ed41f5f2f2dc2a52cacf17efc68066b626f7ee2cac3eb71d6039ba73b");
  assert.equal(events[1]!.metadataJson?.recipient, WALLET_ACCOUNT_ON_BASE);
  assert.equal(events[1]!.metadataJson?.recipientKind, "interchain_account");
  // The USDC message, delivered to the account in Base tx 4.
  assert.equal(events[1]!.metadataJson?.messageId, "0x9f7c8301d4e8c9eefc9cdba0012ff77738b7b7a9633646e59644288c4e091968");
});

test("tx 3 without its RemoteCallDispatched log: the cross-chain call is not the wallet's by evidence", () => {
  const tx = metarouterTx("ethereum-bridge-out");
  const stripped = { ...tx, logs: (tx.logs ?? []).filter((log) => log.topic0?.toLowerCase() !== "0xa82f02bdb198e6cca80598e390600aa519d0f9efca0322efa45096af14fa2087") };
  const events = classify(stripped, 1);
  const unresolved = events.find((event) => event.eventType === "router_execute");
  assert.equal(unresolved?.coverageStatus, "unresolved");
  assert.deepEqual(unresolved?.reasonCodes, ["metarouter_operation_without_evidence"]);
});

test("tx 2: a warp-route delivery of the wallet's own Base bridge is a transfer in, linked by its messageId", () => {
  const events = classify(metarouterTx("ethereum-bridge-in"), 1, { dispatched: new Set([BASE_BRIDGE_MESSAGE]), delivered: new Set() });

  assert.deepEqual(events.map((event) => [event.eventType, event.eventFamily, event.coverageStatus, event.reasonCodes]), [
    ["bridge_transfer_in", "transfer", "full", ["third_party_transaction"]],
  ]);
  // A third-party event takes the wallet's own movements when it is persisted.
  assert.equal(events[0]!.evidence.movementCount, 1);
  assert.equal(events[0]!.metadataJson?.messageId, BASE_BRIDGE_MESSAGE);
  assert.equal(events[0]!.metadataJson?.originDomain, 8453);
  assert.equal(events[0]!.metadataJson?.route, "0xe1de9910fe71cc216490ac7fcf019e13a34481d7");
});

test("tx 2 without the wallet's dispatch: the delivery is not linked, so it is neither capital nor a transfer", () => {
  const events = classify(metarouterTx("ethereum-bridge-in"), 1);

  assert.deepEqual(events.map((event) => [event.eventType, event.coverageStatus, event.reasonCodes]), [
    ["third_party_transaction_unattributed", "unresolved", ["third_party_transaction", "bridge_origin_unlinked"]],
  ]);
  // The messageId stays on the event so a later run of the origin chain can link it.
  assert.equal(events[0]!.metadataJson?.messageId, BASE_BRIDGE_MESSAGE);
});

test("tx 1: once the destination recorded the delivery, the Base bridge-out is no longer pending", () => {
  const events = classify(metarouterTx("bridge-out"), 8453, { dispatched: new Set(), delivered: new Set([BASE_BRIDGE_MESSAGE]) });
  const bridge = events.find((event) => event.eventType === "bridge_transfer_out");
  assert.equal(bridge?.coverageStatus, "full");
  assert.deepEqual(bridge?.reasonCodes, []);
  assert.deepEqual(flows(bridge?.movements), [`out:${BASE_USDC}:38543224430`, "out:native:176165250000000"]);
});

test("a native warp delivery cannot be scoped by log, so it stays unresolved and is never capital in", () => {
  const tx = metarouterTx("ethereum-bridge-in");
  const TRANSFER = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
  // SYNTHETIC: the route delivers native coin (an internal transfer, no log) instead of USDC.
  const native = {
    ...tx,
    logs: (tx.logs ?? []).filter((log) => !(log.topic0?.toLowerCase() === TRANSFER
      && `0x${log.topic2?.slice(-40)}`.toLowerCase() === METAROUTER_FIXTURE_WALLET.toLowerCase())),
    internal_transactions: [{ from: "0xe1de9910fe71cc216490ac7fcf019e13a34481d7", to: METAROUTER_FIXTURE_WALLET, value: "1000" }] as never,
  };
  for (const messages of [NO_MESSAGES, { dispatched: new Set([BASE_BRIDGE_MESSAGE]), delivered: new Set<string>() }]) {
    const events = classify(native, 1, messages);
    assert.deepEqual(events.map((event) => [event.eventType, event.coverageStatus, event.reasonCodes]), [
      ["third_party_transaction_unattributed", "unresolved", ["third_party_transaction", "bridge_delivery_attribution_unavailable"]],
    ]);
  }
});
