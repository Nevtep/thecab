import assert from "node:assert/strict";
import test from "node:test";

import { getTableName, type Table } from "drizzle-orm";

import { accountGovernance, persistAccountingOutputs, type EngineV2DomainEventLike } from "./index";

const WALLET = "0x0000000000000000000000000000000000000001";
const LEGACY = "0xebf418fe2512e7e6bd9b87a8f0f294acdc67e6b4";
const SAERO = "0xbf7977e1521e9a3032bf7243ee4712f311f13915";
const REASON = "ambiguous_voting_escrow_token_id";

function event(id: string, escrow: string | null, extra: Partial<EngineV2DomainEventLike> = {}): EngineV2DomainEventLike {
  return {
    id,
    chainId: 8453,
    walletAddress: WALLET,
    eventType: "governance_vote",
    eventFamily: "governance",
    occurredAt: new Date("2026-01-01T00:00:00.000Z"),
    txHash: `0x${id}`,
    sequenceIndex: 0,
    coverageStatus: "full",
    confidence: "high",
    reasonCodes: [],
    metadataJson: { lockTokenId: "5", ...(escrow ? { votingEscrowAddress: escrow } : {}) },
    ...extra,
  };
}

test("a legacy lock and a sAERO lock with the same token id stay two locks", () => {
  const result = accountGovernance({ events: [event("a", LEGACY), event("b", SAERO)] });
  assert.deepEqual(result.locks.map((lock) => lock.lockKey), [`8453:${LEGACY}:5`, `8453:${SAERO}:5`]);
});

test("an event without escrow is unresolved with a reason when two escrows could match", () => {
  const result = accountGovernance({ events: [event("a", LEGACY), event("b", SAERO), event("c", null)] });
  const orphan = result.events.find((item) => item.eventId === "c")!;
  assert.equal(orphan.votingEscrowAddress, null);
  assert.equal(orphan.coverageStatus, "unresolved");
  assert.deepEqual(orphan.reasonCodes, [REASON]);
  assert.ok(result.events.filter((item) => item.eventId !== "c").every((item) => item.reasonCodes.length === 0));
});

test("an event without escrow is unchanged when only one escrow holds the token id", () => {
  const result = accountGovernance({ events: [event("a", LEGACY), event("c", null)] });
  const orphan = result.events.find((item) => item.eventId === "c")!;
  assert.equal(orphan.coverageStatus, "full");
  assert.deepEqual(orphan.reasonCodes, []);
});

test("the escrow is taken from the explicit lock link when metadata has none", () => {
  const result = accountGovernance({
    events: [event("a", null)],
    links: [{ domainEventId: "a", entityType: "governance_lock", entityId: `8453:${SAERO}:5` }],
  });
  assert.equal(result.events[0]!.votingEscrowAddress, SAERO);
  assert.equal(result.locks[0]!.votingEscrowAddress, SAERO);
});

async function persist(events: EngineV2DomainEventLike[], escrows: string[]) {
  const written = new Map<string, Array<Record<string, unknown>>>();
  const db = {
    insert: (table: Table) => ({
      values: (rows: Array<Record<string, unknown>>) => {
        written.set(getTableName(table), rows);
        return { onConflictDoNothing: async () => undefined };
      },
    }),
    select: () => ({
      from: () => ({
        where: async () => escrows.map((escrow) => ({ id: `lock-${escrow}`, lockTokenId: "5", votingEscrowAddress: escrow })),
      }),
    }),
  };
  await persistAccountingOutputs({
    db: db as never,
    chainId: 8453,
    walletAddress: WALLET,
    governance: accountGovernance({ events }),
  });
  return (written.get("engine_v2_governance_lock_events") ?? []).map((row) => [row.txHash, row.governanceLockId]);
}

test("persisted lock events attach to the lock of their own escrow", async () => {
  assert.deepEqual(await persist([event("a", LEGACY), event("b", SAERO)], [LEGACY, SAERO]), [
    ["0xa", `lock-${LEGACY}`],
    ["0xb", `lock-${SAERO}`],
  ]);
});

test("a lock event is not attached to another escrow, nor guessed when two match", async () => {
  assert.deepEqual(await persist([event("a", SAERO)], [LEGACY]), []);
  assert.deepEqual(await persist([event("c", null)], [LEGACY, SAERO]), []);
  assert.deepEqual(await persist([event("c", null)], [LEGACY]), [["0xc", `lock-${LEGACY}`]]);
});

test("managed lock links join the user and managed locks of the same escrow", async () => {
  const written: Array<Record<string, unknown>> = [];
  const db = {
    insert: (table: Table) => ({
      values: (rows: Array<Record<string, unknown>>) => {
        if (getTableName(table) === "engine_v2_managed_lock_links") written.push(...rows);
        return { onConflictDoNothing: async () => undefined };
      },
    }),
    select: () => ({
      from: () => ({
        where: async () => [LEGACY, SAERO].flatMap((escrow) => ["5", "9"].map((lockTokenId) => (
          { id: `${escrow}:${lockTokenId}`, lockTokenId, votingEscrowAddress: escrow }
        ))),
      }),
    }),
  };
  await persistAccountingOutputs({
    db: db as never,
    chainId: 8453,
    walletAddress: WALLET,
    governance: accountGovernance({
      events: [event("a", LEGACY, {
        eventType: "governance_deposit_managed",
        metadataJson: { lockTokenId: "5", managedTokenId: "9", votingEscrowAddress: LEGACY },
      })],
    }),
  });
  assert.deepEqual(written.map((row) => [row.userLockId, row.managedLockId]), [[`${LEGACY}:5`, `${LEGACY}:9`]]);
});
