import assert from "node:assert/strict";
import test from "node:test";

import { createDurableLastGoodStore, PERSIST_INTERVAL_MS } from "./persistedStore";
import type { SnapshotStore } from "./snapshot";

const KEY = "8453:0x00000000000000000000000000000000000000aa";
const empty: SnapshotStore = { get: async () => null, set: async () => {} };

function repository() {
  const rows: Array<{ responseJson: Record<string, unknown> }> = [];
  return {
    rows,
    load: async () =>
      ({
        insertRawProviderRecord: async (input: { responseJson?: Record<string, unknown> }) => {
          rows.push({ responseJson: input.responseJson ?? {} });
        },
        readLatestRawProviderRecord: async () => rows.at(-1) ?? null,
      }) as never,
  };
}

const stored = (storedAt: number) => ({ storedAt, snapshot: { blockNumber: "1" } }) as never;

test("a cold process reads the last persisted snapshot with its original timestamp", async () => {
  const repo = repository();
  await createDurableLastGoodStore(empty, repo.load).set(KEY, stored(1_000));
  const cold = await createDurableLastGoodStore(empty, repo.load).get(KEY);
  assert.equal(cold?.storedAt, 1_000);
});

test("persisted copies are spaced out", async () => {
  const repo = repository();
  const store = createDurableLastGoodStore(empty, repo.load);
  await store.set(KEY, stored(1_000));
  await store.set(KEY, stored(2_000));
  await store.set(KEY, stored(1_000 + PERSIST_INTERVAL_MS));
  assert.equal(repo.rows.length, 2);
});

test("a database failure never fails a read or a write", async () => {
  const store = createDurableLastGoodStore(empty, async () => { throw new Error("db down"); });
  await store.set(KEY, stored(1));
  assert.equal(await store.get(KEY), null);
});
