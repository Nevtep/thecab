import assert from "node:assert/strict";
import test from "node:test";

import {
  listProtocolContracts,
  lookupProtocolContract,
  PROTOCOL_CONTRACT_REGISTRY,
  resolveProtocolVersion,
  resolveTransactionProtocolVersions,
  resolveVotingEscrowAddress,
} from "@/server/protocols/registry";

test("lookup is case-insensitive and chain-scoped", () => {
  const mixed = lookupProtocolContract(8453, "0x4857DB576eE0e45F10525eC59527BfD10beeC60b");
  assert.equal(mixed?.role, "position_manager");
  assert.equal(mixed?.protocolVersion, "aero");
  assert.equal(lookupProtocolContract(999_999, "0x4857DB576eE0e45F10525eC59527BfD10beeC60b"), null);
  assert.equal(lookupProtocolContract(1, "0x4857DB576eE0e45F10525eC59527BfD10beeC60b")?.chainId, 1);
});

test("legacy and new contracts resolve to their own protocol version", () => {
  assert.equal(resolveProtocolVersion(8453, "0x827922686190790b37229fd06084350e74485b72"), "aerodrome");
  assert.equal(resolveProtocolVersion(8453, "0xBF7977E1521e9a3032bf7243Ee4712f311f13915"), "aero");
  assert.equal(resolveProtocolVersion(8453, "0x16613524e02ad97edfef371bc883f2f5d6c480a5"), "aerodrome");
});

test("unknown or malformed addresses are never guessed", () => {
  // Seen only as an unidentified caller target, so its role is not proven.
  assert.equal(lookupProtocolContract(8453, "0x00000000000000000000000000000000000000aa"), null);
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
  assert.equal(listProtocolContracts({ chainId: 999_999 }).length, 0);
});

test("Aero emission contracts carry their evidence and verification state", () => {
  const token = listProtocolContracts({ chainId: 8453, role: "aero_token", protocolVersion: "aero" })[0];
  assert.equal(token.firstObservedBlock, 52949817);
  assert.equal(
    lookupProtocolContract(8453, "0x6cdda0e730744dc6ff67654b35350adad05ecee7")?.role,
    "emissions_receipt_token",
  );
});

test("no Aero pool, gauge or pool factory is listed by hand: the registry contract is the only anchor", () => {
  for (const role of ["gauge", "basic_pool"] as const) {
    assert.deepEqual(listProtocolContracts({ chainId: 8453, role }), []);
  }
  assert.deepEqual(
    listProtocolContracts({ chainId: 8453, role: "factory_registry" }).map((item) => [item.address, item.firstObservedBlock]),
    [["0x7b2a2c12dc5ea2a31455952a05031c3e4bb28f3e", 52688310]],
  );
});

const LEGACY_ESCROW = "0xebf418fe2512e7e6bd9b87a8f0f294acdc67e6b4";
const SAERO = "0xbf7977e1521e9a3032bf7243ee4712f311f13915";
const LEGACY_VOTER = "0x16613524e02ad97edfef371bc883f2f5d6c480a5";
const AERO_ROOT_VOTER = "0x49d7d4f17ec56ef8fa04e464af5d1a4942cc31e6";
const UNKNOWN = "0x00000000000000000000000000000000000000aa";

test("transaction versions come from the call target and the log emitters only", () => {
  const versions = (to: string | null, logs: string[] = []) => resolveTransactionProtocolVersions(8453, {
    to_address: to,
    logs: logs.map((address) => ({ address })),
  });
  assert.deepEqual(versions(LEGACY_VOTER), ["aerodrome"]);
  assert.deepEqual(versions(UNKNOWN, [SAERO.toUpperCase().replace("0X", "0x")]), ["aero"]);
  assert.deepEqual(versions(UNKNOWN, [UNKNOWN]), []);
  assert.deepEqual(versions(null), []);
  assert.deepEqual(versions(SAERO, [LEGACY_ESCROW, LEGACY_ESCROW]), ["aero", "aerodrome"]);
});

test("the voting escrow is resolved by address, never by registry order", () => {
  const escrow = (targetAddress: string, logAddresses: string[] = [], chainId = 8453) =>
    resolveVotingEscrowAddress({ chainId, targetAddress, logAddresses });
  assert.equal(escrow(LEGACY_ESCROW), LEGACY_ESCROW);
  assert.equal(escrow(SAERO, [LEGACY_ESCROW]), SAERO);
  assert.equal(escrow(LEGACY_VOTER), LEGACY_ESCROW);
  assert.equal(escrow(AERO_ROOT_VOTER), SAERO);
  assert.equal(escrow(UNKNOWN, [SAERO]), SAERO);
  assert.equal(escrow(UNKNOWN), null);
  assert.equal(escrow(UNKNOWN, [SAERO, LEGACY_ESCROW]), null);
  assert.equal(escrow(LEGACY_VOTER, [SAERO]), null);
  assert.equal(escrow(LEGACY_VOTER, [], 1), null);
});

test("leaf chains list their Aero contracts from the chain configuration", () => {
  const ethereum = listProtocolContracts({ chainId: 1 });
  const byRole = (role: string) => ethereum.filter((item) => item.role === role).map((item) => item.address);
  assert.deepEqual(byRole("leaf_voter"), ["0x382409fad8503fbcdbb27a4211551fa03e884078"]);
  assert.deepEqual(byRole("position_manager"), ["0x4857db576ee0e45f10525ec59527bfd10beec60b"]);
  assert.deepEqual(byRole("metarouter"), ["0x0fef9e88a7b76bcdbf451780c6774fe32965ee98"]);
  assert.deepEqual(byRole("emissions_receipt_token"), ["0x9e148c5716b5aadcfd3b71ceae9ee7a9e22c29e2"]);
  const [registry] = listProtocolContracts({ chainId: 1, role: "factory_registry" });
  assert.equal(registry?.address, "0xdd1705e23762f4d6e44d8c31bd8ea80c54612239");
  assert.equal(registry?.firstObservedBlock, 26206275);
  // Locks live only on the root chain.
  assert.equal(byRole("voting_escrow").length, 0);
  assert.equal(byRole("aero_token").length, 0);
  // Arc keeps its "Aero Lite" position manager besides the full one.
  assert.equal(listProtocolContracts({ chainId: 5042, role: "position_manager" }).length, 2);
});

test("Base keeps one entry per contract: leaf entries are generated only for leaf chains", () => {
  const keys = PROTOCOL_CONTRACT_REGISTRY.map((item) => `${item.chainId}:${item.address}:${item.role}`);
  assert.equal(new Set(keys).size, keys.length);
  assert.equal(listProtocolContracts({ chainId: 8453, role: "leaf_voter" }).length, 1);
});
