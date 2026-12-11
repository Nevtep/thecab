import assert from "node:assert/strict";
import test from "node:test";

import { addLockValuesToPoints, lockQuantityChanges, lockQuantityHistory } from "./lockSeries";

const day = (n: number) => `2026-01-0${n}T00:00:00.000Z`;
const item = (eventId: string, eventType: string, n: number, amountDelta: string | null) => ({ eventId, eventType, occurredAt: day(n), amountDelta });

test("every point of the series includes the locks at the quantity of its day", () => {
  const history = { kind: "lock", lockPanel: { lockExposureId: "lock:8453:0xbf7977e1521e9a3032bf7243ee4712f311f13915:1", lifecycle: [item("r", "rebase_claim", 2, "10"), item("v", "vote_cast", 1, null), item("b", "bribe_claim", 1, null)] } };
  const changes = lockQuantityChanges([history, history], 8453);
  assert.equal(changes.length, 1);

  const points = [1, 2, 3].map((n) => ({ capturedAt: day(n), totalValueUsd: 1000, deployedValueUsd: 900, idleValueUsd: 100, rewardValueUsd: null }));
  const { points: out, missingPrice } = addLockValuesToPoints({
    points, bucketMs: 86_400_000,
    series: [
      { lockedNow: 110, changes, priceByBucket: new Map([[day(1), 2], [day(2), 3], [day(3), 4]]) },
      { lockedNow: 10, changes: [], priceByBucket: new Map([[day(1), 5], [day(2), 5]]) },
    ],
    current: { bucketTimestamp: day(3), valueUsd: 500 },
  });
  assert.deepEqual(out.map((point) => point.totalValueUsd), [1000 + 100 * 2 + 50, 1000 + 110 * 3 + 50, 1500]);
  assert.equal(missingPrice, false);
  assert.deepEqual(out.map((point) => point.deployedValueUsd), [900, 900, 900]);
});

const AERODROME_ESCROW = "0xebf418fe2512e7e6bd9b87a8f0f294acdc67e6b4";
const AERO_ESCROW = "0xbf7977e1521e9a3032bf7243ee4712f311f13915";
const lockRow = (escrow: string, id: string, lifecycle: ReturnType<typeof item>[]) => ({ kind: "lock", lockPanel: { lockExposureId: `lock:8453:${escrow}:${id}`, lifecycle } });

test("a migration moves the quantity between tokens and nothing is locked before the lock arrived", () => {
  const received = item("in", "lock_received", 2, null);
  const rebase = item("r", "rebase_claim", 3, "10");
  const migrated = item("m", "lock_migrated", 4, "110");
  const history = lockQuantityHistory([
    lockRow(AERODROME_ESCROW, "1", [received, rebase]),
    lockRow(AERO_ESCROW, "9", [received, rebase, migrated]),
  ], 8453);
  const byToken = (address: string) => ({
    changes: history.changes.filter((change) => change.tokenAddress === address),
    heldFrom: history.heldFrom.get(address) ?? null,
  });

  const points = [1, 2, 3, 4].map((n) => ({ capturedAt: day(n), totalValueUsd: 0, deployedValueUsd: 0, idleValueUsd: 0, rewardValueUsd: null }));
  const prices = (price: number) => new Map(points.map((point) => [point.capturedAt, price]));
  const { points: out } = addLockValuesToPoints({
    points, bucketMs: 86_400_000,
    series: [
      { lockedNow: 0, priceByBucket: prices(1), ...byToken("0x940181a94a35a4569e4529a3cdfb74e38fd98631") },
      { lockedNow: 110, priceByBucket: prices(2), ...byToken("0x3f5bf3edac59d650d8fdf9657a71f2f904a3a4ee") },
    ],
    current: { bucketTimestamp: "none", valueUsd: null },
  });

  // Nothing before it arrived, 100 then 110 of the old token, 110 of the new one after migrating.
  assert.deepEqual(out.map((point) => point.totalValueUsd), [0, 100, 110, 220]);
});

test("a migrated successor alone still says since when the old token was locked", () => {
  const created = item("c", "lock_created", 2, "100");
  const migrated = item("m", "lock_migrated", 4, "100");
  const history = lockQuantityHistory([lockRow(AERO_ESCROW, "9", [created, migrated])], 8453);
  const old = "0x940181a94a35a4569e4529a3cdfb74e38fd98631";

  assert.equal(history.heldFrom.get(old)?.toISOString(), new Date(day(2)).toISOString());
  assert.deepEqual(history.changes.filter((change) => change.tokenAddress === old).map((change) => change.amount).sort((a, b) => a - b), [-100, 100]);
});

test("joining an Autopilot Relay keeps the locked quantity: the AERO stay the wallet's", () => {
  const migrated = item("m", "lock_migrated", 2, "12742");
  // Even a join that carried an amount moves the stake between escrow ids, not out of the wallet.
  const joined = item("j", "relay_joined", 3, "12742");
  const { changes } = lockQuantityHistory([lockRow(AERO_ESCROW, "10137", [migrated, joined])], 8453);
  assert.deepEqual(changes.map((change) => [change.eventId, change.amount]), [["m", -12742], ["m", 12742]]);
});
