import assert from "node:assert/strict";
import test from "node:test";

import { summarizePools } from "./poolsSummary";

const row = (over: object) => ({
  status: "active", isInRange: true, currentAttributedValueUsd: 10, totalRewardsUsd: 1,
  annualizedReturnPct: null, capitalDaysUsd: null, coverageStatus: "full", coverageReasonCodes: [], ...over,
}) as never;

test("pools with a position are the open ones, in range or not", () => {
  const summary = summarizePools([row({}), row({ status: "inactive", isInRange: false }), row({ status: "closed", isInRange: null })]);

  assert.equal(summary.poolCount, 3);
  assert.equal(summary.activePoolCount, 2);
  assert.equal(summary.activeInRangePoolCount, 1);
  assert.equal(summary.currentAttributedValueUsd, 30);
});
