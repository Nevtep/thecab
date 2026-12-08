import assert from "node:assert/strict";
import test from "node:test";

import { weightedPoolReturnPct } from "@/server/pools/poolReturn";

test("weights each pool by its capital-days instead of averaging percentages", () => {
  const value = weightedPoolReturnPct([
    { totalRewardsUsd: 100, capitalDaysUsd: 365_000, annualizedReturnPct: 10 },
    { totalRewardsUsd: 1, capitalDaysUsd: 365, annualizedReturnPct: 100 },
  ]);
  assert.equal(value?.toFixed(4), "10.0899");
});

test("leaves out pools without an evidenced return and is null when none has one", () => {
  const unknown = { totalRewardsUsd: 500, capitalDaysUsd: null, annualizedReturnPct: null };
  assert.equal(weightedPoolReturnPct([{ totalRewardsUsd: 100, capitalDaysUsd: 365_000, annualizedReturnPct: 10 }, unknown]), 10);
  assert.equal(weightedPoolReturnPct([unknown]), null);
});
