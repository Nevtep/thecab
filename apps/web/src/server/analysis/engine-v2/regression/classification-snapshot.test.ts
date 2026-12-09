import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import test, { mock } from "node:test";

import { getTableName, type Table } from "drizzle-orm";

import {
  describeDifferences,
  diffSnapshots,
  loadSnapshotAbiRegistry,
  loadSnapshotTransactions,
  normalizeSnapshotValue,
  readSnapshot,
  SNAPSHOT_PATH,
  SNAPSHOT_WALLET_ADDRESS,
  writeSnapshot,
  type SnapshotRecord,
} from "./classification-snapshot";

type Row = Record<string, unknown>;

/** In-memory stand-in for the database: records what the classification task writes. */
const written = new Map<string, Row[]>();
let canonicalRows: Row[] = [];

function fakeDb() {
  return {
    select: () => ({ from: () => ({ where: async () => canonicalRows }) }),
    async transaction(run: (trx: unknown) => Promise<unknown>) {
      return run(this);
    },
    delete: () => ({ where: async () => undefined }),
    insert: (table: Table) => ({
      values: (value: Row | Row[]) => {
        const name = getTableName(table);
        const rows = Array.isArray(value) ? value : [value];
        written.set(name, [...(written.get(name) ?? []), ...rows]);
        const done = Promise.resolve();
        return {
          onConflictDoNothing: () => done,
          onConflictDoUpdate: () => Object.assign(Promise.resolve(), {
            returning: async () => rows.map((row) => ({ id: `${row.txHash}:${row.txEventIndex}` })),
          }),
        };
      },
    }),
  };
}

mock.module("@/server/db/client", { namedExports: { getDb: fakeDb } });

function omit(row: Row, ...keys: string[]) {
  return Object.fromEntries(Object.entries(row).filter(([key]) => !keys.includes(key)));
}

async function buildSnapshot(): Promise<SnapshotRecord[]> {
  const { runEngineV2ClassifyChronological } = await import("@/server/trigger/tasks/engine-v2-classification.task");
  const { engineV2ClassifiedTransactions, engineV2ClassificationTraces, engineV2DomainEventLinks, engineV2DomainEvents } =
    await import("@/server/db/schema");

  const transactions = loadSnapshotTransactions();
  canonicalRows = transactions.map((tx) => ({ id: tx.hash.toLowerCase(), txHash: tx.hash.toLowerCase() }));
  written.clear();
  const info = mock.method(console, "info", () => undefined);
  const log = mock.method(console, "log", () => undefined);
  try {
    await runEngineV2ClassifyChronological({
      chainId: 8453,
      walletAddress: SNAPSHOT_WALLET_ADDRESS,
      collectionRunId: "00000000-0000-4000-8000-000000000000",
    }, {
      loadTransactions: async () => transactions,
      loadRegistry: async () => loadSnapshotAbiRegistry(),
      trigger: async () => undefined,
    });
  } finally {
    info.mock.restore();
    log.mock.restore();
  }

  const rowsOf = (table: Table) => written.get(getTableName(table)) ?? [];
  const groupBy = (rows: Row[], key: string) => Map.groupBy(rows, (row) => String(row[key]));
  const events = groupBy(rowsOf(engineV2DomainEvents), "txHash");
  const traces = groupBy(rowsOf(engineV2ClassificationTraces), "txHash");
  const links = groupBy(rowsOf(engineV2DomainEventLinks), "domainEventId");
  const rowIdentity = ["chainId", "walletAddress", "canonicalTransactionId", "txHash"];

  return rowsOf(engineV2ClassifiedTransactions).map((classified) => {
    const txHash = String(classified.txHash);
    return normalizeSnapshotValue({
      txHash,
      events: (events.get(txHash) ?? []).map((event) => ({
        chainId: event.chainId,
        ...omit(event, ...rowIdentity),
        links: (links.get(`${txHash}:${event.txEventIndex}`) ?? []).map((link) => omit(link, "domainEventId")),
      })),
      classified: omit(classified, ...rowIdentity, "classifierVersion", "updatedAt"),
      matchedRules: (traces.get(txHash) ?? []).map((trace) => trace.matchedRule),
    }) as SnapshotRecord;
  });
}

test("every Aerodrome fixture transaction classifies as recorded in the snapshot", async () => {
  const actual = await buildSnapshot();
  assert.equal(actual.length, 534);
  assert.ok(actual.every((record) => (record.events as unknown[]).length > 0));

  if (process.env.UPDATE_CLASSIFICATION_SNAPSHOT === "1") {
    const previous = existsSync(SNAPSHOT_PATH) ? readSnapshot() : null;
    writeSnapshot(actual);
    process.stdout.write(previous
      ? `${describeDifferences(diffSnapshots(previous, actual))}\nSnapshot rewritten: ${SNAPSHOT_PATH}\n`
      : `Snapshot created: ${SNAPSHOT_PATH}\n`);
    return;
  }

  const expected = readSnapshot();
  const differences = diffSnapshots(expected, actual);
  if (differences.length > 0) assert.fail(describeDifferences(differences));
  assert.deepEqual(actual.map((record) => record.txHash), expected.map((record) => record.txHash));
});
