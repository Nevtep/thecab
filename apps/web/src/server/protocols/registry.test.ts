import assert from "node:assert/strict";
import test from "node:test";

import {
  listProtocolContracts,
  lookupProtocolContract,
  PROTOCOL_CONTRACT_REGISTRY,
  resolveProtocolVersion,
} from "@/server/protocols/registry";

test("lookup is case-insensitive and chain-scoped", () => {
  const mixed = lookupProtocolContract(8453, "0x4857DB576eE0e45F10525eC59527BfD10beeC60b");
  assert.equal(mixed?.role, "position_manager");
  assert.equal(mixed?.protocolVersion, "aero");
  assert.equal(lookupProtocolContract(1, "0x4857DB576eE0e45F10525eC59527BfD10beeC60b"), null);
});

test("legacy and new contracts resolve to their own protocol version", () => {
  assert.equal(resolveProtocolVersion(8453, "0x827922686190790b37229fd06084350e74485b72"), "aerodrome");
  assert.equal(resolveProtocolVersion(8453, "0xBF7977E1521e9a3032bf7243Ee4712f311f13915"), "aero");
  assert.equal(resolveProtocolVersion(8453, "0x16613524e02ad97edfef371bc883f2f5d6c480a5"), "aerodrome");
});

test("unknown or malformed addresses are never guessed", () => {
  assert.equal(lookupProtocolContract(8453, "0x14018f5AFaeCA44BB49d5036267d836723B57c91"), null);
  assert.equal(lookupProtocolContract(8453, "not-an-address"), null);
  assert.equal(lookupProtocolContract(8453, null), null);
  assert.equal(resolveProtocolVersion(8453, undefined), null);
});

test("registry has unique chain-scoped addresses stored in lowercase", () => {
  const keys = PROTOCOL_CONTRACT_REGISTRY.map((item) => `${item.chainId}:${item.address}`);
  assert.equal(new Set(keys).size, keys.length);
  for (const item of PROTOCOL_CONTRACT_REGISTRY) {
    assert.equal(item.address, item.address.toLowerCase());
    assert.match(item.address, /^0x[0-9a-f]{40}$/);
    assert.ok(item.evidence.length > 0);
  }
});

test("listProtocolContracts filters by role and version", () => {
  const tokens = listProtocolContracts({ chainId: 8453, role: "aero_token" });
  assert.deepEqual(tokens.map((item) => item.protocolVersion).sort(), ["aero", "aerodrome"]);
  assert.equal(listProtocolContracts({ chainId: 1 }).length, 0);
});
