import assert from "node:assert/strict";
import test from "node:test";

import { crossChainMessagesFromEvents } from "./cross-chain-messages";

test("the wallet's events on its other chains split into dispatched and delivered Hyperlane messages", () => {
  const messages = crossChainMessagesFromEvents([
    { eventType: "bridge_transfer_out", metadataJson: { messageId: "0xAA", destinationDomain: 1 } },
    { eventType: "bridge_remote_call", metadataJson: { messageId: "0xbb", destinationDomain: 8453 } },
    { eventType: "bridge_transfer_in", metadataJson: { messageId: "0xcc", originDomain: 8453 } },
    // An unlinked delivery still proves the message arrived.
    { eventType: "third_party_transaction_unattributed", metadataJson: { messageId: "0xdd", originDomain: 1 } },
    // A bridge-out to an unverified recipient is not one of the wallet's own dispatches.
    { eventType: "bridge_transfer_out", metadataJson: { messageId: "0xee", recipientKind: "unverified" } },
    { eventType: "swap", metadataJson: { messageId: "0xff" } },
    { eventType: "bridge_transfer_out", metadataJson: null },
  ]);
  assert.deepEqual([...messages.dispatched].sort(), ["0xaa", "0xbb"]);
  assert.deepEqual([...messages.delivered].sort(), ["0xcc", "0xdd"]);
});

test("a batched arrival records every one of its messages as delivered, linked or not", () => {
  const messages = crossChainMessagesFromEvents([
    { eventType: "bridge_transfer_in", metadataJson: { messageIds: ["0xA1", "0xa2"] } },
    { eventType: "third_party_transaction_unattributed", metadataJson: { messageIds: ["0xa3"] } },
  ]);
  assert.deepEqual([...messages.delivered].sort(), ["0xa1", "0xa2", "0xa3"]);
  assert.deepEqual([...messages.dispatched], []);
});
