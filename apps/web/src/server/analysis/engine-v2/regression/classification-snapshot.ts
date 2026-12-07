/**
 * Per-transaction classification snapshot of the Aerodrome fixture
 * (spec odd/tasks/aero-fase-2-protocolo-aero.md S6): legacy Aerodrome results
 * must stay as they are while Aero support is added.
 *
 * The test runs the real classification task over the stored fixture pages and
 * captures what it would persist, so no database or network is involved.
 *
 * Regenerate ONLY when a change to legacy results is intended (from apps/web):
 *
 *   UPDATE_CLASSIFICATION_SNAPSHOT=1 node --experimental-test-module-mocks --import tsx \
 *     --test src/server/analysis/engine-v2/regression/classification-snapshot.test.ts
 *
 * Regeneration prints every changed field with its transaction count. Check that
 * list against the intended change before committing the new snapshot.
 */
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

import { buildRegistryMap, type ContractAbiRecord, type MoralisDecodedTransaction } from "@/server/analysis/decoded-history";
import { parseStoredHistoryPage } from "@/server/history-source";

import { loadMoralisDecodedHistoryFixtures } from "./fixtures";

export const SNAPSHOT_WALLET_ADDRESS = "0x0eCD939b7fcA4dC4A0675d8D28BAd12cefaE0954";
export const SNAPSHOT_PATH = "src/server/analysis/engine-v2/regression/fixtures/aerodrome-classification-snapshot.jsonl";

/**
 * ABI registry of the legacy fixture, pinned so that manifest entries added for
 * other contracts cannot change this snapshot. Order matters: some classifiers
 * take the first registry entry that matches a kind.
 */
const SNAPSHOT_ABI_ADDRESSES = [
  "0x940181a94a35a4569e4529a3cdfb74e38fd98631",
  "0xcf77a3ba9a5ca399b7c97c74d54e5b1beb874e43",
  "0x16613524e02ad97edfef371bc883f2f5d6c480a5",
  "0xebf418fe2512e7e6bd9b87a8f0f294acdc67e6b4",
  "0x227f65131a261548b057215bb1d5ab2997964c7d",
  "0x69dd9db6d8f8e7d83887a704f447b1a584b599a1",
  "0x01d40099fcd87c018969b0e8d4ab1633fb34763c",
  "0x6df1c91424f79e40e33b1a48f0687b666be71075",
  "0xcd975e6a5f55137755487f0918b8ca74acce7925",
  "0x55f54b1f63125fce3c90f30856ce9d928ff47c26",
  "0xb9db6804e84d960e139a2bdc33bfc30f8fb689fe",
  "0x0df5f2662e4a8c801c04d83df717476509816250",
  "0x827922686190790b37229fd06084350e74485b72",
  "0xc5b6786d7b64767d775877b0b6a319ad946b11b5",
  "0xcaf22ce31298cf2bf1d152862f80216478ad7c67",
  "0x6399ed6725cc163d019aa64ff55b22149d7179a8",
  "0x41b2126661c673c2bedd208cc72e85dc51a5320a",
  "0xf33a96b5932d9e9b9a0eda447abd8c9d48d2e0c8",
  "0x519bbd1dd8c6a94c46080e24f316c14ee758c025",
  "0xcdac0d6c6c59727a65f871236188350531885c43",
  "0x765cca7f70e6f02619a6b0a339b01845d1a5fd72",
];

/** Bulky raw inputs are stored as digests: a change still fails, without megabytes of fixture. */
const DIGESTED_KEYS = new Set(["decodedArgs", "decodedArgsJson", "movements"]);

export type SnapshotRecord = { txHash: string } & Record<string, unknown>;

export function loadSnapshotTransactions(): MoralisDecodedTransaction[] {
  return loadMoralisDecodedHistoryFixtures("../../docs/api-research/moralis")
    .filter((page) => /^address-transactions-decoded-page\d+-response\.json$/.test(page.fileName))
    .flatMap((page) => parseStoredHistoryPage(page.payload).transactions);
}

export function loadSnapshotAbiRegistry() {
  const root = resolve(process.cwd(), "../..");
  const readJson = (path: string) => JSON.parse(readFileSync(resolve(root, path), "utf8"));
  const manifest = readJson("docs/api-research/abis/protocol-abi-registry.json") as {
    entries: Array<{ address: string; artifact: string }>;
  };
  return buildRegistryMap(SNAPSHOT_ABI_ADDRESSES.map((address) => {
    const entry = manifest.entries.find((item) => item.address.toLowerCase() === address);
    if (!entry) throw new Error(`CLASSIFICATION_SNAPSHOT_ABI_MISSING:${address}`);
    return readJson(entry.artifact) as ContractAbiRecord;
  }));
}

/** JSON form with sorted keys and digested raw inputs, so the output is deterministic. */
export function normalizeSnapshotValue(value: unknown, key = ""): unknown {
  if (DIGESTED_KEYS.has(key) && value !== undefined) {
    const json = JSON.stringify(normalizeSnapshotValue(value));
    return `sha256:${createHash("sha256").update(json).digest("hex").slice(0, 16)}`;
  }
  if (typeof value === "bigint") return value.toString();
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.map((item) => normalizeSnapshotValue(item));
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value)
      .filter(([, item]) => item !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([name, item]) => [name, normalizeSnapshotValue(item, name)]));
  }
  return value;
}

export function readSnapshot(): SnapshotRecord[] {
  return readFileSync(resolve(process.cwd(), SNAPSHOT_PATH), "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as SnapshotRecord);
}

/** One transaction per line, in chronological classification order. */
export function writeSnapshot(records: SnapshotRecord[]) {
  writeFileSync(resolve(process.cwd(), SNAPSHOT_PATH), `${records.map((record) => JSON.stringify(record)).join("\n")}\n`);
}

type FieldDifference = { txHash: string; path: string; expected: string; actual: string };

export function diffSnapshots(expected: SnapshotRecord[], actual: SnapshotRecord[]): FieldDifference[] {
  const differences: FieldDifference[] = [];
  const show = (value: unknown) => (value === undefined ? "(absent)" : JSON.stringify(value));
  const walk = (txHash: string, path: string, left: unknown, right: unknown) => {
    if (left && right && typeof left === "object" && typeof right === "object") {
      for (const key of new Set([...Object.keys(left), ...Object.keys(right)])) {
        walk(
          txHash,
          path ? `${path}.${key}` : key,
          (left as Record<string, unknown>)[key],
          (right as Record<string, unknown>)[key],
        );
      }
      return;
    }
    if (left !== right) differences.push({ txHash, path: path || "(transaction)", expected: show(left), actual: show(right) });
  };

  const actualByHash = new Map(actual.map((record) => [record.txHash, record]));
  const expectedHashes = new Set(expected.map((record) => record.txHash));
  for (const record of expected) walk(record.txHash, "", record, actualByHash.get(record.txHash));
  for (const record of actual) {
    if (!expectedHashes.has(record.txHash)) walk(record.txHash, "", undefined, record);
  }
  return differences;
}

export function describeDifferences(differences: FieldDifference[], limit = 20) {
  const transactionCount = new Set(differences.map((item) => item.txHash)).size;
  const byPath = new Map<string, number>();
  for (const item of differences) byPath.set(item.path, (byPath.get(item.path) ?? 0) + 1);
  return [
    `${transactionCount} transaction(s) differ from the Aerodrome classification snapshot.`,
    "Changed fields (field: transactions):",
    ...[...byPath].map(([path, count]) => `  ${path}: ${count}`),
    `First ${Math.min(limit, differences.length)} of ${differences.length} difference(s):`,
    ...differences.slice(0, limit).map((item) => `  ${item.txHash} ${item.path}: expected ${item.expected}, got ${item.actual}`),
    "If the change is intended, regenerate as documented in regression/classification-snapshot.ts.",
  ].join("\n");
}
