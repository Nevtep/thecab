import assert from "node:assert/strict";
import test from "node:test";

import { governanceKpiMeta, governanceKpiValue } from "@/features/governance/governance.kpis";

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
