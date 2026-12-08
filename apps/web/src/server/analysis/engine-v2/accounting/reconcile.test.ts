import assert from "node:assert/strict";
import test from "node:test";

import { lockHistoryEventIds, reconcileAccounting } from "@/server/analysis/engine-v2/accounting/reconcile";

const poolId = "8453:0xpool";
const consistent = {
  pools: [{ poolId, currentAttributedValueUsd: 700,  totalRewardsUsd: 15 }],
  deposits: [
    { depositId: "1", poolId, status: "open_active", coverageStatus: "full", currentValueUsd: 700, totalRewardsUsd: 10, capitalEnteredUsd: 700, capitalWithdrawnUsd: 0, totalReturnUsd: 10 },
    { depositId: "2", poolId, status: "closed", coverageStatus: "full", currentValueUsd: 1100, totalRewardsUsd: 0, capitalEnteredUsd: 1000, capitalWithdrawnUsd: 1100, totalReturnUsd: 100 },
  ],
  strategies: [{ strategyExposureId: "s", primaryPoolId: poolId, status: "closed", currentEstimatedValueUsd: 50, totalRewardsUsd: 5 }],
  events: [
    { id: "a", eventType: "manual_position_created" },
    { id: "s", eventType: "swap", eventFamily: "swap" },
    { id: "c", eventType: "cash_in_token_transfer" },
    { id: "g", eventType: "governance_vote", eventFamily: "governance" },
  ],
  positionEventIds: [["a"]],
  rewardEventIds: [],
  cashFlowEventIds: ["s", "s", "c"],
  governanceEventIds: ["g"],
};

test("a consistent wallet passes the invariants", () => {
  assert.deepEqual(reconcileAccounting(consistent).map((item) => item.failures), [[], [], [], [], [], []]);
});

test("a swap, cash or governance event left out of its account is reported", () => {
  const result = reconcileAccounting({ ...consistent, cashFlowEventIds: ["s"], governanceEventIds: ["g", "g"] });

  assert.deepEqual(result.slice(4).map((item) => item.failures), [
    ["c (cash_in_token_transfer): not in cash flows"],
    ["g (governance_vote): 2 times in the lock history"],
  ]);
});

test("each broken invariant names what does not add up", () => {
  const result = reconcileAccounting({
    ...consistent,
    pools: [{ poolId, currentAttributedValueUsd: 900,  totalRewardsUsd: 99 }],
    deposits: [{ ...consistent.deposits[1]!, totalReturnUsd: 5000 }],
    positionEventIds: [["a"], ["a"]],
  });

  assert.deepEqual(result.map((item) => item.failures.length), [1, 1, 1, 1, 0, 0]);
});

test("lock history events come from the persisted lock lifecycles, copies aside", () => {
  const lifecycle = [{ eventId: "g" }, { eventId: "h" }];
  const ids = lockHistoryEventIds([
    { kind: "lock", lockPanel: { supersededByLockExposureId: "new", lifecycle } },
    { kind: "lock", lockPanel: { supersededByLockExposureId: null, lifecycle } },
    { kind: "epoch" },
  ]);

  assert.deepEqual(ids, ["g", "h"]);
});

test("a Relay payout names no lock: it is checked in the rewards instead", () => {
  const claim = { id: "r", eventType: "governance_relay_reward_claim", eventFamily: "governance", metadataJson: { rewardItems: [{}] } };
  const redirected = { id: "x", eventType: "governance_relay_reward_claim", eventFamily: "governance", metadataJson: {} };
  const check = (rewardEventIds: string[]) =>
    reconcileAccounting({ ...consistent, events: [...consistent.events, claim, redirected], rewardEventIds })[5]!.failures;

  assert.deepEqual(check(["r"]), []);
  assert.deepEqual(check([]), ["r (governance_relay_reward_claim): 0 times in the rewards"]);
});
