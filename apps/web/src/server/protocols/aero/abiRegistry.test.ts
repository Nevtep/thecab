import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";

import { type Abi, type Hex, decodeEventLog, decodeFunctionData, toFunctionSelector } from "viem";

import { lookupProtocolContract } from "@/server/protocols/registry";

type ManifestEntry = {
  chainId: number;
  address: string;
  label: string;
  protocolVersion: string;
  role: string;
  source: string;
  validFromBlock: number | null;
  validToBlock: number | null;
  firstObservedBlock: number | null;
  artifact: string;
  abiEntryCount: number;
};

type Manifest = {
  chainId: number;
  entries: ManifestEntry[];
  unverifiedContracts: Array<{
    address: string;
    verified: false;
    observedSelectors: string[];
    observedEventTopics: string[];
  }>;
};

type Fixture = {
  chainId: number;
  hash: string;
  blockNumber: number;
  status: string;
  from: string;
  to: string;
  value: string;
  input: Hex;
  logs: Array<{ logIndex: number; address: string; topics: [Hex, ...Hex[]]; data: Hex }>;
};

const FIXTURE_NAMES = [
  "migration-deposit-venft",
  "migration-deposit-liquid",
  "migration-slipstream-lp",
  "claim-emissions-cl-gauge",
  "claim-emissions-v2-gauge",
] as const;

const WALLET = "0xb4cdced602d0cf229996dd2055147e145e0f7a10";
const AERO_NEW = "0x3f5bf3edac59d650d8fdf9657a71f2f904a3a4ee";
const AERO_LEGACY = "0x940181a94a35a4569e4529a3cdfb74e38fd98631";

const repoRoot = () => resolve(process.cwd(), "../..");
const readJson = <T>(path: string) => JSON.parse(readFileSync(path, "utf8")) as T;
const manifest = (name: string) => readJson<Manifest>(resolve(repoRoot(), "docs/api-research/abis", name));
const fixture = (name: string) =>
  readJson<Fixture>(resolve(process.cwd(), "src/server/protocols/aero/__fixtures__", `${name}.json`));

/** ABIs available offline: the Aero manifest plus the existing legacy manifest. */
function repoAbis() {
  const abis = new Map<string, Abi>();
  for (const name of ["protocol-abi-registry.json", "aero-abi-registry.json"]) {
    for (const entry of manifest(name).entries) {
      abis.set(entry.address.toLowerCase(), readJson<{ abi: Abi }>(resolve(repoRoot(), entry.artifact)).abi);
    }
  }
  return abis;
}

function decodeLogs(tx: Fixture) {
  const abis = repoAbis();
  const decoded: Array<{ address: string; eventName: string; args: Record<string, unknown> }> = [];
  const withoutAbi = new Set<string>();
  for (const log of tx.logs) {
    const address = log.address.toLowerCase();
    const abi = abis.get(address);
    if (!abi) {
      withoutAbi.add(address);
      continue;
    }
    const event = decodeEventLog({ abi, topics: log.topics, data: log.data, strict: true });
    decoded.push({
      address,
      eventName: String(event.eventName),
      args: (event.args ?? {}) as unknown as Record<string, unknown>,
    });
  }
  return { decoded, withoutAbi: [...withoutAbi].sort() };
}

const find = (tx: Fixture, address: string, eventName: string) =>
  decodeLogs(tx).decoded.filter((event) => event.address === address && event.eventName === eventName);

test("the Aero manifest points to artifacts that match its entries", () => {
  const aero = manifest("aero-abi-registry.json");
  assert.equal(aero.entries.length, 10);
  for (const entry of aero.entries) {
    assert.equal(entry.chainId, 8453);
    assert.equal(entry.address, entry.address.toLowerCase());
    assert.equal(entry.protocolVersion, "aero");
    assert.equal(entry.source, "sourcify");
    assert.equal(entry.validFromBlock, null);
    assert.equal(entry.validToBlock, null);
    assert.equal(entry.artifact, `docs/api-research/abis/base-8453/${entry.address}.json`);
    assert.ok(existsSync(resolve(repoRoot(), entry.artifact)));
    const artifact = readJson<{ address: string; chainId: number; abi: Abi }>(resolve(repoRoot(), entry.artifact));
    assert.equal(artifact.address, entry.address);
    assert.equal(artifact.chainId, entry.chainId);
    assert.equal(artifact.abi.length, entry.abiEntryCount);
    assert.ok(!JSON.stringify(artifact).includes("pragma solidity"));
  }
});

test("manifest roles agree with the versioned contract registry", () => {
  for (const entry of manifest("aero-abi-registry.json").entries) {
    assert.equal(lookupProtocolContract(entry.chainId, entry.address)?.role, entry.role, entry.label);
  }
});

test("the legacy ABI manifest is not extended with Aero contracts", () => {
  const legacy = new Set(manifest("protocol-abi-registry.json").entries.map((entry) => entry.address.toLowerCase()));
  for (const entry of manifest("aero-abi-registry.json").entries) {
    assert.ok(!legacy.has(entry.address));
  }
});

test("every fixture is a successful Base transaction of the wallet", () => {
  for (const name of FIXTURE_NAMES) {
    const tx = fixture(name);
    assert.equal(tx.chainId, 8453);
    assert.equal(tx.status, "success");
    assert.equal(tx.from, WALLET);
  }
});

test("migration inputs decode with the repo ABIs", () => {
  const abis = repoAbis();
  const expected = {
    "migration-deposit-venft": "depositVeNFT",
    "migration-deposit-liquid": "depositLiquid",
    "migration-slipstream-lp": "migrateSlipstreamToSlipstream",
  };
  for (const [name, functionName] of Object.entries(expected)) {
    const tx = fixture(name);
    const abi = abis.get(tx.to);
    assert.ok(abi, name);
    assert.equal(decodeFunctionData({ abi, data: tx.input }).functionName, functionName);
  }
});

test("every log of a contract with a repo ABI decodes; the rest are exactly the known unverified emitters", () => {
  const expected: Record<(typeof FIXTURE_NAMES)[number], string[]> = {
    "migration-deposit-venft": ["0x49d7d4f17ec56ef8fa04e464af5d1a4942cc31e6"],
    "migration-deposit-liquid": [],
    "migration-slipstream-lp": [
      "0x2a430bebd2082d8e05d56d64dede8944279bbc24",
      "0x4200000000000000000000000000000000000006",
      "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
      "0xb2cc224c1c9fee385f8ad6a55b4d94e92359dc59",
    ],
    "claim-emissions-cl-gauge": [
      "0x14018f5afaeca44bb49d5036267d836723b57c91",
      "0x382409fad8503fbcdbb27a4211551fa03e884078",
      "0x49d7d4f17ec56ef8fa04e464af5d1a4942cc31e6",
      "0x4f347fec2aeb8fdb569045af4d0806ee7f7f6194",
      "0x59268a34ba897e82368fee39839ffc661d4f9c97",
      "0x7ea1079604af6da2282b80f4cdc6cea7b07914fe",
    ],
    "claim-emissions-v2-gauge": [
      "0x382409fad8503fbcdbb27a4211551fa03e884078",
      "0x49d7d4f17ec56ef8fa04e464af5d1a4942cc31e6",
      "0x4f347fec2aeb8fdb569045af4d0806ee7f7f6194",
      "0x59268a34ba897e82368fee39839ffc661d4f9c97",
      "0x7ea1079604af6da2282b80f4cdc6cea7b07914fe",
      "0xd424ba8ca9d4e278753de76651a0095451e65cd1",
    ],
  };
  for (const name of FIXTURE_NAMES) {
    const { decoded, withoutAbi } = decodeLogs(fixture(name));
    assert.deepEqual(withoutAbi, expected[name], name);
    assert.ok(decoded.length > 0, name);
  }
});

test("the lock migration links the old and new token ids in one transaction", () => {
  const tx = fixture("migration-deposit-venft");
  const migration = "0x22a2f7340a3fb4c7c389d91ee954766b12476721";
  const escrow = "0xbf7977e1521e9a3032bf7243ee4712f311f13915";
  assert.equal(find(tx, migration, "VeNFTMigrated")[0].args._v2TokenId, BigInt(110971));
  assert.equal(find(tx, escrow, "Deposit")[0].args.tokenId, BigInt(10137));
});

test("the liquid migration is one to one between the two AERO tokens", () => {
  const tx = fixture("migration-deposit-liquid");
  const amount = BigInt("41172556742237245929197");
  const [migrated] = find(tx, "0x22a2f7340a3fb4c7c389d91ee954766b12476721", "LiquidMigrated");
  assert.equal(migrated.args._amountIn, amount);
  assert.equal(migrated.args._out, amount);
  assert.ok(find(tx, AERO_LEGACY, "Transfer").some((event) => event.args.value === amount));
  // The new token names the Transfer quantity `amount`, the legacy one `value`.
  assert.ok(find(tx, AERO_NEW, "Transfer").some((event) => event.args.amount === amount));
});

test("the LP migration event carries the explicit token id link and splits principal from fees", () => {
  const tx = fixture("migration-slipstream-lp");
  const [migrated] = find(tx, "0x293ba185d875b5c562b552082cfef630dab57bad", "MigratedSlipstreamToSliptream");
  assert.equal(migrated.args.fromTokenId, BigInt(78321973));
  assert.equal(migrated.args.toTokenId, BigInt(62671));
  const legacyManager = "0x827922686190790b37229fd06084350e74485b72";
  const [decrease] = find(tx, legacyManager, "DecreaseLiquidity");
  const [collect] = find(tx, legacyManager, "Collect");
  assert.ok((collect.args.amount0 as bigint) > (decrease.args.amount0 as bigint));
  const [increase] = find(tx, "0x4857db576ee0e45f10525ec59527bfd10beec60b", "IncreaseLiquidity");
  assert.equal(increase.args.tokenId, BigInt(62671));
});

test("claimEmissions mints xAERO as a passthrough and pays the wallet in new AERO", () => {
  const expected = {
    "claim-emissions-cl-gauge": BigInt("1134393401314898728926"),
    "claim-emissions-v2-gauge": BigInt("74298351849838836662"),
  };
  const xaero = "0x6cdda0e730744dc6ff67654b35350adad05ecee7";
  for (const [name, amount] of Object.entries(expected)) {
    const tx = fixture(name);
    const toWallet = find(tx, AERO_NEW, "Transfer").filter((event) => String(event.args.to).toLowerCase() === WALLET);
    assert.deepEqual(toWallet.map((event) => event.args.amount), [amount], name);
    assert.equal(find(tx, xaero, "Transfer").length, 2);
  }
});

test("unverified gauges have no ABI and record only what was observed", () => {
  const aero = manifest("aero-abi-registry.json");
  const abis = repoAbis();
  assert.equal(aero.unverifiedContracts.length, 5);
  for (const gauge of aero.unverifiedContracts) {
    assert.equal(gauge.verified, false);
    assert.ok(!abis.has(gauge.address));
    assert.ok(!("abi" in gauge));
  }
  for (const name of ["claim-emissions-cl-gauge", "claim-emissions-v2-gauge"] as const) {
    const tx = fixture(name);
    const gauge = aero.unverifiedContracts.find((item) => item.address === tx.to);
    assert.ok(gauge);
    assert.ok(gauge.observedSelectors.includes(tx.input.slice(0, 10)));
    const topics = tx.logs.filter((log) => log.address === tx.to).map((log) => log.topics[0]);
    assert.deepEqual([...gauge.observedEventTopics].sort(), [...new Set(topics)].sort());
  }
  assert.equal(toFunctionSelector("claimEmissions(address,address,uint256[])"), "0x09902477");
  assert.equal(toFunctionSelector("claimEmissions(address,address)"), "0x8ed86282");
});

test("the bundled ABI copies are identical to the repo artifacts", () => {
  const bundled = resolve(process.cwd(), "src/server/protocols/aero/abis");
  const aero = manifest("aero-abi-registry.json");
  assert.deepEqual(readJson(resolve(bundled, "aero-abi-registry.json")), aero);
  for (const entry of aero.entries) {
    assert.equal(
      readFileSync(resolve(bundled, `${entry.address}.json`), "utf8"),
      readFileSync(resolve(repoRoot(), entry.artifact), "utf8"),
      entry.label,
    );
  }
});
