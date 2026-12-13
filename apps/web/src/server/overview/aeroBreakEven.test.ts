import assert from "node:assert/strict";
import test from "node:test";

import { portfolioAeroBreakEven } from "@/server/deposits/aeroBreakEven";
import { isEarnedAeroSummaryOutdated, toEarnedAeroSummary } from "./aeroBreakEven";

test("the earned AERO row is read as stored, and its absence is not a zero", () => {
  assert.equal(toEarnedAeroSummary(null), null);
  assert.equal(toEarnedAeroSummary([{ unrelated: true }]), null);
  const summary = toEarnedAeroSummary([{ claimedAero: 10, heldAero: 4, soldAero: 6, soldProceedsUsd: 3, lockUnresolvedAero: 0, withdrawnAero: 2, withdrawnProceedsUsd: 1, reasonCodes: ["earned_aero_bridged", 7] }]);
  assert.deepEqual(summary, {
    claimedAero: 10, heldAero: 4, soldAero: 6, soldProceedsUsd: 3, unpricedSoldAero: 0,
    lockedAero: 0, lockUnresolvedAero: 0, withdrawnAero: 2, withdrawnProceedsUsd: 1, unpricedWithdrawnAero: 0, bridgedAero: 0, unclassifiedAero: 0, reasonCodes: ["earned_aero_bridged"],
  });
});

const OLD_ROW = { claimedAero: 10, heldAero: 4, soldAero: 6, soldProceedsUsd: 3, lockedAero: 5, reasonCodes: [] };

test("a stored summary from before locked AERO was followed by claim is not read as resolved", () => {
  assert.equal(toEarnedAeroSummary([OLD_ROW]), null);
  assert.equal(isEarnedAeroSummaryOutdated([OLD_ROW]), true);
  // A row from before transfers out counted as withdrawals still has its sent AERO outside the sales.
  assert.equal(isEarnedAeroSummaryOutdated([{ ...OLD_ROW, lockUnresolvedAero: 0, sentAero: 4 }]), true);
  assert.equal(isEarnedAeroSummaryOutdated([{ ...OLD_ROW, lockUnresolvedAero: 0, withdrawnAero: 0 }]), false);
  assert.equal(isEarnedAeroSummaryOutdated(null), false);
});

test("an outdated summary makes the portfolio figure unavailable and partial, with its reason", () => {
  const view = portfolioAeroBreakEven({ blocks: [{ status: "not_covered", reasonCodes: [], ilUsd: -100, otherIncomeUsd: 0, rewardsUsd: 0, aeroEarned: { total: 100, pending: 0 } } as never], earned: null, earnedOutdated: true, price: { priceUsd: 1, reasonCodes: [] } });
  assert.equal(view?.status, "unavailable");
  assert.equal(view?.coverage, "partial");
  assert.ok(view?.reasonCodes.includes("earned_aero_summary_outdated"));
  assert.equal(view?.breakEvenPriceUsd, null);
});
