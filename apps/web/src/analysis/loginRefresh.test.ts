import assert from "node:assert/strict";
import test from "node:test";

import { shouldStartLoginRefresh } from "./loginRefresh";

const now = new Date("2026-12-06T12:00:00Z");
const hoursAgo = (h: number) => new Date(now.getTime() - h * 3600_000).toISOString();

test("a 25 h old complete analysis triggers an incremental refresh; 2 h does not", () => {
  assert.equal(shouldStartLoginRefresh({ status: "ready", completedAtUtc: hoursAgo(25), now }), true);
  assert.equal(shouldStartLoginRefresh({ status: "ready", completedAtUtc: hoursAgo(2), now }), false);
  assert.equal(shouldStartLoginRefresh({ status: "stale", completedAtUtc: hoursAgo(200), now }), true);
});

test("an active run never starts a second one", () => {
  assert.equal(shouldStartLoginRefresh({ status: "running", completedAtUtc: hoursAgo(48), now }), false);
  assert.equal(shouldStartLoginRefresh({ status: "queued", completedAtUtc: hoursAgo(48), now }), false);
});

test("wallets without a completed analysis are left alone; threshold is configurable", () => {
  assert.equal(shouldStartLoginRefresh({ status: "not_analyzed", completedAtUtc: null, now }), false);
  assert.equal(shouldStartLoginRefresh({ status: "ready", completedAtUtc: null, now }), false);
  assert.equal(shouldStartLoginRefresh({ status: "ready", completedAtUtc: hoursAgo(3), now, thresholdHours: 2 }), true);
  assert.equal(shouldStartLoginRefresh({ status: "failed", completedAtUtc: hoursAgo(30), now }), true);
  assert.equal(shouldStartLoginRefresh({ status: "ready", completedAtUtc: "garbage", now }), false);
});
