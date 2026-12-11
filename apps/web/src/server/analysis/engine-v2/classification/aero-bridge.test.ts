/**
 * Bridges as transfers inside the wallet (odd/tasks/aero-fase-6-bridges.md S1-S4).
 * The bridge-out and the return delivery are real Base transactions; the
 * third-party recipient and the foreign delivery are SYNTHETIC variants of them.
 */
import assert from "node:assert/strict";
import test from "node:test";

import type { Address, MoralisDecodedTransaction } from "@/server/analysis/decoded-history";
import { aeroFacts } from "@/server/protocols/aero/basicPoolChain";
import { walletInterchainAccount } from "@/server/protocols/aero/hyperlane";
import { METAROUTER_FIXTURE_WALLET, metarouterTx } from "@/server/protocols/aero/metarouterFixtureTx";
import {
  THIRD_PARTY, TOKEN_A, TOKEN_B, WALLET, buildTx, commandInput, erc20, executeData, registry,
} from "@/server/protocols/aero/syntheticMetarouterTx";

import { classifyTransactionsChronologically } from "./chronological-classifier";

const USDC = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913";
const CBBTC = "0xcbb7c0000ab88b473b1f5afd9ef808440eed33bf";
const WARP_ROUTE = "0x37e637891a558b5b621723cbf8fc771525f280c1";
const SENT_TRANSFER_REMOTE = "0xd229aacb94204188fe8042965fa6b269c62dc5818b21238779ab64bdd17efeec";
const OTHER_WALLET = "0x00000000000000000000000000000000000b0b00";

function classify(tx: MoralisDecodedTransaction, walletAddress: string = METAROUTER_FIXTURE_WALLET) {
  const [item] = classifyTransactionsChronologically({
    transactions: [tx], walletAddress: walletAddress as Address, chainId: 8453, registry: registry(), basicFacts: aeroFacts(),
  });
  return [item!.classification, ...(item!.additionalClassifications ?? [])];
}

const flows = (movements: Array<{ direction?: string; tokenAddress?: string | null; amountRaw: string | null; assetType: string }> | undefined) =>
  (movements ?? []).map((movement) => `${movement.direction}:${movement.assetType === "native" ? "native" : movement.tokenAddress}:${movement.amountRaw}`).sort();

test("the wallet's own interchain account derives from the Metarouter message (real tx 0x033e5883)", () => {
  assert.equal(walletInterchainAccount({
    chainId: 8453,
    origin: 1,
    remoteRouter: "0x000000000000000000000000d61f078592ced81449a7405d837ff1b963b830ea",
    wallet: METAROUTER_FIXTURE_WALLET,
  }), "0x80904b15b8ba41d9905ab962ce648819f213aed6");
});

test("a bridge to the wallet itself is a transfer out of Base, and the batch swap is booked apart", () => {
  const events = classify(metarouterTx("bridge-out"));

  assert.deepEqual(events.map((event) => [event.eventType, event.coverageStatus, event.reasonCodes]), [
    ["swap", "full", []],
    ["bridge_transfer_out", "partial", ["bridge_delivery_pending"]],
  ]);
  assert.deepEqual(flows(events[0]!.movements), [`in:${USDC}:38543225297`, `out:${CBBTC}:54000000`]);
  assert.deepEqual(flows(events[1]!.movements), [`out:${USDC}:38543224430`, "out:native:176165250000000"]);
  assert.deepEqual(events[1]!.metadataJson, {
    tokenAddress: USDC,
    bridge: WARP_ROUTE,
    destinationDomain: 1,
    recipient: METAROUTER_FIXTURE_WALLET,
    recipientKind: "wallet",
    sentAmountRaw: "38543224430",
    deliveredAmountRaw: "38537443814",
    bridgeFeeRaw: "5780616",
    messageFeeRaw: "176165250000000",
    messageId: "0x33d84c0505376a5f128ee2d3bf540435d604d0a1e2f37b46dfde10ccd95e55b5",
    protocolVersion: "aero",
  });
});

test("a bridge to an address this chain cannot verify as the wallet's stays unresolved, never a cash out", () => {
  const bridge = (recipient: string) => commandInput(0x12, {
    token: TOKEN_A, bridge: WARP_ROUTE, domain: 1, recipient,
  });
  const sent = (recipient: string) => ({
    address: WARP_ROUTE,
    topics: [SENT_TRANSFER_REMOTE, `0x${"1".padStart(64, "0")}`, `0x${recipient.slice(2).padStart(64, "0")}`],
    data: `0x${(90n).toString(16).padStart(64, "0")}` as `0x${string}`,
  });
  const tx = (recipient: string) => buildTx({
    data: executeData([{ byte: 0x12, input: bridge(recipient) }]),
    logs: [erc20(TOKEN_A, WALLET, WARP_ROUTE, 100n), sent(recipient)],
  });

  const own = classify(tx(WALLET), WALLET);
  assert.deepEqual(own.map((event) => [event.eventType, event.coverageStatus]), [["bridge_transfer_out", "partial"]]);

  const foreign = classify(tx(THIRD_PARTY), WALLET);
  assert.deepEqual(foreign.map((event) => [event.eventType, event.coverageStatus, event.reasonCodes]), [
    ["bridge_transfer_out", "unresolved", ["bridge_recipient_unverified", "bridge_delivery_pending"]],
  ]);
  assert.deepEqual(flows(foreign[0]!.movements), [`out:${TOKEN_A}:100`]);
});

test("a bridge command without its transfer log stays unresolved", () => {
  const events = classify(buildTx({
    data: executeData([{ byte: 0x12, input: commandInput(0x12, { token: TOKEN_A, bridge: WARP_ROUTE, domain: 1, recipient: WALLET }) }]),
    logs: [erc20(TOKEN_A, WALLET, WARP_ROUTE, 100n)],
  }), WALLET);

  assert.deepEqual(events.map((event) => [event.eventType, event.coverageStatus]), [["router_execute", "unresolved"]]);
  assert.deepEqual(events[0]!.reasonCodes, ["metarouter_operation_without_evidence"]);
});

test("two bridges on one route with a single log are not paired by guess", () => {
  const input = commandInput(0x12, { token: TOKEN_A, bridge: WARP_ROUTE, domain: 1, recipient: WALLET });
  const events = classify(buildTx({
    // The first command may revert; only one SentTransferRemote exists.
    data: executeData([{ byte: 0x92, input }, { byte: 0x12, input }]),
    logs: [erc20(TOKEN_A, WALLET, WARP_ROUTE, 100n), {
      address: WARP_ROUTE,
      topics: [SENT_TRANSFER_REMOTE, `0x${"1".padStart(64, "0")}`, `0x${WALLET.slice(2).padStart(64, "0")}`],
      data: `0x${(100n).toString(16).padStart(64, "0")}` as `0x${string}`,
    }],
  }), WALLET);

  assert.deepEqual(events.map((event) => [event.eventType, event.coverageStatus]), [["router_execute", "unresolved"]]);
  assert.deepEqual(events[0]!.reasonCodes, ["metarouter_operation_without_evidence"]);
});

test("cross-chain commands without a reader stay unsupported", () => {
  const events = classify(buildTx({ data: executeData([{ byte: 0x14 }]), logs: [] }), WALLET);

  assert.deepEqual(events.map((event) => [event.eventType, event.coverageStatus]), [["router_execute", "unresolved"]]);
  assert.deepEqual(events[0]!.reasonCodes, ["metarouter_operation_not_supported"]);
});

test("funds delivered by the wallet's own interchain account come back as a transfer in", () => {
  const events = classify(metarouterTx("bridge-return-delivery"));

  assert.deepEqual(events.map((event) => [event.eventType, event.eventFamily, event.coverageStatus, event.reasonCodes]), [
    ["bridge_transfer_in", "transfer", "full", ["third_party_transaction"]],
  ]);
  assert.deepEqual(events[0]!.evidence, {
    sourceClassifier: "hyperlane-delivery",
    source: "transfer_to_wallet",
    movementCount: 1,
    deliveries: [{
      origin: 1,
      remoteRouter: "0x000000000000000000000000d61f078592ced81449a7405d837ff1b963b830ea",
      account: "0x80904b15b8ba41d9905ab962ce648819f213aed6",
    }],
    protocolVersion: "aero",
  });
});

test("a delivery by another wallet's interchain account is not the wallet's bridge", () => {
  const tx = metarouterTx("bridge-return-delivery");
  // Same delivery, but its cbBTC lands in another wallet: that wallet's account did not run it.
  const retargeted: MoralisDecodedTransaction = {
    ...tx,
    logs: tx.logs!.map((log) => (log.address?.toLowerCase() === CBBTC
      ? {
        ...log,
        topic2: `0x${OTHER_WALLET.slice(2).padStart(64, "0")}`,
        decoded_event: {
          ...log.decoded_event,
          params: log.decoded_event!.params!.map((param) => (param.name === "to" ? { ...param, value: OTHER_WALLET } : param)),
        },
      }
      : log)),
  };

  const events = classify(retargeted, OTHER_WALLET);
  assert.deepEqual(events.map((event) => event.eventType), ["cash_in_token_transfer"]);
});

test("a delivery counts only when the derived account itself executes, not when a topic names it", () => {
  const tx = metarouterTx("bridge-return-delivery");
  const account = "0x80904b15b8ba41d9905ab962ce648819f213aed6";
  const mentionOnly: MoralisDecodedTransaction = { ...tx, logs: tx.logs!.filter((log) => log.address?.toLowerCase() !== account) };

  assert.deepEqual(classify(mentionOnly).map((event) => event.eventType), ["cash_in_token_transfer"]);
});

test("an inflow outside the delivery's execution is not part of the bridge", () => {
  const tx = metarouterTx("bridge-return-delivery");
  const delivered = tx.logs!.find((log) => log.address?.toLowerCase() === CBBTC)!;
  // The same kind of payment, but before the Mailbox delivers anything.
  const unrelated: MoralisDecodedTransaction = { ...tx, logs: [{ ...delivered, log_index: "1" }, ...tx.logs!] };

  const events = classify(unrelated);
  assert.deepEqual(events.map((event) => [event.eventType, event.coverageStatus, event.reasonCodes]), [
    ["third_party_transaction_unattributed", "unresolved", ["third_party_transaction", "bridge_delivery_mixed_with_other_inflows"]],
  ]);
});

test("a swap that runs after the bridge is ordered after it", () => {
  const events = classify(buildTx({
    data: executeData([
      { byte: 0x12, input: commandInput(0x12, { token: TOKEN_A, bridge: WARP_ROUTE, domain: 1, recipient: WALLET }) },
      { byte: 0x08 },
    ]),
    logs: [
      erc20(TOKEN_A, WALLET, WARP_ROUTE, 100n),
      {
        address: WARP_ROUTE,
        topics: [SENT_TRANSFER_REMOTE, `0x${"1".padStart(64, "0")}`, `0x${WALLET.slice(2).padStart(64, "0")}`],
        data: `0x${(100n).toString(16).padStart(64, "0")}` as `0x${string}`,
      },
      erc20(TOKEN_B, WALLET, THIRD_PARTY, 50n),
      erc20(TOKEN_A, THIRD_PARTY, WALLET, 60n),
    ],
  }), WALLET);

  assert.deepEqual(events.map((event) => event.eventType), ["bridge_transfer_out", "swap"]);
  assert.deepEqual(flows(events[1]!.movements), [`in:${TOKEN_A}:60`, `out:${TOKEN_B}:50`]);
});

test("a skipped allowed-revert bridge does not move the swap after a later bridge", () => {
  const OTHER_ROUTE = "0x00000000000000000000000000000000000c0de0";
  const events = classify(buildTx({
    data: executeData([
      { byte: 0x92, input: commandInput(0x12, { token: TOKEN_A, bridge: OTHER_ROUTE, domain: 1, recipient: WALLET }) },
      { byte: 0x08 },
      { byte: 0x12, input: commandInput(0x12, { token: TOKEN_A, bridge: WARP_ROUTE, domain: 1, recipient: WALLET }) },
    ]),
    logs: [
      erc20(TOKEN_B, WALLET, THIRD_PARTY, 50n),
      erc20(TOKEN_A, THIRD_PARTY, WALLET, 160n),
      erc20(TOKEN_A, WALLET, WARP_ROUTE, 100n),
      {
        address: WARP_ROUTE,
        topics: [SENT_TRANSFER_REMOTE, `0x${"1".padStart(64, "0")}`, `0x${WALLET.slice(2).padStart(64, "0")}`],
        data: `0x${(100n).toString(16).padStart(64, "0")}` as `0x${string}`,
      },
    ],
  }), WALLET);

  assert.deepEqual(events.map((event) => event.eventType), ["swap", "bridge_transfer_out"]);
});

test("native funds in a transaction with the wallet's own delivery are not booked as new capital", () => {
  const tx = metarouterTx("bridge-return-delivery");
  const nativeReturn: MoralisDecodedTransaction = {
    ...tx,
    logs: tx.logs!.filter((log) => log.address?.toLowerCase() !== CBBTC),
    internal_transactions: [{ from: "0x80904b15b8ba41d9905ab962ce648819f213aed6", to: METAROUTER_FIXTURE_WALLET, value: "1000" }] as never,
  };

  const events = classify(nativeReturn);
  assert.deepEqual(events.map((event) => [event.eventType, event.coverageStatus, event.reasonCodes]), [
    ["third_party_transaction_unattributed", "unresolved", ["third_party_transaction", "bridge_delivery_attribution_unavailable"]],
  ]);
});

test("a payment after the delivery's last account log is not part of the bridge", () => {
  const tx = metarouterTx("bridge-return-delivery");
  const delivered = tx.logs!.find((log) => log.address?.toLowerCase() === CBBTC)!;
  const later: MoralisDecodedTransaction = { ...tx, logs: [...tx.logs!, { ...delivered, log_index: "99" }] };

  assert.deepEqual(classify(later).map((event) => [event.eventType, event.reasonCodes]), [
    ["third_party_transaction_unattributed", ["third_party_transaction", "bridge_delivery_mixed_with_other_inflows"]],
  ]);
});

test("swaps on both sides of a bridge leave the swap's place unresolved", () => {
  const bridgeInput = commandInput(0x12, { token: TOKEN_A, bridge: WARP_ROUTE, domain: 1, recipient: WALLET });
  const events = classify(buildTx({
    data: executeData([{ byte: 0x08 }, { byte: 0x12, input: bridgeInput }, { byte: 0x08 }]),
    logs: [
      erc20(TOKEN_B, WALLET, THIRD_PARTY, 50n),
      erc20(TOKEN_A, THIRD_PARTY, WALLET, 160n),
      erc20(TOKEN_A, WALLET, WARP_ROUTE, 100n),
      {
        address: WARP_ROUTE,
        topics: [SENT_TRANSFER_REMOTE, `0x${"1".padStart(64, "0")}`, `0x${WALLET.slice(2).padStart(64, "0")}`],
        data: `0x${(100n).toString(16).padStart(64, "0")}` as `0x${string}`,
      },
    ],
  }), WALLET);

  const swap = events.find((event) => event.eventType === "swap")!;
  assert.equal(swap.coverageStatus, "partial");
  assert.ok(swap.reasonCodes.includes("swap_order_unresolved"));
});

test("a later log that only names the interchain account does not extend the delivery", () => {
  const tx = metarouterTx("bridge-return-delivery");
  const delivered = tx.logs!.find((log) => log.address?.toLowerCase() === CBBTC)!;
  const usdcApproval = tx.logs!.find((log) => log.topic0?.toLowerCase().startsWith("0x8c5be1e5"))!;
  const spenderMention = {
    ...usdcApproval,
    log_index: "100",
    topic1: `0x${THIRD_PARTY.slice(2).padStart(64, "0")}`,
    topic2: `0x${"80904b15b8ba41d9905ab962ce648819f213aed6".padStart(64, "0")}`,
  };
  const later: MoralisDecodedTransaction = { ...tx, logs: [...tx.logs!, { ...delivered, log_index: "99" }, spenderMention] };

  assert.deepEqual(classify(later).map((event) => [event.eventType, event.reasonCodes]), [
    ["third_party_transaction_unattributed", ["third_party_transaction", "bridge_delivery_mixed_with_other_inflows"]],
  ]);
});
