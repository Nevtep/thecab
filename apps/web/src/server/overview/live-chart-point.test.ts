import assert from "node:assert/strict";
import test from "node:test";

import { applyOverviewLivePoint, isOverviewLiveReadComplete } from "@/server/overview/getRecentOverview";

const point = (capturedAt: string, value: number) => ({
  capturedAt,
  totalValueUsd: value,
  deployedValueUsd: value - 10,
  idleValueUsd: 10,
  rewardValueUsd: 3,
});

test("the current point shows the live card values and earlier points stay", () => {
  const points = [point("2026-01-01T00:00:00.000Z", 100), point("2026-01-02T00:00:00.000Z", 200)];

  assert.deepEqual(
    applyOverviewLivePoint(points, "2026-01-02T00:00:00.000Z", { deployedValueUsd: 500, idleValueUsd: 40 }),
    [points[0], { ...points[1], totalValueUsd: 540, deployedValueUsd: 500, idleValueUsd: 40 }],
  );
});

test("an incomplete live read keeps the historical point", () => {
  const points = [point("2026-01-02T00:00:00.000Z", 200)];

  assert.deepEqual(applyOverviewLivePoint(points, "2026-01-02T00:00:00.000Z", null), points);
});

test("a live read is complete only when every deployed position has a value", () => {
  const block = (rows: unknown[], coverageReasonCodes: string[] = []) => ({ rows, coverageReasonCodes }) as never;
  const valued = { family: "manual_deposit", valueUsd: 5 };
  const unvalued = { family: "strategy_exposure", valueUsd: null };
  const lock = { family: "governance_lock", valueUsd: null };

  assert.equal(isOverviewLiveReadComplete(block([valued, lock]), false), true);
  assert.equal(isOverviewLiveReadComplete(block([valued, unvalued]), false), false);
  assert.equal(isOverviewLiveReadComplete(block([valued], ["liveDiscoveryIncomplete"]), true), false);
  assert.equal(isOverviewLiveReadComplete(block([]), true), false);
  assert.equal(isOverviewLiveReadComplete(block([]), false), true);
});
