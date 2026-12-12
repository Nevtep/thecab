import assert from "node:assert/strict";
import test, { mock } from "node:test";

import { PgDialect } from "drizzle-orm/pg-core";
import type { SQL } from "drizzle-orm";

const executed: SQL[] = [];
let surfaceRows: Array<Record<string, unknown>> | null = null;
mock.module("@/server/db/client", {
  namedExports: { getDb: () => ({ execute: async (query: SQL) => { executed.push(query); return { rows: [] }; } }) },
});
mock.module("@/server/analysis/engine-v2/materializers", {
  namedExports: { readEngineV2SurfaceRows: async () => surfaceRows },
});

const repo = () => import("./wallet-result.repository");

test("FR-002 and spec Definitions: only the daily historical series is read, never the live series", async () => {
  const { toDailyValues } = await repo();
  const values = toDailyValues([
    { capturedAt: new Date("2026-07-01T00:00:00Z"), totalValueUsd: "100.5", metadataJson: { snapshotKind: "analysis_engine_daily", dayUtc: "2026-07-01" } },
    { capturedAt: new Date("2026-07-01T12:00:00Z"), totalValueUsd: "90", metadataJson: { source: "recent_provider_data", snapshotKind: "range_bucket" } },
    { capturedAt: new Date("2026-07-02T09:00:00Z"), totalValueUsd: "80", metadataJson: { source: "recent_provider_data" } },
    { capturedAt: new Date("2026-07-02T00:00:00Z"), totalValueUsd: "110", metadataJson: { snapshotKind: "analysis_engine_daily" } },
    { capturedAt: new Date("2026-07-03T00:00:00Z"), totalValueUsd: null, metadataJson: { snapshotKind: "analysis_engine_daily", dayUtc: "2026-07-03" } },
  ]);
  assert.deepEqual(values, [{ day: "2026-07-01", valueUsd: 100.5, unpriced: false }, { day: "2026-07-02", valueUsd: 110, unpriced: false }]);
});

test("cash flows keep their kind, USD value at the event, coverage and reason codes", async () => {
  const { toCashFlowRows } = await repo();
  const rows = toCashFlowRows([
    { flowKind: "cash_in", tokenAddress: "0xAAbb", amountRaw: "1250", valueUsdAtEvent: "12.5", occurredAt: new Date("2026-11-12T00:00:00Z"), coverageStatus: "unresolved", reasonCodes: ["third_party_transaction"] },
    { flowKind: "unresolved", valueUsdAtEvent: null, occurredAt: new Date("2026-11-12T00:00:00Z"), coverageStatus: "unresolved", reasonCodes: null },
  ]);
  assert.deepEqual(rows, [
    { flowKind: "cash_in", tokenAddress: "0xaabb", amountRaw: "1250", valueUsd: 12.5, occurredAt: new Date("2026-11-12T00:00:00Z"), coverageStatus: "unresolved", reasonCodes: ["third_party_transaction"] },
    { flowKind: "unresolved", tokenAddress: null, amountRaw: null, valueUsd: null, occurredAt: new Date("2026-11-12T00:00:00Z"), coverageStatus: "unresolved", reasonCodes: [] },
  ]);
});

test("rewards are valued at claim and keep the owner and coverage of the read model", async () => {
  const { toRewardValues } = await repo();
  assert.deepEqual(toRewardValues([
    { occurredAt: "2026-07-03T10:00:00.000Z", amountUsd: "4.25", ownerStatus: "manual_deposit", linkedEntityId: "d1", coverageStatus: "full" },
    { occurredAt: "2026-07-04T10:00:00.000Z", amountUsd: null, ownerStatus: "excluded", coverageStatus: "excluded" },
    { occurredAt: "2026-07-05T10:00:00.000Z", amountUsd: "2", ownerStatus: "unresolved", coverageStatus: "partial" },
  ]).map((row) => ({ ...row, occurredAt: row.occurredAt.toISOString() })), [
    { occurredAt: "2026-07-03T10:00:00.000Z", usd: 4.25, ownerStatus: "manual_deposit", coverageState: "full" },
    { occurredAt: "2026-07-04T10:00:00.000Z", usd: null, ownerStatus: "excluded", coverageState: "excluded" },
    { occurredAt: "2026-07-05T10:00:00.000Z", usd: 2, ownerStatus: "unresolved", coverageState: "unresolved" },
  ]);
});

test("a rewards surface that is not published is an unavailable source, not zero rewards", async () => {
  const { readRewardValues } = await repo();
  surfaceRows = null;
  assert.equal(await readRewardValues({ chainId: 8453, walletAddress: "0xabc" }), null);
  surfaceRows = [];
  assert.deepEqual(await readRewardValues({ chainId: 8453, walletAddress: "0xabc" }), []);
});

test("a daily snapshot with an unpriced balance in its metadata is marked unpriced", async () => {
  const { toDailyValues } = await repo();
  const values = toDailyValues([
    { capturedAt: new Date("2026-07-01T00:00:00Z"), totalValueUsd: "100", metadataJson: { snapshotKind: "analysis_engine_daily", dayUtc: "2026-07-01", underlyingTokenBalances: [{ tokenAddress: "0x1", amount: 1, valueUsd: null }] } },
    { capturedAt: new Date("2026-07-02T00:00:00Z"), totalValueUsd: "100", metadataJson: { snapshotKind: "analysis_engine_daily", dayUtc: "2026-07-02", idleTokens: [{ tokenAddress: "0x1", balanceFormatted: 1, valueUsd: null }] } },
    { capturedAt: new Date("2026-07-03T00:00:00Z"), totalValueUsd: "100", metadataJson: { snapshotKind: "analysis_engine_daily", dayUtc: "2026-07-03", idleTokens: [{ tokenAddress: "0x1", balanceFormatted: 1, valueUsd: 5 }] } },
  ]);
  assert.deepEqual(values, [
    { day: "2026-07-01", valueUsd: 100, unpriced: true },
    { day: "2026-07-02", valueUsd: 100, unpriced: true },
    { day: "2026-07-03", valueUsd: 100, unpriced: false },
  ]);
});

test("the reference asset is saved with one atomic upsert on the preference scope index", async () => {
  const { WALLET_RESULT_REFERENCE_KEY, writeReferenceKey } = await repo();
  executed.length = 0;
  await writeReferenceKey({ chainId: 8453, walletAddress: "0xABC", assetKey: "BTC" });
  assert.equal(executed.length, 1);
  const query = new PgDialect().sqlToQuery(executed[0]);
  assert.match(query.sql, /on conflict \(wallet_address, \(coalesce\(chain_id, -1\)\), key\) do update set value_json = excluded\.value_json/i);
  assert.ok(query.params.includes("0xabc"));
  assert.ok(query.params.includes(WALLET_RESULT_REFERENCE_KEY));
});

test("the stored reference asset is the chain-scoped preference of the wallet", async () => {
  const { readStoredReferenceKey, WALLET_RESULT_REFERENCE_KEY } = await repo();
  assert.equal(readStoredReferenceKey([{ key: WALLET_RESULT_REFERENCE_KEY, chainId: 8453, valueJson: { assetKey: "BTC" } }], 8453), "BTC");
  assert.equal(readStoredReferenceKey([{ key: WALLET_RESULT_REFERENCE_KEY, chainId: 10, valueJson: { assetKey: "BTC" } }], 8453), null);
  assert.equal(readStoredReferenceKey([{ key: "defaultOverviewRange", chainId: 8453, valueJson: { assetKey: "BTC" } }], 8453), null);
  assert.equal(readStoredReferenceKey([], 8453), null);
});

test("the stored asset quantities are read from their own surface of the wallet and chain, and none stored is unknown", async () => {
  const { readAssetQuantityHistory } = await repo();
  surfaceRows = null;
  assert.equal(await readAssetQuantityHistory({ chainId: 8453, walletAddress: "0xabc" }), null);
  surfaceRows = [
    { chainId: 8453, asOfDay: "2026-07-05", reasonCodes: [] },
    { chainId: 8453, tokenAddress: "0xAA", symbol: "X", decimals: 6, points: [{ day: "2026-07-01", quantity: 1, walletQuantity: 1, positionQuantity: 0 }], reasonCodes: [] },
  ];
  const history = await readAssetQuantityHistory({ chainId: 8453, walletAddress: "0xabc" });
  assert.deepEqual(history?.tokens.map((token) => [token.tokenAddress, token.points.length]), [["0xaa", 1]]);
  assert.equal(history?.asOfDay, "2026-07-05");
});
