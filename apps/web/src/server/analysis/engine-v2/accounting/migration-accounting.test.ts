/** Migrations are transfers: neutral events, with basis and history moving to the new identity (S5). */
import assert from "node:assert/strict";
import test from "node:test";

import { normalizeEngineV2ActivityRow } from "@/server/activity/activity.repository";

import { materializeDepositRows, materializeGovernanceRows, materializePoolRows } from "../materializers/dataview-materializers";
import { materializeActivityRows } from "../materializers/activity-materializer";
import { runChronologicalAccounting, type EngineV2DomainEventLike, type EngineV2EntityLinkLike } from "./chronological-accounting";

const WALLET = "0x000000000000000000000000000000000000a11e";
const OLD = "8453:0x827922686190790b37229fd06084350e74485b72:1";
const NEW = "8453:0x4857db576ee0e45f10525ec59527bfd10beec60b:2";
const OLD_POOL = "8453:0x00000000000000000000000000000000000000aa";
const NEW_POOL = "8453:0x00000000000000000000000000000000000000bb";
const LEGACY_ESCROW = "0xebf418fe2512e7e6bd9b87a8f0f294acdc67e6b4";
const ESCROW = "0xbf7977e1521e9a3032bf7243ee4712f311f13915";
const OLD_LOCK = `8453:${LEGACY_ESCROW}:1`;
const NEW_LOCK = `8453:${ESCROW}:2`;
const LEGACY_AERO = "0x940181a94a35a4569e4529a3cdfb74e38fd98631";
const AERO = "0x3f5bf3edac59d650d8fdf9657a71f2f904a3a4ee";

/** Read-model JSON, narrowed to the fields these tests assert. */
type Row = {
  [key: string]: unknown;
  kind: string;
  depositId: string;
  poolId: string;
  history: { points: Array<{ dayUtc: string; manualValueUsd: number; capitalInUsd: number; capitalOutUsd: number; rewardValueUsd: number }> };
  lifecycle: Array<{ eventType: string; amountDelta: string | null }>;
  lockPanel: Row;
  lockExposureId: string;
};

let sequence = 0;
function event(
  eventType: string,
  eventFamily: string,
  metadataJson: Record<string, unknown>,
  extra: Partial<EngineV2DomainEventLike> = {},
): EngineV2DomainEventLike {
  sequence += 1;
  return {
    id: `e${sequence}`, chainId: 8453, walletAddress: WALLET, eventType, eventFamily,
    occurredAt: new Date(Date.UTC(2026, 9, sequence)), txHash: `0x${sequence}`, sequenceIndex: sequence,
    coverageStatus: "full", confidence: "high", reasonCodes: [], metadataJson, evidenceJson: {}, ...extra,
  };
}

const deposit = (depositId: string, poolId: string) => ({
  depositId, poolId, tokenId: depositId.split(":")[2], positionManagerAddress: depositId.split(":")[1],
});

const migratedFrom = (domainEventId: string, entityType: string, entityId: string): EngineV2EntityLinkLike =>
  ({ domainEventId, entityType, entityId, linkKind: "migrated_from" });

function lpScenario() {
  const events = [
    event("manual_position_created", "deposit", { ...deposit(OLD, OLD_POOL), valueUsd: "1000" }),
    event("manual_gauge_reward_claim", "deposit", { ...deposit(OLD, OLD_POOL), amountUsd: "30", valueUsd: "30", rewardId: "r1" }),
    event("manual_position_withdraw", "deposit", { ...deposit(OLD, OLD_POOL), valueUsd: "100" }),
    event("lp_migrated", "deposit", { ...deposit(NEW, NEW_POOL), sourceSurface: "deposit", valueUsd: "999" }),
    event("manual_gauge_reward_claim", "deposit", { ...deposit(NEW, NEW_POOL), amountUsd: "5", valueUsd: "5", rewardId: "r2" }),
  ];
  // The migrated_from link comes first on purpose: it must never be read as the event's own identity.
  const links = [migratedFrom(events[3]!.id!, "deposit", OLD)];
  return runChronologicalAccounting({ events, links });
}

test("a linked LP migration moves cost basis and history without capital in or out", () => {
  const accounting = lpScenario();
  const [source, destination] = [OLD, NEW].map((id) => accounting.deposits.find((item) => item.depositId === id)!);

  assert.equal(accounting.deposits.length, 2);
  assert.equal(destination.capitalInUsd, "1000");
  assert.equal(destination.capitalOutUsd, "100");
  assert.equal(destination.openedValueUsd, "1000");
  assert.equal(destination.rewardsUsd, "35");
  assert.deepEqual(destination.openedAt, source.openedAt);
  assert.equal(destination.status, "open");
  assert.equal(destination.migratedFromDepositId, OLD);
  assert.equal(source.migratedToDepositId, NEW);
  assert.equal(source.status, "closed");
  assert.deepEqual([source.capitalInUsd, source.capitalOutUsd, source.rewardsUsd, source.openedValueUsd], ["0", "0", "0", null]);
  assert.equal(accounting.cashFlows.length, 0);
});

test("deposit rows of a migrated position count basis and rewards exactly once", () => {
  const rows = materializeDepositRows(lpScenario()).map((row) => row.rowJson as unknown as Row);
  const [source, destination] = [OLD, NEW].map((id) => rows.find((row) => row.depositId === id)!);

  assert.deepEqual([destination.totalRewardsUsd, destination.capitalEnteredUsd, destination.openedValueUsd], [35, 1000, 1000]);
  assert.deepEqual([source.totalRewardsUsd, source.capitalEnteredUsd, source.status], [0, 0, "closed"]);
  assert.equal(destination.openedByTransferIn, false);
  const types = (row: Row) => row.lifecycle.map((item) => item.eventType);
  assert.deepEqual(types(source), ["mint_position", "withdraw", "close"]);
  assert.deepEqual(types(destination), ["claim_reward", "transfer_in", "claim_reward"]);
});

test("pool history moves the basis between pools without counting capital in or out", () => {
  const accounting = lpScenario();
  const pools = materializePoolRows(accounting).map((row) => row.rowJson as unknown as Row);
  const points = (poolId: string) => pools.find((pool) => pool.poolId === poolId)!.history.points;

  const [oldPoints, newPoints] = [points(OLD_POOL), points(NEW_POOL)];
  assert.equal(oldPoints.at(-1)!.manualValueUsd, 0);
  // Inherited rewards keep their own date, so the migration is not the first point of the new pool.
  const migratedOn = accounting.events.find((item) => item.eventType === "lp_migrated")!.occurredAt.toISOString().slice(0, 10);
  const migrationDay = newPoints.find((point) => point.dayUtc === migratedOn)!;
  assert.equal(migrationDay.manualValueUsd, 900);
  assert.deepEqual([migrationDay.capitalInUsd, migrationDay.capitalOutUsd], [0, 0]);
});

test("pool reward totals follow the deposit that owns the rewards after a migration", () => {
  const accounting = lpScenario();
  const deposits = materializeDepositRows(accounting).map((row) => row.rowJson as unknown as Row);
  const pools = materializePoolRows(accounting).map((row) => row.rowJson as unknown as Row);

  for (const poolId of [OLD_POOL, NEW_POOL]) {
    const owned = deposits.filter((row) => row.poolId === poolId).reduce((sum, row) => sum + Number(row.totalRewardsUsd), 0);
    const pool = pools.find((row) => row.poolId === poolId)!;
    assert.equal(pool.totalRewardsUsd, owned, poolId);
    assert.equal(pool.history.points.reduce((sum, point) => sum + point.rewardValueUsd, 0), owned, poolId);
  }
  assert.equal(pools.reduce((sum, row) => sum + Number(row.totalRewardsUsd), 0), 35);
  assert.equal(accounting.rewards.reduce((sum, reward) => sum + Number(reward.amountUsd), 0), 35);
});

test("an unlinked migration leaves the new position partial and inherits nothing", () => {
  const events = [
    event("manual_position_created", "deposit", { ...deposit(OLD, OLD_POOL), valueUsd: "1000" }),
    event("lp_migrated", "deposit", { ...deposit(NEW, NEW_POOL), migrationSide: "destination" }, {
      coverageStatus: "partial", reasonCodes: ["migration_link_unresolved"],
    }),
  ];
  const accounting = runChronologicalAccounting({ events });
  const destination = accounting.deposits.find((item) => item.depositId === NEW)!;

  assert.equal(destination.coverageStatus, "partial");
  assert.deepEqual(destination.reasonCodes, ["migration_link_unresolved"]);
  assert.deepEqual([destination.capitalInUsd, destination.openedValueUsd, destination.migratedFromDepositId], ["0", null, null]);
  assert.equal(accounting.deposits.find((item) => item.depositId === OLD)!.capitalInUsd, "1000");
});

test("a link to a position without opening history does not fabricate a basis", () => {
  const events = [event("lp_migrated", "deposit", deposit(NEW, NEW_POOL))];
  const accounting = runChronologicalAccounting({ events, links: [migratedFrom(events[0]!.id!, "deposit", OLD)] });
  const destination = accounting.deposits.find((item) => item.depositId === NEW)!;

  assert.equal(destination.coverageStatus, "partial");
  assert.deepEqual(destination.reasonCodes, ["migration_source_history_missing"]);
  assert.equal(destination.openedValueUsd, null);
});

test("a linked lock migration keeps one continuous history on the new lock", () => {
  const events = [
    event("governance_lock_create", "governance", { lockTokenId: "1", tokenId: "1", votingEscrowAddress: LEGACY_ESCROW, amountRaw: "50" }),
    event("lock_migrated", "governance", { lockTokenId: "2", tokenId: "2", votingEscrowAddress: ESCROW, amountRaw: "50" }),
  ];
  const accounting = runChronologicalAccounting({ events, links: [migratedFrom(events[1]!.id!, "governance_lock", OLD_LOCK)] });
  const [source, destination] = [OLD_LOCK, NEW_LOCK].map((key) => accounting.governance.locks.find((item) => item.lockKey === key)!);

  assert.equal(source.status, "withdrawn");
  assert.equal(destination.originKind, "create_lock");
  assert.equal(destination.migratedFromLockKey, OLD_LOCK);
  assert.equal(accounting.rewards.length, 0);
  assert.equal(accounting.cashFlows.length, 0);

  const panels = materializeGovernanceRows(accounting)
    .map((row) => row.rowJson as unknown as Row)
    .filter((row) => row.kind === "lock")
    .map((row) => row.lockPanel);
  const panel = panels.find((item) => item.lockExposureId === NEW_LOCK)!;
  assert.equal(panel.createdAt, events[0]!.occurredAt.toISOString());
  assert.deepEqual(panel.lifecycle.map((item) => item.eventType), ["lock_created", "lock_migrated"]);
  assert.equal(panels.find((item) => item.lockExposureId === OLD_LOCK)!.status, "withdrawn");
});

test("an unlinked lock migration leaves the new lock partial", () => {
  const accounting = runChronologicalAccounting({
    events: [event("lock_migrated", "governance", {
      lockTokenId: "2", tokenId: "2", votingEscrowAddress: ESCROW, migrationSide: "destination",
    }, { coverageStatus: "partial", reasonCodes: ["migration_link_unresolved"] })],
  });

  assert.equal(accounting.governance.locks[0]!.coverageStatus, "partial");
  assert.deepEqual(accounting.governance.locks[0]!.reasonCodes, ["migration_link_unresolved"]);
});

const movement = (direction: string, tokenAddress: string, amountRaw: string, valueUsdAtEvent: string) =>
  ({ direction, tokenAddress, amountRaw, valueUsdAtEvent, assetType: "erc20" });

function liquidScenario(coverageStatus = "full") {
  return runChronologicalAccounting({
    events: [
      event("manual_position_withdraw", "deposit", deposit(OLD, OLD_POOL), {
        evidenceJson: { movements: [movement("in", LEGACY_AERO, "100", "80")] },
      }),
      event("liquid_migrated", "activity", { fromTokenAddress: LEGACY_AERO, toTokenAddress: AERO }, {
        coverageStatus,
        evidenceJson: { movements: [movement("out", LEGACY_AERO, "100", "90"), movement("in", AERO, "100", "90")] },
      }),
    ],
  });
}

test("legacy AERO becomes AERO keeping its original basis, with no cash flow", () => {
  const accounting = liquidScenario();

  assert.deepEqual(accounting.residualInventory.map((item) => [item.tokenAddress, item.amountRaw, item.valueUsdAtEvent, item.poolId]), [
    [AERO, "100", "80", OLD_POOL],
  ]);
  assert.equal(accounting.cashFlows.length, 0);
});

test("legacy AERO and AERO are not merged without a full liquid migration", () => {
  assert.deepEqual(liquidScenario("partial").residualInventory.map((item) => item.tokenAddress), [LEGACY_AERO]);
});

const liquidEvent = () => event("liquid_migrated", "activity", { fromTokenAddress: LEGACY_AERO, toTokenAddress: AERO }, {
  evidenceJson: { movements: [movement("out", LEGACY_AERO, "100", "90"), movement("in", AERO, "100", "90")] },
});
const inventory = (accounting: ReturnType<typeof runChronologicalAccounting>) => accounting.residualInventory
  .map((item) => [item.tokenAddress, item.amountRaw, item.coverageStatus, item.reasonCodes.includes("migration_source_history_missing")]);

test("a liquid migration without an earlier lot never creates negative inventory and stays partial", () => {
  assert.deepEqual(inventory(runChronologicalAccounting({ events: [liquidEvent()] })), [[AERO, "100", "partial", true]]);
});

test("a liquid migration moves only the existing amount and flags the unexplained rest", () => {
  const withdrawal = event("manual_position_withdraw", "deposit", deposit(OLD, OLD_POOL), {
    evidenceJson: { movements: [movement("in", LEGACY_AERO, "40", "32")] },
  });
  assert.deepEqual(inventory(runChronologicalAccounting({ events: [withdrawal, liquidEvent()] })), [
    [AERO, "40", "full", false], [AERO, "60", "partial", true],
  ]);
});

test("spending the unexplained migrated amount leaves no inventory behind", () => {
  const migrated = liquidEvent();
  const spend = event("cash_out_token_transfer", "cashflow", {}, { evidenceJson: { movements: [movement("out", AERO, "100", "90")] } });
  assert.deepEqual(inventory(runChronologicalAccounting({ events: [migrated, spend] })), []);
});

const deploy = (amountRaw: string) => event("manual_position_created", "deposit", deposit(NEW, NEW_POOL), {
  evidenceJson: { movements: [movement("out", AERO, amountRaw, "1")] },
});
const cashOut = (amountRaw: string) => event("cash_out_token_transfer", "cashflow", {}, {
  evidenceJson: { movements: [movement("out", AERO, amountRaw, "1")] },
});
const explainedBy = {
  "a withdrawal lot": () => event("manual_position_withdraw", "deposit", deposit(OLD, OLD_POOL), {
    evidenceJson: { movements: [movement("in", LEGACY_AERO, "30", "24")] },
  }),
  "a cash balance": () => event("cash_in_token_transfer", "cashflow", {}, {
    evidenceJson: { movements: [movement("in", LEGACY_AERO, "30", "24")] },
  }),
};

test("a protocol deployment consumes the unexplained migrated amount only once", () => {
  const events = [liquidEvent(), deploy("40")];
  assert.deepEqual(inventory(runChronologicalAccounting({ events })), [[AERO, "60", "partial", true]]);
});

for (const [label, explained] of Object.entries(explainedBy)) {
  for (const [spendLabel, spend] of [["deploying", deploy], ["sending", cashOut]] as const) {
    test(`30 explained by ${label}: ${spendLabel} all 100 migrated leaves nothing`, () => {
      const events = [explained(), liquidEvent(), spend("100")];
      assert.deepEqual(inventory(runChronologicalAccounting({ events: events.map((item, index) => ({
        ...item, occurredAt: new Date(Date.UTC(2026, 9, index + 1)),
        // Deploying into the pool the lot came from, so it is eligible.
        metadataJson: item.eventType === "manual_position_created" ? deposit(OLD, OLD_POOL) : item.metadataJson,
      })) })), []);
    });
  }
}

test("activity shows migrations as transfers", () => {
  const rows = materializeActivityRows({ accounting: lpScenario() });
  const migrated = rows.find((row) => row.rowJson.action === "lp_migrated")!;

  const shown = normalizeEngineV2ActivityRow(migrated.rowJson as never);
  assert.deepEqual([shown.action, shown.surface], ["transfer", "deposits"]);
});

test("migrating a withdrawal lot leaves a separate legacy cash balance untouched", () => {
  const events = [
    event("cash_in_token_transfer", "cashflow", {}, { evidenceJson: { movements: [movement("in", LEGACY_AERO, "100", "80")] } }),
    event("manual_position_withdraw", "deposit", deposit(OLD, OLD_POOL), {
      evidenceJson: { movements: [movement("in", LEGACY_AERO, "50", "40")] },
    }),
    event("liquid_migrated", "activity", { fromTokenAddress: LEGACY_AERO, toTokenAddress: AERO }, {
      evidenceJson: { movements: [movement("out", LEGACY_AERO, "50", "45"), movement("in", AERO, "50", "45")] },
    }),
    cashOut("50"),
  ].map((item, index) => ({ ...item, occurredAt: new Date(Date.UTC(2026, 9, index + 1)) }));

  assert.deepEqual(
    runChronologicalAccounting({ events }).residualInventory.map((item) => [item.tokenAddress, item.amountRaw]),
    [[LEGACY_AERO, "100"]],
  );
});

test("a migrated lock keeps the weaker coverage, confidence and reasons of its source", () => {
  const events = [
    event("governance_lock_create", "governance", { lockTokenId: "1", tokenId: "1", votingEscrowAddress: LEGACY_ESCROW }, {
      coverageStatus: "partial", confidence: "low", reasonCodes: ["missing_lock_amount"],
    }),
    event("lock_migrated", "governance", { lockTokenId: "2", tokenId: "2", votingEscrowAddress: ESCROW }),
  ];
  const accounting = runChronologicalAccounting({ events, links: [migratedFrom(events[1]!.id!, "governance_lock", OLD_LOCK)] });
  const destination = accounting.governance.locks.find((item) => item.lockKey === NEW_LOCK)!;

  assert.deepEqual(
    [destination.coverageStatus, destination.confidence, destination.reasonCodes],
    ["partial", "low", ["missing_lock_amount"]],
  );
});

test("a migrated position is never stronger than itself or its source", () => {
  const events = [
    event("manual_position_created", "deposit", deposit(OLD, OLD_POOL), { coverageStatus: "partial", confidence: "medium" }),
    event("lp_migrated", "deposit", deposit(NEW, NEW_POOL), { coverageStatus: "unresolved", confidence: "none" }),
  ];
  const accounting = runChronologicalAccounting({ events, links: [migratedFrom(events[1]!.id!, "deposit", OLD)] });
  const destination = accounting.deposits.find((item) => item.depositId === NEW)!;

  assert.deepEqual([destination.coverageStatus, destination.confidence], ["unresolved", "none"]);
});

test("a migration supplied by pool lots does not spend unrelated free funds", () => {
  const events = [
    event("cash_in_token_transfer", "cashflow", {}, { evidenceJson: { movements: [movement("in", LEGACY_AERO, "100", "80")] } }),
    event("manual_position_withdraw", "deposit", deposit(OLD, OLD_POOL), {
      evidenceJson: { movements: [movement("in", LEGACY_AERO, "50", "40")] },
    }),
    event("liquid_migrated", "activity", { fromTokenAddress: LEGACY_AERO, toTokenAddress: AERO }, {
      evidenceJson: { movements: [movement("out", LEGACY_AERO, "50", "45"), movement("in", AERO, "50", "45")] },
    }),
    // A newer pool balance of the old token, then a send of the 100 that arrived first.
    event("manual_position_withdraw", "deposit", deposit(NEW, NEW_POOL), {
      evidenceJson: { movements: [movement("in", LEGACY_AERO, "70", "56")] },
    }),
    event("cash_out_token_transfer", "cashflow", {}, { evidenceJson: { movements: [movement("out", LEGACY_AERO, "100", "80")] } }),
  ].map((item, index) => ({ ...item, occurredAt: new Date(Date.UTC(2026, 9, index + 1)) }));

  const lots = runChronologicalAccounting({ events }).residualInventory.filter((item) => item.poolId === NEW_POOL);
  assert.deepEqual(lots.map((item) => item.amountRaw), ["70"]);
});
