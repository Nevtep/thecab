import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import test, { mock } from "node:test";

import { getTableName, type Table } from "drizzle-orm";

import type { AbiRegistryEntry, Address, MoralisDecodedTransaction } from "@/server/analysis/decoded-history";
import { loadSnapshotAbiRegistry, loadSnapshotTransactions, SNAPSHOT_WALLET_ADDRESS } from "@/server/analysis/engine-v2/regression/classification-snapshot";

/** Rows the fake `contract_abis` table returns. */
let abiRows: Array<Record<string, unknown>> = [];
mock.module("@/server/db/client", {
  namedExports: {
    getDb: () => ({
      select: () => ({
        from: (table: Table) => ({
          where: async () => (getTableName(table) === "contract_abis" ? abiRows : []),
        }),
      }),
    }),
  },
});

const WALLET = "0xb4cdced602d0cf229996dd2055147e145e0f7a10";
const SAERO = "0xbf7977e1521e9a3032bf7243ee4712f311f13915";
const LEGACY_ESCROW = "0xebf418fe2512e7e6bd9b87a8f0f294acdc67e6b4";
const MIGRATION = "0x22a2f7340a3fb4c7c389d91ee954766b12476721";

type ManifestEntry = { address: string; artifact: string; firstObservedBlock: number | null; evidence: string };

const readRepoJson = <T>(path: string) => JSON.parse(readFileSync(resolve(process.cwd(), "../..", path), "utf8")) as T;
const manifestEntries = () =>
  readRepoJson<{ entries: ManifestEntry[] }>("docs/api-research/abis/aero-abi-registry.json").entries;

function fixtureTransaction(name: string): MoralisDecodedTransaction {
  const raw = JSON.parse(readFileSync(
    resolve(process.cwd(), "src/server/protocols/aero/__fixtures__", `${name}.json`),
    "utf8",
  )) as { hash: string; from: string; to: string; input: string; logs: Array<{ logIndex: number; address: string; topics: string[]; data: string }> };
  return {
    hash: raw.hash,
    from_address: raw.from,
    to_address: raw.to,
    receipt_status: "1",
    input: raw.input,
    logs: raw.logs.map((log) => ({
      log_index: log.logIndex,
      address: log.address,
      topic0: log.topics[0],
      topic1: log.topics[1] ?? null,
      topic2: log.topics[2] ?? null,
      topic3: log.topics[3] ?? null,
      data: log.data,
    })),
  } as MoralisDecodedTransaction;
}

function storedRow(address: string, abiJson: unknown[], overrides: Record<string, unknown> = {}) {
  return {
    chainId: 8453,
    address,
    contractName: null,
    protocol: "observed",
    contractKind: "observed-contract",
    abiJson,
    sourceUrl: null,
    sourceReference: null,
    fetchedAt: new Date(0),
    isProxy: false,
    implementationAddress: null,
    ...overrides,
  };
}

function quiet() {
  const spies = (["info", "log", "warn"] as const).map((name) => mock.method(console, name, () => undefined));
  return () => spies.forEach((spy) => spy.mock.restore());
}

test("bundled Aero ABIs are the verified artifacts with version and block evidence", async () => {
  const { getBundledAbi } = await import("@/server/protocols/aero/bundledAbis");
  for (const item of manifestEntries()) {
    const entry = getBundledAbi(8453, item.address);
    assert.ok(entry, item.address);
    assert.deepEqual(entry.abi, readRepoJson<{ abi: unknown[] }>(item.artifact).abi);
    assert.equal(entry.protocolVersion, "aero");
    assert.equal(entry.validFromBlock, null);
    assert.equal(entry.validToBlock, null);
    assert.equal(entry.firstObservedBlock, item.firstObservedBlock);
    assert.equal(entry.evidence, item.evidence);
    assert.equal(getBundledAbi(999_999, item.address), null);
  }
  assert.equal(getBundledAbi(8453, SAERO)?.expectedKind, "governance-lock");
  assert.equal(getBundledAbi(8453, "0x14018f5afaeca44bb49d5036267d836723b57c91"), null);
});

test("a registry address never triggers an explorer fetch, even with an empty stored row", async () => {
  const { ensureAbiForSeed } = await import("@/server/analysis/engine-v2/abi-registry");
  for (const item of manifestEntries()) {
    for (const stored of [null, { abi: [] } as unknown as AbiRegistryEntry]) {
      const result = await ensureAbiForSeed({
        chainId: 8453,
        apiKey: "test-api-key",
        seed: { protocol: "observed", label: "x", address: item.address, expectedKind: "observed-contract" },
        repository: { getContractAbi: async () => stored, putFetchedAbi: async () => assert.fail("must not persist") },
        fetcher: async () => assert.fail(`explorer fetch for ${item.address}`),
      });
      assert.equal(result.status, "hit");
      assert.ok(result.status === "hit" && result.entry.abi.length > 0);
    }
  }
});

test("the ensure step asks the explorer only for contracts outside the bundled registry", async () => {
  const { runEngineV2EnsureAbiRegistry } = await import("./engine-v2-decode.task");
  const requested: string[] = [];
  const fetchMock = mock.method(globalThis, "fetch", async (url: URL) => {
    requested.push(String(url.searchParams.get("address")).toLowerCase());
    return new Response("{}", { status: 500 });
  });
  const restore = quiet();
  abiRows = [];
  try {
    await runEngineV2EnsureAbiRegistry({ chainId: 8453, walletAddress: WALLET }, {
      apiKey: "test-api-key",
      abiRegistryRepository: { getContractAbi: async () => null, putFetchedAbi: async () => null },
      loadTransactions: async () => [
        "migration-deposit-venft",
        "migration-deposit-liquid",
        "migration-slipstream-lp",
        "claim-emissions-cl-gauge",
        "claim-emissions-v2-gauge",
      ].map(fixtureTransaction),
      trigger: async () => undefined,
    });
  } finally {
    restore();
    fetchMock.mock.restore();
  }
  assert.ok(requested.length > 0);
  const bundled = new Set(manifestEntries().map((item) => item.address));
  assert.deepEqual(requested.filter((address) => bundled.has(address)), []);
});

test("the decode loader overlays bundled ABIs over empty rows and keeps DB rows for the rest", async () => {
  const { runEngineV2DecodeCanonicalCalls } = await import("./engine-v2-decode.task");
  const other = "0x00000000000000000000000000000000000000aa";
  abiRows = [
    storedRow(MIGRATION, []),
    storedRow(other, [{ type: "function", name: "ping", inputs: [], outputs: [], stateMutability: "nonpayable" }]),
  ];
  const functions: Array<string | null> = [];
  const events: string[] = [];
  const restore = quiet();
  try {
    await runEngineV2DecodeCanonicalCalls({ chainId: 8453, walletAddress: WALLET }, {
      loadTransactions: async () => [
        fixtureTransaction("migration-deposit-venft"),
        { hash: "0x2", to_address: other, input: "0x5c36b186", logs: [] } as MoralisDecodedTransaction,
      ],
      persistDecodedCalls: async (calls) => { functions.push(calls[0].functionName); },
      persistDecodedLogs: async ({ updates }) => { events.push(...updates.map((update) => update.decodedEventJson.label ?? "")); },
      trigger: async () => undefined,
    });
  } finally {
    restore();
  }
  assert.deepEqual(functions, ["depositVeNFT", "ping"]);
  assert.ok(events.includes("VeNFTMigrated"));
});

test("the classification loader decodes Aero logs without stored ABIs", async () => {
  const { runEngineV2ClassifyChronological } = await import("./engine-v2-classification.task");
  abiRows = [storedRow(MIGRATION, [])];
  let labels: string[] = [];
  const restore = quiet();
  try {
    await runEngineV2ClassifyChronological({ chainId: 8453, walletAddress: WALLET }, {
      loadTransactions: async () => [fixtureTransaction("migration-deposit-venft")],
      persistClassifications: async (items) => {
        labels = items.flatMap((item) => (item.tx.logs ?? []).map((log) => log.decoded_event?.label ?? ""));
      },
      trigger: async () => undefined,
    });
  } finally {
    restore();
  }
  assert.ok(labels.includes("VeNFTMigrated"));
});

test("bundled entries come after stored rows so the legacy VotingEscrow stays the first one", async () => {
  const { withBundledAbis } = await import("@/server/protocols/aero/bundledAbis");
  const stored = new Map<Address, AbiRegistryEntry>([
    [SAERO as Address, { address: SAERO, abi: [] } as unknown as AbiRegistryEntry],
    [LEGACY_ESCROW as Address, { address: LEGACY_ESCROW, abi: [] } as unknown as AbiRegistryEntry],
  ]);
  const keys = [...withBundledAbis(8453, stored).keys()];
  assert.ok(keys.indexOf(LEGACY_ESCROW as Address) < keys.indexOf(SAERO as Address));
  assert.equal(withBundledAbis(8453, stored).get(SAERO as Address)?.abi.length, 137);
  assert.deepEqual([...withBundledAbis(999_999, stored).keys()], [...stored.keys()]);
});

test("adding the bundled Aero ABIs does not change Aerodrome classification", async () => {
  const { classifyTransactionsChronologically } = await import("@/server/analysis/engine-v2/classification");
  const { withBundledAbis } = await import("@/server/protocols/aero/bundledAbis");
  const classify = (registry: Map<Address, AbiRegistryEntry>) => classifyTransactionsChronologically({
    transactions: loadSnapshotTransactions(),
    walletAddress: SNAPSHOT_WALLET_ADDRESS as Address,
    chainId: 8453,
    registry,
  }).map((item) => ({ hash: item.tx.hash, classification: item.classification }));
  assert.deepEqual(classify(withBundledAbis(8453, loadSnapshotAbiRegistry())), classify(loadSnapshotAbiRegistry()));
});
