import assert from "node:assert/strict";
import test from "node:test";

import { getBundledAbi, withBundledAbis } from "./bundledAbis";

const METAROUTER = "0x0fef9e88a7b76bcdbf451780c6774fe32965ee98";
const POSITION_MANAGER = "0x4857db576ee0e45f10525ec59527bfd10beec60b";

test("leaf chains decode the Metarouter, position managers and xAERO with the Base ABI of the same deployment", () => {
  const base = getBundledAbi(8453, METAROUTER)!;
  const ethereum = getBundledAbi(1, METAROUTER);
  assert.equal(ethereum?.chainId, 1);
  assert.deepEqual(ethereum?.abi, base.abi);
  assert.equal(getBundledAbi(1, POSITION_MANAGER)?.chainId, 1);
  assert.equal(getBundledAbi(1, "0x9e148c5716b5aadcfd3b71ceae9ee7a9e22c29e2")?.chainId, 1);
  // Arc's "Aero Lite" position manager too.
  assert.equal(getBundledAbi(5042, "0xc84bb45d43cd25d02b83b4c085eaa4e08da8f473")?.chainId, 5042);
  assert.ok(withBundledAbis(1, new Map()).has(METAROUTER as never));
});

test("an unsupported chain gets no bundled ABI", () => {
  assert.equal(getBundledAbi(999_999, METAROUTER), null);
  assert.equal(withBundledAbis(999_999, new Map()).size, 0);
});
