import assert from "node:assert/strict";
import test from "node:test";

import * as service from "@/server/pools/pools.service";

test("pools service exports getPoolsList and getPoolDetail", () => {
  assert.equal(typeof service.getPoolsList, "function");
  assert.equal(typeof service.getPoolDetail, "function");
});

test("the pool detail's idle segment carries the date of its idle balance", async () => {
  const { residualSegment } = await import("./pools.service");
  const summary = { currentResidualValueUsd: 30, coverageStatus: "partial" as const, idleValueAsOf: "2026-12-11T10:00:00.000Z", residualTokens: [] };
  assert.equal(residualSegment(summary).asOf, "2026-12-11T10:00:00.000Z");
  // Rows from before idle dating carry no date rather than another figure's.
  assert.equal(residualSegment({ ...summary, idleValueAsOf: undefined }).asOf, null);
});
