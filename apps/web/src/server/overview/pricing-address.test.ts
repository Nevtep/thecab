import assert from "node:assert/strict";
import test from "node:test";

import { isPriorityPricingAsset, resolveAlchemyPricingAddress } from "@/server/overview/getRecentOverview";

const LEGACY_AERO = "0x940181a94a35a4569e4529a3cdfb74e38fd98631";
const NEW_AERO = "0x3f5bf3edac59d650d8fdf9657a71f2f904a3a4ee";
const OTHER_TOKEN = "0x0000000000000000000000000000000000000d01";

test("each AERO token is priced by its own address, even when trusted and named AERO", () => {
  for (const address of [LEGACY_AERO, NEW_AERO]) {
    assert.equal(resolveAlchemyPricingAddress(8453, address, "AERO", { verifiedContract: true }), address);
    assert.equal(resolveAlchemyPricingAddress(8453, address, "AERO", { name: "Aerodrome" }), address);
    assert.equal(isPriorityPricingAsset(address), true);
  }
});

test("other AERO symbol fallbacks keep resolving to legacy AERO as before", () => {
  assert.equal(resolveAlchemyPricingAddress(8453, null, "AERO", { verifiedContract: true }), LEGACY_AERO);
  assert.equal(resolveAlchemyPricingAddress(8453, OTHER_TOKEN, "AERO", { verifiedContract: true }), LEGACY_AERO);
  assert.equal(resolveAlchemyPricingAddress(8453, OTHER_TOKEN, "AERO"), OTHER_TOKEN);
  assert.equal(isPriorityPricingAsset(OTHER_TOKEN), false);
});
