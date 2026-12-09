import assert from "node:assert/strict";
import test from "node:test";

import { governanceReturn, MISSING_GOVERNANCE_CAPITAL_REASON } from "./governanceReturn";

const days = ["2026-11-01", "2026-11-02", "2026-11-03", "2026-11-04"];
const token = {
  lockedNow: 200,
  heldFrom: new Date("2026-11-01T10:00:00.000Z"),
  changes: [{ occurredAt: new Date("2026-11-03T10:00:00.000Z"), amount: 100 }],
  priceByDay: new Map(days.map((day) => [day, 1])),
};
const reward = (rewardType: string, valueUsdAtClaim: string | null) => ({ rewardType, valueUsdAtClaim, affectsTotals: true });
const now = new Date("2026-11-04T12:00:00.000Z");

test("governance return is liquid rewards over the average locked value, without the rebase", () => {
  const result = governanceReturn({ rewards: [reward("fee", "1"), reward("bribe", "0.5"), reward("rebase", "99")], tokens: [token], now });

  // 100, 100, 200 and 200 locked: 150 on average over four days.
  assert.equal(result.days, 4);
  assert.equal(result.periodPct, 1);
  assert.equal(result.annualizedPct, 91.25);
});

test("governance return is unavailable without a price, a start or a reward value", () => {
  const unpriced = governanceReturn({ rewards: [], tokens: [{ ...token, priceByDay: new Map() }], now });
  const unstarted = governanceReturn({ rewards: [], tokens: [{ ...token, heldFrom: undefined }], now });
  const unvalued = governanceReturn({ rewards: [reward("relay", null)], tokens: [token], now });

  assert.deepEqual([unpriced.annualizedPct, unpriced.reasonCodes], [null, [MISSING_GOVERNANCE_CAPITAL_REASON]]);
  assert.equal(unstarted.annualizedPct, null);
  assert.deepEqual(unvalued.reasonCodes, ["missingPrice"]);
});

test("an unpriced bribe is left out of the return and counted", () => {
  const result = governanceReturn({ rewards: [reward("fee", "1.5"), reward("bribe", null)], tokens: [token], now });

  assert.equal(result.periodPct, 1);
  assert.equal(result.excludedUnpricedBribes, 1);
});
