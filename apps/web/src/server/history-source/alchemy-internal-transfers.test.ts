import assert from "node:assert/strict";
import test from "node:test";

import { collectInternalTransfers } from "./alchemy-internal-transfers";
import type { RawInternalTransfer } from "./normalize";

test("collectInternalTransfers keeps exact amounts, dedupes by uniqueId and skips confirmed zero values", () => {
  const collected = new Map<string, RawInternalTransfer>();
  collectInternalTransfers(collected, [
    { hash: "0xaa", uniqueId: "0xaa:internal:1", from: "0x1", to: "0x2", rawContract: { value: "0x10" } },
    { hash: "0xaa", uniqueId: "0xAA:internal:1", from: "0x1", to: "0x2", rawContract: { value: "0x10" } },
    { hash: "0xbb", uniqueId: "0xbb:internal:1", from: "0x1", to: "0x2", rawContract: { value: "0x0" } },
  ]);
  assert.deepEqual([...collected.values()], [{ transactionHash: "0xaa", from: "0x1", to: "0x2", value: 16n }]);
});

test("collectInternalTransfers rejects a transfer without an exact amount instead of dropping it", () => {
  assert.throws(
    () => collectInternalTransfers(new Map(), [{ hash: "0xcc", uniqueId: "0xcc:internal:1", rawContract: {} }]),
    /ALCHEMY_INTERNAL_TRANSFER_MALFORMED:0xcc/,
  );
});

test("collectInternalTransfers rejects a transfer without a hash", () => {
  assert.throws(
    () => collectInternalTransfers(new Map(), [{ uniqueId: "x:internal:1", rawContract: { value: "0x1" } }]),
    /ALCHEMY_INTERNAL_TRANSFER_MALFORMED:x:internal:1/,
  );
});
