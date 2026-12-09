import assert from "node:assert/strict";
import test, { mock } from "node:test";

import type { SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";

type Write = { set: Record<string, unknown>; where: SQL };

const writes: Write[] = [];
let storedRun: Record<string, unknown> = {};

function createFakeDb() {
  const update = () => ({
    set: (set: Record<string, unknown>) => ({
      where: (where: SQL) => {
        writes.push({ set, where });
        const result = Promise.resolve([]);
        return Object.assign(result, { returning: async () => [] });
      },
    }),
  });
  const select = () => ({
    from: () => ({
      where: () => ({
        orderBy: () => ({ limit: async () => [storedRun] }),
        limit: () => Object.assign(Promise.resolve([storedRun]), { for: async () => [storedRun] }),
      }),
    }),
  });
  const db = {
    update,
    select,
    transaction: async <T>(run: (tx: unknown) => Promise<T>) => run(db),
  };

  return db;
}

mock.module("@/server/db/client", { namedExports: { getDb: createFakeDb } });

const toQuery = (where: SQL) => new PgDialect().sqlToQuery(where);
const NOW = new Date("2026-06-01T12:00:00.000Z");
const hoursBefore = (hours: number) => new Date(NOW.getTime() - hours * 60 * 60 * 1000);

test("a queued or running run is abandoned only after 2 hours without updates", async () => {
  const { isAbandonedAnalysisRun } = await import("@/server/analysis/start-policy");

  for (const status of ["queued", "running"]) {
    assert.equal(isAbandonedAnalysisRun({ status, updatedAt: hoursBefore(2.01) }, NOW), true);
    assert.equal(isAbandonedAnalysisRun({ status, updatedAt: hoursBefore(2) }, NOW), false);
  }
  for (const status of ["complete", "failed", "cancelled"]) {
    assert.equal(isAbandonedAnalysisRun({ status, updatedAt: hoursBefore(48) }, NOW), false);
  }
});

test("cancelAbandonedAnalysisRuns cancels only idle queued or running runs of the wallet", async () => {
  const { cancelAbandonedAnalysisRuns } = await import("@/server/analysis/analysis-run.repository");
  writes.length = 0;

  await cancelAbandonedAnalysisRuns({ walletAddress: "0xABC", chainId: 8453, now: NOW });

  assert.equal(writes.length, 1);
  assert.equal(writes[0]?.set.status, "cancelled");
  assert.equal(writes[0]?.set.cancelledReason, "abandoned");
  const query = toQuery(writes[0]!.where);
  assert.match(query.sql, /"updated_at" < /);
  assert.deepEqual(query.params, ["0xabc", 8453, "queued", "running", hoursBefore(2).toISOString()]);
});

test("progress updates never reopen a cancelled run", async () => {
  const { updateAnalysisRunProgress } = await import("@/server/analysis/analysis-run.repository");
  writes.length = 0;

  await updateAnalysisRunProgress("run-1", { status: "running", stage: "engine_v2_collection", progressPct: 5 });

  const query = toQuery(writes[0]!.where);
  assert.match(query.sql, /"status" <> /);
  // The same statement refuses an idle queued or running run, so a late worker cannot revive it.
  assert.match(query.sql, /not \(.*"status" in .*"updated_at" < /);
  assert.deepEqual(query.params.slice(0, 4), ["run-1", "cancelled", "queued", "running"]);
});

test("admitting a stage cancels an abandoned run in a single conditional write", async () => {
  const { admitAnalysisRun } = await import("@/server/analysis/analysis-run.repository");
  writes.length = 0;
  storedRun = { id: "run-1", status: "cancelled" };

  const run = await admitAnalysisRun("run-1", NOW);

  assert.equal(writes.length, 1);
  assert.equal(writes[0]?.set.cancelledReason, "abandoned");
  assert.match(toQuery(writes[0]!.where).sql, /"updated_at" < /);
  assert.deepEqual(toQuery(writes[0]!.where).params, ["run-1", "queued", "running", hoursBefore(2).toISOString()]);
  assert.equal(run?.status, "cancelled");
});

test("finalizing an abandoned run cancels it instead of completing it", async () => {
  const { finalizeAnalysisRun } = await import("@/server/analysis/analysis-run.repository");
  writes.length = 0;
  storedRun = {
    id: "run-1",
    status: "running",
    updatedAt: new Date(Date.now() - 3 * 60 * 60 * 1000),
    walletAddress: "0xabc",
    chainId: 8453,
    utcDayBucket: "2026-06-01",
  };

  await finalizeAnalysisRun({ runId: "run-1", coverage: "full", coverageReasonsJson: [] });

  assert.deepEqual(writes.map((write) => write.set.status), ["cancelled"]);
  assert.equal(writes[0]?.set.cancelledReason, "abandoned");
});

test("finalizing a cancelled run writes nothing", async () => {
  const { finalizeAnalysisRun } = await import("@/server/analysis/analysis-run.repository");
  writes.length = 0;
  storedRun = { id: "run-1", status: "cancelled", walletAddress: "0xabc", chainId: 8453, utcDayBucket: "2026-06-01" };

  const row = await finalizeAnalysisRun({ runId: "run-1", coverage: "full", coverageReasonsJson: [] });

  assert.equal(writes.length, 0);
  assert.equal(row?.status, "cancelled");
});

test("reading the latest run reports an abandoned run as cancelled without writing", async () => {
  const { getLatestAnalysisRun } = await import("@/server/analysis/analysis-run.repository");
  writes.length = 0;
  storedRun = { id: "run-1", status: "queued", stage: "queued", updatedAt: new Date(Date.now() - 3 * 60 * 60 * 1000) };

  const run = await getLatestAnalysisRun("0xabc", 8453);

  assert.equal(run?.status, "cancelled");
  assert.equal(writes.length, 0);
});

test("finalizing a live run still supersedes same-day complete runs", async () => {
  const { finalizeAnalysisRun } = await import("@/server/analysis/analysis-run.repository");
  writes.length = 0;
  storedRun = { id: "run-2", status: "running", updatedAt: new Date(), walletAddress: "0xabc", chainId: 8453, utcDayBucket: "2026-06-01" };

  await finalizeAnalysisRun({ runId: "run-2", coverage: "full", coverageReasonsJson: [] });

  assert.deepEqual(writes.map((write) => write.set.status), ["cancelled", "complete"]);
  assert.equal(writes[0]?.set.cancelledReason, "superseded_by_newer_complete_run");
  assert.deepEqual(toQuery(writes[0]!.where).params, ["0xabc", 8453, "2026-06-01", "complete", "run-2"]);
});

test("writing metadata does not restart the abandonment clock", async () => {
  const { mergeAnalysisRunMetadata } = await import("@/server/analysis/analysis-run.repository");
  writes.length = 0;
  storedRun = { id: "run-1", status: "running", metadataJson: {} };

  await mergeAnalysisRunMetadata("run-1", { plannedSliceCount: 1 });

  assert.equal(writes.length, 1);
  assert.equal("updatedAt" in writes[0]!.set, false);
});
