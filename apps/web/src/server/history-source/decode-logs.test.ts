import assert from "node:assert/strict";
import test from "node:test";

import { decodeTransactionLogs, planCanonicalLogDecodeWrites } from "./decode-logs";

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

test("overloaded events are matched by selector, not by name", () => {
  const overloaded = [
    { type: "event", name: "Deposit", inputs: [{ name: "owner", type: "address", indexed: true }, { name: "amount", type: "uint256", indexed: false }, { name: "extra", type: "uint256", indexed: false }] },
    { type: "event", name: "Deposit", inputs: [{ name: "owner", type: "address", indexed: true }, { name: "amount", type: "uint256", indexed: false }] },
  ];
  const out = decodeTransactionLogs({
    hash: "0x2",
    logs: [{ address: pool, topic0: "0xe1fffcc4923d04b559f4d29a8bfc6cda04eb5b0d3c460751c2402c5c5cc9109c", topic1: "0x" + "0".repeat(24) + "11".repeat(20), data: "0x" + "0".repeat(63) + "9", decoded_event: null }],
  } as never, new Map([[pool, { abi: overloaded }]]) as never) as { logs: Array<{ decoded_event: { signature: string; params: Array<{ name: string; value: string }> } }> };
  assert.equal(out.logs[0].decoded_event.signature, "Deposit(address,uint256)");
  assert.deepEqual(out.logs[0].decoded_event.params.map((param) => param.name), ["owner", "amount"]);
});

test("planCanonicalLogDecodeWrites skips already-decoded rows and batches the rest", () => {
  const update = (txHash: string, logIndex: number) => ({ txHash, logIndex, decodedEventJson: { label: "X" } });
  const updates = [update("0xa", 1), update("0xa", 2), update("0xb", 0), update("0xc", 5)];
  const batches = planCanonicalLogDecodeWrites(updates, new Set(["0xa:1", "0xb:0", "0xc:5"]), 2);
  assert.deepEqual(batches.map((batch) => batch.map((item) => `${item.txHash}:${item.logIndex}`)), [["0xa:1", "0xb:0"], ["0xc:5"]]);
  assert.deepEqual(planCanonicalLogDecodeWrites(updates, new Set(), 2), []);
});
