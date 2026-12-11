import assert from "node:assert/strict";
import test from "node:test";

import {
  readStoredReferenceKey,
  toCashFlowRows,
  toDailyValues,
  toRewardValues,
  WALLET_RESULT_REFERENCE_KEY,
} from "./wallet-result.repository";

test("FR-002 and spec Definitions: only the daily historical series is read, never the live series", () => {
  const values = toDailyValues([
    { capturedAt: new Date("2026-07-01T00:00:00Z"), totalValueUsd: "100.5", metadataJson: { snapshotKind: "analysis_engine_daily", dayUtc: "2026-07-01" } },
    { capturedAt: new Date("2026-07-01T12:00:00Z"), totalValueUsd: "90", metadataJson: { source: "recent_provider_data", snapshotKind: "range_bucket" } },
    { capturedAt: new Date("2026-07-02T09:00:00Z"), totalValueUsd: "80", metadataJson: { source: "recent_provider_data" } },
    { capturedAt: new Date("2026-07-02T00:00:00Z"), totalValueUsd: "110", metadataJson: { snapshotKind: "analysis_engine_daily" } },
    { capturedAt: new Date("2026-07-03T00:00:00Z"), totalValueUsd: null, metadataJson: { snapshotKind: "analysis_engine_daily", dayUtc: "2026-07-03" } },
  ]);
  assert.deepEqual(values, [{ day: "2026-07-01", valueUsd: 100.5 }, { day: "2026-07-02", valueUsd: 110 }]);
});

test("cash flows keep their kind, USD value at the event, coverage and reason codes", () => {
  const rows = toCashFlowRows([
    { flowKind: "cash_in", valueUsdAtEvent: "12.5", occurredAt: new Date("2026-11-12T00:00:00Z"), coverageStatus: "unresolved", reasonCodes: ["third_party_transaction"] },
    { flowKind: "unresolved", valueUsdAtEvent: null, occurredAt: new Date("2026-11-12T00:00:00Z"), coverageStatus: "unresolved", reasonCodes: null },
  ]);
  assert.deepEqual(rows, [
    { flowKind: "cash_in", valueUsd: 12.5, occurredAt: new Date("2026-11-12T00:00:00Z"), coverageStatus: "unresolved", reasonCodes: ["third_party_transaction"] },
    { flowKind: "unresolved", valueUsd: null, occurredAt: new Date("2026-11-12T00:00:00Z"), coverageStatus: "unresolved", reasonCodes: [] },
  ]);
});

test("rewards are valued at claim; an unpriced reward stays unpriced", () => {
  assert.deepEqual(toRewardValues([
    { occurredAt: "2026-07-03T10:00:00.000Z", usdValueAtClaim: "4.25" },
    { occurredAt: "2026-07-04T10:00:00.000Z", usdValueAtClaim: null },
    { occurredAt: "not a date", usdValueAtClaim: "1" },
  ]), [
    { occurredAt: new Date("2026-07-03T10:00:00.000Z"), usd: 4.25 },
    { occurredAt: new Date("2026-07-04T10:00:00.000Z"), usd: null },
  ]);
});

test("the stored reference asset is the chain-scoped preference of the wallet", () => {
  assert.equal(readStoredReferenceKey([{ key: WALLET_RESULT_REFERENCE_KEY, chainId: 8453, valueJson: { assetKey: "BTC" } }], 8453), "BTC");
  assert.equal(readStoredReferenceKey([{ key: WALLET_RESULT_REFERENCE_KEY, chainId: 10, valueJson: { assetKey: "BTC" } }], 8453), null);
  assert.equal(readStoredReferenceKey([{ key: "defaultOverviewRange", chainId: 8453, valueJson: { assetKey: "BTC" } }], 8453), null);
  assert.equal(readStoredReferenceKey([], 8453), null);
});
