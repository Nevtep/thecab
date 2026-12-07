import assert from "node:assert/strict";
import test from "node:test";

import { liveBlockReasonCodes } from "./buildLiveProtocolPositions";

test("an unreadable relay list is reported as incomplete discovery even with no rows", () => {
  assert.ok(liveBlockReasonCodes([], ["relay_enumeration_unavailable:aero"])?.includes("liveDiscoveryIncomplete"));
});
