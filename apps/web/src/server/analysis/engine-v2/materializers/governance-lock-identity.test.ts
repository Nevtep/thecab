import assert from "node:assert/strict";
import test, { mock } from "node:test";

import { getTableName, type Table } from "drizzle-orm";

import type { EngineV2DomainEventLike } from "@/server/analysis/engine-v2/accounting";

const WALLET = "0x0000000000000000000000000000000000000001";
const LEGACY = "0xebf418fe2512e7e6bd9b87a8f0f294acdc67e6b4";
const SAERO = "0xbf7977e1521e9a3032bf7243ee4712f311f13915";

let lockRows: Array<Record<string, unknown>> = [];
mock.module("@/server/db/client", {
  namedExports: {
    getDb: () => ({
      select: () => ({
        from: (table: Table) => ({
          where: () => {
            const rows = getTableName(table) === "engine_v2_governance_locks" ? lockRows : [];
            return Object.assign(Promise.resolve(rows), { orderBy: async () => rows });
          },
        }),
      }),
    }),
  },
});

function event(id: string, escrow: string): EngineV2DomainEventLike {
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
    metadataJson: { lockTokenId: "5", votingEscrowAddress: escrow },
  };
}

const storedLock = (escrow: string, veAeroExposure: string) => ({
  chainId: 8453,
  votingEscrowAddress: escrow,
  lockTokenId: "5",
  originTxHash: null,
  originKind: "unknown",
  status: "unknown",
  coverageStatus: "full",
  confidence: "high",
  reasonCodes: [],
  metadataJson: { veAeroExposure },
});

async function lockPanels(events: EngineV2DomainEventLike[]) {
  const { runChronologicalAccounting } = await import("@/server/analysis/engine-v2/accounting");
  const { materializeGovernanceRows } = await import("./dataview-materializers");
  const { loadMaterializationContext } = await import("./load-materialization-context");
  const accounting = runChronologicalAccounting({ events });
  const context = await loadMaterializationContext({ chainId: 8453, accounting });
  return materializeGovernanceRows(accounting, context)
    .map((row) => row.rowJson as { kind: string; lockPanel: { lockExposureId: string; veAeroExposure: string | null; lifecycle: Array<{ eventId: string }> } })
    .filter((row) => row.kind === "lock")
    .map((row) => [row.lockPanel.lockExposureId, row.lockPanel.veAeroExposure, row.lockPanel.lifecycle.map((item) => item.eventId)]);
}

test("two locks sharing a token id keep their own stored state and lifecycle", async () => {
  lockRows = [storedLock(LEGACY, "1"), storedLock(SAERO, "2")];
  assert.deepEqual(await lockPanels([event("a", LEGACY), event("b", SAERO)]), [
    [`8453:${LEGACY}:5`, "1", ["a"]],
    [`8453:${SAERO}:5`, "2", ["b"]],
  ]);
});

test("a lock never borrows the stored state of the other escrow", async () => {
  lockRows = [storedLock(LEGACY, "1")];
  assert.deepEqual(await lockPanels([event("b", SAERO)]), [[`8453:${SAERO}:5`, null, ["b"]]]);
});

test("a token id stored under two escrows is not resolvable by token id alone", async () => {
  lockRows = [storedLock(LEGACY, "1"), storedLock(SAERO, "2")];
  const { runChronologicalAccounting } = await import("@/server/analysis/engine-v2/accounting");
  const { loadMaterializationContext } = await import("./load-materialization-context");
  const context = await loadMaterializationContext({
    chainId: 8453,
    accounting: runChronologicalAccounting({ events: [event("a", LEGACY)] }),
  });
  assert.equal(context.governanceLockByTokenId.get("5"), null);
  assert.equal(context.governanceLockByLockKey.get(`8453:${SAERO}:5`)?.votingEscrowAddress, SAERO);
});

test("an epoch keeps what each lock did apart", async () => {
  lockRows = [];
  const { runChronologicalAccounting } = await import("@/server/analysis/engine-v2/accounting");
  const { materializeGovernanceRows } = await import("./dataview-materializers");
  const { loadMaterializationContext } = await import("./load-materialization-context");
  const accounting = runChronologicalAccounting({ events: [event("a", LEGACY), { ...event("b", SAERO), eventType: "governance_reset" }] });
  const context = await loadMaterializationContext({ chainId: 8453, accounting });
  const epochs = materializeGovernanceRows(accounting, context)
    .map((row) => row.rowJson as { kind: string; epoch: { byLock: Record<string, { resetState: string }> } })
    .filter((row) => row.kind === "epoch");

  assert.deepEqual(
    epochs.flatMap((row) => Object.entries(row.epoch.byLock).map(([key, slice]) => [key, slice.resetState])).sort(),
    [[`8453:${SAERO}:5`, "reset"], [`8453:${LEGACY}:5`, "not_reset"]],
  );
});

test("a lock delegation is a governance event and a lifecycle step of its own", async () => {
  lockRows = [];
  const { runChronologicalAccounting } = await import("@/server/analysis/engine-v2/accounting");
  const { materializeGovernanceRows } = await import("./dataview-materializers");
  const { loadMaterializationContext } = await import("./load-materialization-context");
  const accounting = runChronologicalAccounting({ events: [{ ...event("d", SAERO), eventType: "governance_lock_delegate" }] });
  const context = await loadMaterializationContext({ chainId: 8453, accounting });
  const rows = materializeGovernanceRows(accounting, context).map((row) => row.rowJson as {
    kind: string;
    event?: { eventType: string; protocolSurface: string };
    lockPanel?: { lifecycle: Array<{ eventType: string }> };
  });

  assert.deepEqual(rows.filter((row) => row.kind === "event").map((row) => [row.event!.eventType, row.event!.protocolSurface]), [["lock_delegated", "voting_escrow"]]);
  assert.deepEqual(rows.filter((row) => row.kind === "lock").map((row) => row.lockPanel!.lifecycle.map((item) => item.eventType)), [["lock_delegated"]]);
});
