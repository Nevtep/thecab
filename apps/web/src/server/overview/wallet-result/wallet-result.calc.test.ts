import assert from "node:assert/strict";
import test from "node:test";

import {
  buildMonthlyRewardsVsWithdrawals,
  buildStrategyResult,
  buildUnitSeries,
  chooseReferenceAsset,
  dailyPriceIndex,
  flowReasonCodes,
  type CashFlowRow,
  type ReferenceUnit,
} from "./wallet-result.calc";

const at = (iso: string) => new Date(iso);
const flow = (input: Partial<CashFlowRow> & Pick<CashFlowRow, "flowKind" | "occurredAt">): CashFlowRow => ({
  valueUsd: null, coverageStatus: "full", reasonCodes: [], ...input,
});
const btc = (prices: Record<string, number>): ReferenceUnit => ({ key: "BTC", priceByDay: new Map(Object.entries(prices)) });
const usd: ReferenceUnit = { key: "USD", priceByDay: null };

test("the daily price index keeps the last stored price of each UTC day", () => {
  const index = dailyPriceIndex([
    { pricedAt: at("2026-07-01T00:00:00Z"), priceUsd: "100" },
    { pricedAt: at("2026-07-01T18:00:00Z"), priceUsd: "110" },
    { pricedAt: at("2026-07-02T00:00:00Z"), priceUsd: "120" },
  ]);
  assert.deepEqual([...index.entries()], [["2026-07-01", 110], ["2026-07-02", 120]]);
});

test("FR-002: the wallet value is shown in units of the reference asset, day by day", () => {
  const series = buildUnitSeries([{ day: "2026-07-01", valueUsd: 1000 }, { day: "2026-07-02", valueUsd: 1200 }], btc({ "2026-07-01": 100, "2026-07-02": 100 }));
  assert.deepEqual(series.points.map((point) => point.units), [10, 12]);
  assert.deepEqual(series.today, { day: "2026-07-02", valueUsd: 1200, units: 12 });
  assert.deepEqual(series.coverage, { state: "full", reasonCodes: [] });
});

test("FR-007: a day without a stored reference price is unavailable, never estimated", () => {
  const series = buildUnitSeries([{ day: "2026-07-01", valueUsd: 1000 }, { day: "2026-07-02", valueUsd: 1200 }], btc({ "2026-07-01": 100 }));
  assert.deepEqual(series.points.map((point) => point.units), [10, null]);
  assert.equal(series.today?.units, null);
  assert.deepEqual(series.coverage, { state: "partial", reasonCodes: ["wallet_result_reference_price_missing"] });
});

test("FR-002: without daily history the series is unavailable with its reason", () => {
  const series = buildUnitSeries([], usd);
  assert.equal(series.today, null);
  assert.deepEqual(series.coverage, { state: "unavailable", reasonCodes: ["wallet_result_daily_history_missing"] });
});

test("FR-007: unsigned contributions, unresolved flows and pending bridges are flagged", () => {
  assert.deepEqual(flowReasonCodes([
    flow({ flowKind: "cash_in", occurredAt: at("2026-11-12T10:00:00Z"), coverageStatus: "unresolved", reasonCodes: ["third_party_transaction"] }),
    flow({ flowKind: "unresolved", occurredAt: at("2026-11-12T09:00:00Z"), coverageStatus: "unresolved" }),
    flow({ flowKind: "bridge_out", occurredAt: at("2026-11-12T09:00:00Z"), coverageStatus: "partial", reasonCodes: ["bridge_delivery_pending"] }),
    flow({ flowKind: "swap_in", occurredAt: at("2026-11-12T09:00:00Z") }),
    flow({ flowKind: "cash_out", occurredAt: at("2026-11-12T09:00:00Z") }),
  ]), ["wallet_result_bridge_pending", "wallet_result_contribution_unsigned", "wallet_result_unresolved_cash_flow"]);
  assert.deepEqual(flowReasonCodes([flow({ flowKind: "bridge_in", occurredAt: at("2026-11-12T09:00:00Z") })]), []);
});

test("FR-003: each month sums rewards and withdrawals in USD and units, and marks capital withdrawals", () => {
  const rows = buildMonthlyRewardsVsWithdrawals({
    months: ["2026-07", "2026-08"],
    rewards: [
      { occurredAt: at("2026-07-03T00:00:00Z"), usd: 300 },
      { occurredAt: at("2026-08-03T00:00:00Z"), usd: 100 },
    ],
    flows: [
      flow({ flowKind: "cash_out", occurredAt: at("2026-07-05T00:00:00Z"), valueUsd: 200 }),
      flow({ flowKind: "cash_out", occurredAt: at("2026-08-05T00:00:00Z"), valueUsd: 400 }),
      flow({ flowKind: "cash_in", occurredAt: at("2026-08-06T00:00:00Z"), valueUsd: 999 }),
    ],
    reference: btc({ "2026-07-03": 100, "2026-07-05": 100, "2026-08-03": 50, "2026-08-05": 50 }),
  });
  assert.deepEqual(rows, [
    { month: "2026-07", rewardsUsd: 300, rewardsUnits: 3, withdrawalsUsd: 200, withdrawalsUnits: 2, capitalWithdrawal: false, coverage: { state: "full", reasonCodes: [] } },
    { month: "2026-08", rewardsUsd: 100, rewardsUnits: 2, withdrawalsUsd: 400, withdrawalsUnits: 8, capitalWithdrawal: true, coverage: { state: "full", reasonCodes: [] } },
  ]);
});

test("FR-003: unpriced rewards, missing reference prices and unresolved flows make the month partial", () => {
  const [row] = buildMonthlyRewardsVsWithdrawals({
    months: ["2026-11"],
    rewards: [{ occurredAt: at("2026-11-01T00:00:00Z"), usd: 50 }, { occurredAt: at("2026-11-02T00:00:00Z"), usd: null }],
    flows: [
      flow({ flowKind: "cash_out", occurredAt: at("2026-11-03T00:00:00Z"), valueUsd: 80 }),
      flow({ flowKind: "unresolved", occurredAt: at("2026-11-12T00:00:00Z"), coverageStatus: "unresolved" }),
    ],
    reference: btc({ "2026-11-01": 10 }),
  });
  assert.equal(row.rewardsUsd, 50);
  assert.equal(row.rewardsUnits, 5);
  assert.equal(row.withdrawalsUnits, null);
  // The unpriced reward could cover the withdrawal, so the mark is not asserted.
  assert.equal(row.capitalWithdrawal, null);
  assert.deepEqual(row.coverage, {
    state: "partial",
    reasonCodes: ["wallet_result_reference_price_missing", "wallet_result_reward_value_missing", "wallet_result_unresolved_cash_flow"],
  });
});

test("FR-004: the strategy result is end + withdrawn − contributed − start, each flow at its own date", () => {
  const result = buildStrategyResult({
    values: [{ day: "2026-07-09", valueUsd: 10_000 }, { day: "2026-09-01", valueUsd: 9_000 }, { day: "2026-12-08", valueUsd: 6_000 }],
    flows: [
      // On the start day: already inside the start value.
      flow({ flowKind: "cash_in", occurredAt: at("2026-07-09T12:00:00Z"), valueUsd: 5_000 }),
      flow({ flowKind: "cash_out", occurredAt: at("2026-08-01T12:00:00Z"), valueUsd: 1_000 }),
      flow({ flowKind: "cash_in", occurredAt: at("2026-10-01T12:00:00Z"), valueUsd: 500 }),
      flow({ flowKind: "swap_in", occurredAt: at("2026-10-01T12:00:00Z"), valueUsd: 7_777 }),
    ],
    reference: btc({ "2026-07-09": 100, "2026-08-01": 50, "2026-10-01": 50, "2026-12-08": 40 }),
  });
  assert.deepEqual(result, {
    startDay: "2026-07-09",
    endDay: "2026-12-08",
    startUnits: 100,
    endUnits: 150,
    contributedUnits: 10,
    unsignedContributedUnits: 0,
    withdrawnUnits: 20,
    resultUnits: 60,
    startUsd: 10_000,
    endUsd: 6_000,
    contributedUsd: 500,
    withdrawnUsd: 1_000,
    coverage: { state: "full", reasonCodes: [] },
  });
});

test("FR-004 and FR-007: an unsigned contribution is counted visibly and the result is partial", () => {
  const result = buildStrategyResult({
    values: [{ day: "2026-11-01", valueUsd: 100 }, { day: "2026-11-30", valueUsd: 200 }],
    flows: [flow({ flowKind: "cash_in", occurredAt: at("2026-11-12T00:00:00Z"), valueUsd: 100, coverageStatus: "unresolved", reasonCodes: ["third_party_transaction"] })],
    reference: usd,
  });
  assert.equal(result.contributedUnits, 100);
  assert.equal(result.unsignedContributedUnits, 100);
  assert.equal(result.resultUnits, 0);
  assert.deepEqual(result.coverage, { state: "partial", reasonCodes: ["wallet_result_contribution_unsigned"] });
});

test("FR-004: a missing price or flow value leaves the result unavailable", () => {
  const missingPrice = buildStrategyResult({
    values: [{ day: "2026-11-01", valueUsd: 100 }, { day: "2026-11-30", valueUsd: 200 }],
    flows: [flow({ flowKind: "cash_out", occurredAt: at("2026-11-12T00:00:00Z"), valueUsd: 10 })],
    reference: btc({ "2026-11-01": 1, "2026-11-30": 1 }),
  });
  assert.equal(missingPrice.resultUnits, null);
  assert.equal(missingPrice.withdrawnUnits, null);
  assert.equal(missingPrice.startUnits, 100);
  assert.deepEqual(missingPrice.coverage, { state: "unavailable", reasonCodes: ["wallet_result_reference_price_missing"] });

  const missingValue = buildStrategyResult({
    values: [{ day: "2026-11-01", valueUsd: 100 }, { day: "2026-11-30", valueUsd: 200 }],
    flows: [flow({ flowKind: "cash_in", occurredAt: at("2026-11-12T00:00:00Z"), valueUsd: null })],
    reference: usd,
  });
  assert.equal(missingValue.resultUnits, null);
  assert.deepEqual(missingValue.coverage, { state: "unavailable", reasonCodes: ["wallet_result_flow_value_missing"] });

  const empty = buildStrategyResult({ values: [], flows: [], reference: usd });
  assert.equal(empty.resultUnits, null);
  assert.deepEqual(empty.coverage, { state: "unavailable", reasonCodes: ["wallet_result_daily_history_missing"] });
});

test("reference asset: the stored choice wins when it can be priced", () => {
  assert.deepEqual(
    chooseReferenceAsset({ storedKey: "BTC", priceable: (key) => key === "BTC", assets: [], stablecoinAssetKeys: null }),
    { key: "BTC", source: "stored", reasonCodes: [] },
  );
});

test("reference asset: without a stablecoin list the default rule cannot run and USD is used", () => {
  assert.deepEqual(
    chooseReferenceAsset({ storedKey: "token:gone", priceable: () => false, assets: [{ assetKey: "BTC", valueUsd: 10 }], stablecoinAssetKeys: null }),
    { key: "USD", source: "default", reasonCodes: ["stablecoin_list_unconfigured"] },
  );
});

test("reference asset: with a stablecoin list the default is the largest volatile asset", () => {
  const assets = [
    { assetKey: "token:usdc", valueUsd: 900 },
    { assetKey: "ETH", valueUsd: 300 },
    { assetKey: "BTC", valueUsd: 500 },
    { assetKey: "token:unpriced", valueUsd: null },
  ];
  assert.deepEqual(
    chooseReferenceAsset({ storedKey: null, priceable: () => true, assets, stablecoinAssetKeys: new Set(["token:usdc"]) }),
    { key: "BTC", source: "default", reasonCodes: [] },
  );
  assert.deepEqual(
    chooseReferenceAsset({ storedKey: null, priceable: () => true, assets: [{ assetKey: "token:usdc", valueUsd: 1 }], stablecoinAssetKeys: new Set(["token:usdc"]) }),
    { key: "USD", source: "default", reasonCodes: [] },
  );
});
