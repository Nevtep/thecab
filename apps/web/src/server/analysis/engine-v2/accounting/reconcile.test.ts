import assert from "node:assert/strict";
import test from "node:test";

import { reconcileAccounting } from "@/server/analysis/engine-v2/accounting/reconcile";

const poolId = "8453:0xpool";
const consistent = {
  pools: [{ poolId, currentAttributedValueUsd: 700, currentResidualValueUsd: 0, totalRewardsUsd: 15 }],
  deposits: [
    { depositId: "1", poolId, status: "open_active", coverageStatus: "full", currentValueUsd: 700, totalRewardsUsd: 10, capitalEnteredUsd: 700, capitalWithdrawnUsd: 0, totalReturnUsd: 10 },
    { depositId: "2", poolId, status: "closed", coverageStatus: "full", currentValueUsd: 1100, totalRewardsUsd: 0, capitalEnteredUsd: 1000, capitalWithdrawnUsd: 1100, totalReturnUsd: 100 },
  ],
  strategies: [{ strategyExposureId: "s", primaryPoolId: poolId, status: "closed", currentEstimatedValueUsd: 50, totalRewardsUsd: 5 }],
  events: [{ id: "a", eventType: "manual_position_created" }],
  positionEventIds: [["a"]],
  rewardEventIds: [],
};

test("a consistent wallet passes the four invariants", () => {
  assert.deepEqual(reconcileAccounting(consistent).map((item) => item.failures), [[], [], [], []]);
});

test("each broken invariant names what does not add up", () => {
  const result = reconcileAccounting({
    ...consistent,
    pools: [{ poolId, currentAttributedValueUsd: 900, currentResidualValueUsd: 0, totalRewardsUsd: 99 }],
    deposits: [{ ...consistent.deposits[1]!, totalReturnUsd: 5000 }],
    positionEventIds: [["a"], ["a"]],
  });

  assert.deepEqual(result.map((item) => item.failures.length), [1, 1, 1, 1]);
});
