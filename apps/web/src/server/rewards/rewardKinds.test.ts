import assert from "node:assert/strict";
import test from "node:test";

import { collectedByKind } from "@/server/rewards/rewardKinds";

test("separates collected emissions, trading fees and governance so they add up to the total", () => {
  const kinds = collectedByKind([
    { rewardType: "reward_claim", owner: { status: "manual_deposit" }, usdValueAtClaim: "10" },
    { rewardType: "strategy_reward", owner: { status: "strategy" }, usdValueAtClaim: "5" },
    { rewardType: "fee_claim", owner: { status: "manual_deposit" }, usdValueAtClaim: "3" },
    { rewardType: "rebase", owner: { status: "governance" }, usdValueAtClaim: "2" },
    { rewardType: "fee_claim", owner: { status: "manual_deposit" }, usdValueAtClaim: null },
    { rewardType: "unknown", owner: { status: "unresolved" }, usdValueAtClaim: "4" },
  ]);

  assert.deepEqual(kinds, { emissionsUsd: 15, tradingFeesUsd: 3, governanceUsd: 2, unidentifiedUsd: 4 });
});
