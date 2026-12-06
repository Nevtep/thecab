import assert from "node:assert/strict";
import test from "node:test";

import { decodeTransactionLogs } from "./decode-logs";

const abi = [{
  type: "event",
  name: "Swap",
  inputs: [
    { name: "sender", type: "address", indexed: true },
    { name: "amount", type: "uint256", indexed: false },
  ],
}];
const pool = "0x00000000000000000000000000000000000000aa";
const topic0 = "0x562c219552544ec4c9d7a8eb850f80ea152973e315372bf4999fe7c953ea004f";
const registry = new Map([[pool, { abi }]]) as never;
const tx = (decoded: unknown) => ({
  hash: "0x1",
  logs: [{
    address: pool,
    topic0,
    topic1: "0x" + "0".repeat(24) + "11".repeat(20),
    data: "0x" + "0".repeat(63) + "5",
    decoded_event: decoded,
  }],
}) as never;

test("decodes non-standard events with the emitter ABI", () => {
  const out = decodeTransactionLogs(tx(null), registry) as { logs: Array<{ decoded_event: { label: string; params: Array<{ name: string; value: string }> } }> };
  const event = out.logs[0].decoded_event;
  assert.equal(event?.label, "Swap");
  assert.equal(event.params[0].name, "sender");
  assert.equal(event.params[0].value.toLowerCase(), "0x" + "11".repeat(20));
  assert.equal(event.params[1].value, "5");
});

test("leaves logs untouched without an ABI and never overwrites an existing decode", () => {
  const empty = decodeTransactionLogs(tx(null), new Map()) as { logs: Array<{ decoded_event: unknown }> };
  assert.equal(empty.logs[0].decoded_event, null);
  const existing = { label: "Transfer" };
  const kept = decodeTransactionLogs(tx(existing), registry) as { logs: Array<{ decoded_event: unknown }> };
  assert.equal(kept.logs[0].decoded_event, existing);
});
