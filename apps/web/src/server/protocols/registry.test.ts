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
  // Only setApprovalForAll was observed on this one, so its role is not proven.
  assert.equal(lookupProtocolContract(8453, "0x46a9dCa72D78366571bE583aa69C1DC16E6889fB"), null);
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

test("Aero emission contracts carry their evidence and verification state", () => {
  const token = listProtocolContracts({ chainId: 8453, role: "aero_token", protocolVersion: "aero" })[0];
  assert.equal(token.firstObservedBlock, 52949817);
  assert.equal(
    lookupProtocolContract(8453, "0x6cdda0e730744dc6ff67654b35350adad05ecee7")?.role,
    "emissions_receipt_token",
  );
  const gauges = listProtocolContracts({ chainId: 8453, role: "gauge" });
  assert.deepEqual(gauges.map((item) => item.address.slice(0, 10)).sort(), ["0x14018f5a", "0x4262b2d1", "0xd424ba8c"]);
  assert.ok(gauges.every((item) => !item.sourceVerified && item.protocolVersion === "aero"));
});
