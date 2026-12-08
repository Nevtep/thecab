import assert from "node:assert/strict";
import test from "node:test";

import { addLockValuesToPoints, lockQuantityChanges } from "./lockSeries";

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
