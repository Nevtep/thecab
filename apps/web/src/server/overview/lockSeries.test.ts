import assert from "node:assert/strict";
import test from "node:test";

import { addLockValuesToPoints, lockQuantityChanges } from "./lockSeries";

const day = (n: number) => `2026-01-0${n}T00:00:00.000Z`;
const item = (eventId: string, eventType: string, n: number, amountDelta: string | null) => ({ eventId, eventType, occurredAt: day(n), amountDelta });

test("every point of the series includes the locks at the quantity of its day", () => {
  const history = { kind: "lock", lockPanel: { lifecycle: [item("r", "rebase_claim", 2, "10"), item("v", "vote_cast", 1, null), item("b", "bribe_claim", 1, null)] } };
  const changes = lockQuantityChanges([history, history]);
  assert.equal(changes.length, 1);

  const points = [1, 2, 3].map((n) => ({ capturedAt: day(n), totalValueUsd: 1000, deployedValueUsd: 900, idleValueUsd: 100, rewardValueUsd: null }));
  const out = addLockValuesToPoints({
    points, bucketMs: 86_400_000, lockedNow: 110, changes,
    priceByBucket: new Map([[day(1), 2], [day(2), 3], [day(3), 4]]),
    current: { bucketTimestamp: day(3), valueUsd: 500 },
  });
  assert.deepEqual(out.map((point) => point.totalValueUsd), [1000 + 100 * 2, 1000 + 110 * 3, 1500]);
  assert.deepEqual(out.map((point) => point.deployedValueUsd), [900, 900, 900]);
});
