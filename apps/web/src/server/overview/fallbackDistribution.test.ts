import assert from "node:assert/strict";
import test from "node:test";

import { fallbackDistributionSlices } from "@/server/overview/fallbackDistribution";

test("provider-only data shows deployed positions as their own slice, not as automated strategies", () => {
  const slices = fallbackDistributionSlices({ idleValueUsd: 1197.49, deployedValueUsd: 166680.63 });

  assert.deepEqual(slices.map((slice) => [slice.dimension, slice.valueUsd, slice.coverageStatus, slice.composition]), [
    ["idle", 1197.49, "partial", null],
    ["deployed", 166680.63, "partial", null],
  ]);
});

test("provider-only data without a value adds no slice", () => {
  assert.deepEqual(fallbackDistributionSlices({ idleValueUsd: null, deployedValueUsd: 0 }), []);
});
