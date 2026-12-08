import assert from "node:assert/strict";
import test from "node:test";

import { governanceKpiIds, governanceKpiMeta, governanceKpiValue } from "@/features/governance/governance.kpis";

const viewModel = {
  summary: {
    lockedAero: { value: "1234567.891", valueUsd: "10", coverageState: "partial", confidence: "high", reasonCodes: ["live_value_stale"], asOf: "2026-12-08T01:00:00.000Z" },
    estimatedGovernanceReturn: { value: null, coverageState: "unavailable", confidence: "none", reasonCodes: ["explicitReturnUnavailable"] },
    overallCoverage: { coverageState: "partial", confidence: "high", reasonCodes: [] },
  },
} as never;
const options = { locale: "en", unavailable: "Unavailable", t: (key: string) => `t(${key})` };

test("coverage, confidence and reasons are shown as texts, not internal codes", () => {
  assert.equal(governanceKpiValue(viewModel, "coverage", options), "t(coverage:level.partial)");
  assert.equal(governanceKpiMeta(viewModel, "coverage", options), "t(governance:confidence.high)");
  assert.equal(governanceKpiMeta(viewModel, "estimatedGovernanceReturn", options), "t(coverage:reasons.explicitReturnUnavailable)");
});

test("a large locked amount drops its decimals so it fits the card", () => {
  assert.equal(governanceKpiValue(viewModel, "lockedAero", options), "1,234,568");
});

test("figures from the last good read say how old they are", () => {
  assert.match(governanceKpiMeta(viewModel, "lockedAero", options)!, /t\(governance:kpis\.lastRead\)/);
});

test("several locks replace the single expiry card with their count", () => {
  const counts = { summary: { locks: { active: 2, managed: 1, past: 3 } } } as never;
  assert.equal(governanceKpiValue(counts, "locks", options), "2");
  assert.equal(governanceKpiMeta(counts, "locks", options), "t(governance:kpis.locksMeta)");
  assert.deepEqual(governanceKpiIds(counts).slice(2, 3), ["locks"]);
  assert.deepEqual(governanceKpiIds({ summary: { locks: { active: 1, managed: 0, past: 0 } } } as never).slice(2, 3), ["lockExpiry"]);
});

test("a delegated, perpetual lock says so instead of unavailable", () => {
  const relay = { summary: { veAeroExposure: { value: null, delegated: true }, lockExpiry: { remainingDays: null, permanent: true } } } as never;
  assert.equal(governanceKpiValue(relay, "veAeroExposure", options), "t(governance:lock.delegated)");
  assert.equal(governanceKpiValue(relay, "lockExpiry", options), "t(governance:lock.perpetual)");
});

test("the return card says how many unpriced bribes it left out", () => {
  const withExclusion = { summary: { estimatedGovernanceReturn: { reasonCodes: [], periodPct: 1, periodDays: 4, excludedUnpricedBribes: 1 } } } as never;
  assert.equal(
    governanceKpiMeta(withExclusion, "estimatedGovernanceReturn", options),
    "t(governance:kpis.returnPeriod) · t(governance:kpis.unpricedBribesExcluded)",
  );
});
