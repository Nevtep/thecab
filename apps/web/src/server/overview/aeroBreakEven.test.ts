import assert from "node:assert/strict";
import test from "node:test";

import { toEarnedAeroSummary } from "./aeroBreakEven";

test("the earned AERO row is read as stored, and its absence is not a zero", () => {
  assert.equal(toEarnedAeroSummary(null), null);
  assert.equal(toEarnedAeroSummary([{ unrelated: true }]), null);
  const summary = toEarnedAeroSummary([{ claimedAero: 10, heldAero: 4, soldAero: 6, soldProceedsUsd: 3, reasonCodes: ["earned_aero_bridged", 7] }]);
  assert.deepEqual(summary, {
    claimedAero: 10, heldAero: 4, soldAero: 6, soldProceedsUsd: 3, unpricedSoldAero: 0,
    lockedAero: 0, lockUnresolvedAero: 0, sentAero: 0, bridgedAero: 0, unclassifiedAero: 0, reasonCodes: ["earned_aero_bridged"],
  });
});
