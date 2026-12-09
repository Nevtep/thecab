import assert from "node:assert/strict";
import test from "node:test";

import { hasReadableAnalysis, readableAnalysisStatus } from "./analysisStatus";

import { shouldStartLoginRefresh } from "./loginRefresh";

const now = new Date("2026-12-06T12:00:00Z");
const hoursAgo = (h: number) => new Date(now.getTime() - h * 3600_000).toISOString();

test("a 25 h old complete analysis triggers an incremental refresh; 2 h does not", () => {
  assert.equal(shouldStartLoginRefresh({ status: "ready", lastSuccessfulRunAt: hoursAgo(25), now }), true);
  assert.equal(shouldStartLoginRefresh({ status: "ready", lastSuccessfulRunAt: hoursAgo(2), now }), false);
  assert.equal(shouldStartLoginRefresh({ status: "stale", lastSuccessfulRunAt: hoursAgo(200), now }), true);
});

test("an active run never starts a second one", () => {
  assert.equal(shouldStartLoginRefresh({ status: "running", lastSuccessfulRunAt: hoursAgo(48), now }), false);
  assert.equal(shouldStartLoginRefresh({ status: "queued", lastSuccessfulRunAt: hoursAgo(48), now }), false);
});

test("wallets without a completed analysis are left alone; threshold is configurable", () => {
  assert.equal(shouldStartLoginRefresh({ status: "not_analyzed", lastSuccessfulRunAt: null, now }), false);
  assert.equal(shouldStartLoginRefresh({ status: "ready", lastSuccessfulRunAt: null, now }), false);
  assert.equal(shouldStartLoginRefresh({ status: "ready", lastSuccessfulRunAt: hoursAgo(3), now, thresholdHours: 2 }), true);
  assert.equal(shouldStartLoginRefresh({ status: "failed", lastSuccessfulRunAt: hoursAgo(30), now }), true);
  assert.equal(shouldStartLoginRefresh({ status: "ready", lastSuccessfulRunAt: "garbage", now }), false);
});

test("a refresh in progress keeps the last successful analysis readable", () => {
  const lastSuccessfulRunAt = "2026-12-01T00:00:00.000Z";
  for (const status of ["queued", "running", "failed"] as const) {
    assert.equal(readableAnalysisStatus({ status, lastSuccessfulRunAt }), "stale");
    assert.equal(hasReadableAnalysis({ status, lastSuccessfulRunAt: null }), false);
  }
  assert.equal(hasReadableAnalysis({ status: "not_analyzed", lastSuccessfulRunAt }), false);
  assert.equal(readableAnalysisStatus({ status: "ready", lastSuccessfulRunAt }), "ready");
});
