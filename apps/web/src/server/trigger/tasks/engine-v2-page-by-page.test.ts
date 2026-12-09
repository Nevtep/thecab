import assert from "node:assert/strict";
import test from "node:test";

import { runEngineV2CanonicalizeHistory } from "@/server/trigger/tasks/engine-v2-canonicalize.task";
import { runEngineV2FinalizeCollection } from "@/server/trigger/tasks/engine-v2-collection.task";
import { runEngineV2DecodeCanonicalCalls } from "@/server/trigger/tasks/engine-v2-decode.task";

const payload = {
  chainId: 8453,
  walletAddress: "0x0000000000000000000000000000000000000001",
  collectionRunId: "00000000-0000-4000-8000-000000000001",
};
const transaction = (hash: string) => ({ hash, block_timestamp: "2026-05-28T00:00:00.000Z", transaction_index: 0 });

/** The stored pages of a run, one per call. */
const pageAt = (...hashes: string[][]) => async ({ position }: { position: number }) => ({
  page: hashes[position] ? { rawJson: { result: hashes[position].map(transaction) } } : null,
  hasNext: position + 1 < hashes.length,
});

type Queued = { taskId: string; stagePage: unknown; key: string };

const record = (queued: Queued[]) => async (taskId: string, next: Record<string, unknown>, options: { idempotencyKey: string }) =>
  void queued.push({ taskId, stagePage: next.stagePage, key: options.idempotencyKey });

test("canonicalization stores one history page per run and queues the next", async () => {
  const stored: string[] = [];
  const queued: Queued[] = [];
  const run = (stagePage?: number) => runEngineV2CanonicalizeHistory({ ...payload, stagePage }, {
    db: {} as never,
    loadProviderPage: pageAt(["0xa"], ["0xb"]),
    upsertCanonicalTransaction: async ({ transaction: tx }) => {
      stored.push(tx.hash);
      return { id: tx.hash } as never;
    },
    persistCanonicalEvidence: async () => ({ logCount: 0, internalTransactionCount: 0 }),
    persistCanonicalMovements: async () => ({ movementCount: 0 }),
    persistRootCanonicalCall: async () => ({}) as never,
    trigger: record(queued),
  });

  await run();
  assert.deepEqual(stored, ["0xa"]);
  await run(1);
  assert.deepEqual(stored, ["0xa", "0xb"]);
  assert.deepEqual(queued.map((item) => [item.taskId, item.stagePage]), [
    ["engine-v2-canonicalize-history", 1],
    ["engine-v2-protocol-bootstrap", undefined],
  ]);
  assert.match(queued[0]!.key, /:1$/);
});

test("decoding handles one history page per run and queues the next", async () => {
  const queued: Queued[] = [];
  const run = (stagePage?: number) => runEngineV2DecodeCanonicalCalls({ ...payload, stagePage }, {
    loadTransactionPage: async ({ position }) => ({ transactions: [transaction(`0x${position}`) as never], hasNext: position === 0 }),
    loadRegistry: async () => new Map(),
    persistDecodedCalls: async () => undefined,
    persistDecodedLogs: async () => undefined,
    trigger: record(queued),
  });

  assert.equal((await run()).transactionCount, 1);
  await run(1);
  assert.deepEqual(queued.map((item) => [item.taskId, item.stagePage]), [
    ["engine-v2-decode-canonical-calls", 1],
    ["engine-v2-classify-chronological", undefined],
  ]);
});

test("finalizing the collection counts transactions one page at a time", async () => {
  const completed: Array<Record<string, unknown>> = [];
  async function* pages() {
    yield { rawJson: { result: [transaction("0xa")] }, cursorOut: "cursor 0" };
    yield { rawJson: { result: ["0xa", "0xb"].map(transaction) }, cursorOut: "cursor 1" };
  }
  const summary = await runEngineV2FinalizeCollection(payload, {
    db: {} as never,
    loadProviderPages: pages,
    markCollectionRunComplete: async (input) => completed.push(input),
    trigger: async () => undefined,
  });

  assert.deepEqual(summary, { providerRowCount: 3, distinctTxCount: 2, duplicateTxCount: 1 });
  assert.equal(completed[0]?.lastCursor, "cursor 1");
});
