import assert from "node:assert/strict";
import test from "node:test";

import { formatDateTime } from "@/i18n/formatters";
import type { WalletResultResponse } from "@/server/overview/wallet-result/wallet-result.service";

import { mapWalletResultCard, mapWalletResultDetail } from "./walletResult.mappers";

const translate = (key: string, options?: Record<string, unknown>) => (options ? `${key}${JSON.stringify(options)}` : key);
const full = { state: "full" as const, reasonCodes: [] };

const response = (overrides: Partial<WalletResultResponse> = {}): WalletResultResponse => ({
  chainId: 8453,
  range: "30d",
  reference: { key: "BTC", source: "stored", reasonCodes: [], label: "BTC", assumptionCodes: ["cbbtc_as_btc_assumption"], options: [
    { key: "USD", label: "USD", assumptionCodes: [] },
    { key: "BTC", label: "BTC", assumptionCodes: ["cbbtc_as_btc_assumption"] },
  ] },
  quantities: {
    asOf: "2026-12-08T12:00:00.000Z",
    assets: [{
      assetKey: "BTC", label: "BTC", quantity: 1.5, valueUsd: 135_000, assumptionCodes: ["cbbtc_as_btc_assumption"], tokens: [], change: "down",
      history: {
        points: [{ day: "2026-12-07", quantity: 2 }, { day: "2026-12-08", quantity: 1.75 }], startQuantity: 2, endQuantity: 1.75,
        coverage: { state: "partial", reasonCodes: ["asset_quantity_position_basis"] },
      },
    }],
    coverage: full,
    historyAsOfDay: "2026-12-08",
    history: { coverage: { state: "partial", reasonCodes: ["asset_quantity_position_basis"] } },
  },
  holdings: { today: { day: "2026-12-08", valueUsd: 12_000, units: 0.125 }, points: [{ day: "2026-12-07", valueUsd: 11_000, units: null }, { day: "2026-12-08", valueUsd: 12_000, units: 0.125 }], coverage: { state: "partial", reasonCodes: ["wallet_result_reference_price_missing"] } },
  monthly: {
    rows: [
      { month: "2026-11", rewardsUsd: 500, rewardsUnits: 0.005, excludedRewardsUsd: 0, unresolvedRewardsUsd: 0, withdrawalsUsd: 1_000, withdrawalsUnits: 0.01, capitalWithdrawal: true, coverage: full },
      { month: "2026-12", rewardsUsd: null, rewardsUnits: null, excludedRewardsUsd: 40, unresolvedRewardsUsd: 30, withdrawalsUsd: 0, withdrawalsUnits: 0, capitalWithdrawal: false, coverage: { state: "partial", reasonCodes: ["wallet_result_reference_price_missing"] } },
    ],
    capitalWithdrawalInRange: true,
    coverage: full,
  },
  strategyResult: {
    startDay: "2026-11-10", endDay: "2026-12-08", startUnits: 0.1, endUnits: 0.125, contributedUnits: 0.02, unsignedContributedUnits: 0.02,
    withdrawnUnits: 0.01, resultUnits: 0.015, startUsd: 10_000, endUsd: 12_000, contributedUsd: 2_000, withdrawnUsd: 1_000,
    coverage: { state: "partial", reasonCodes: ["wallet_result_contribution_unsigned"] },
  },
  shadow: { walletValueUsd: 12_000, walletUnits: 0.125, shadowValueUsd: 11_000, shadowUnits: 0.1, differenceUsd: 1_000, differenceUnits: 0.025, coverage: { state: "partial", reasonCodes: ["asset_quantity_position_basis"] } },
  aeroSellPrice: { breakEvenPriceUsd: 0.84, currentAeroPriceUsd: 0.6, coverage: full },
  ...overrides,
});

const item = (items: Array<{ key: string; value: string }>, key: string) => items.find((entry) => entry.key === key)?.value;

test("FR-009 card: wallet today in the reference asset, strategy result, AERO sell price and the capital withdrawal mark", () => {
  const card = mapWalletResultCard({ response: response(), locale: "en-US", translate });
  assert.equal(card?.title, "overview:walletResult.title");
  assert.equal(item(card!.items, "today"), "0.125 BTC");
  assert.equal(item(card!.items, "strategyResult"), "+0.015 BTC");
  assert.equal(item(card!.items, "aeroSellPrice"), "$0.8400");
  assert.equal(item(card!.items, "currentAeroPrice"), "$0.6000");
  assert.equal(card?.capitalWithdrawalLabel, "overview:walletResult.capitalWithdrawal");
  assert.deepEqual(card?.notes, ["overview:walletResult.assumptions.cbbtc_as_btc_assumption"]);
  assert.deepEqual(card?.reasons, ["coverage:reasons.wallet_result_contribution_unsigned"]);
  assert.equal(card?.detailHref, "/overview/wallet-result?range=30d");
  assert.equal(card?.aeroSellPriceLabel, "overview:walletResult.labels.aeroSellPrice");
});

test("FR-009 card: USD figures read as money and a missing figure is a dash, never a zero", () => {
  const card = mapWalletResultCard({
    response: response({
      reference: { key: "USD", source: "default", reasonCodes: ["stablecoin_list_unconfigured"], label: "USD", assumptionCodes: [], options: [] },
      holdings: { today: { day: "2026-12-08", valueUsd: 12_000, units: 12_000 }, points: [], coverage: full },
      strategyResult: { ...response().strategyResult, resultUnits: null, coverage: { state: "unavailable", reasonCodes: ["wallet_result_flow_value_missing"] } },
      monthly: { rows: [], capitalWithdrawalInRange: false, coverage: full },
    }),
    locale: "en-US",
    translate,
  });
  assert.equal(item(card!.items, "today"), "$12,000.00");
  assert.equal(item(card!.items, "strategyResult"), "—");
  assert.equal(card?.capitalWithdrawalLabel, null);
  assert.deepEqual(card?.reasons, ["coverage:reasons.stablecoin_list_unconfigured", "coverage:reasons.wallet_result_flow_value_missing"]);
});

test("FR-001 to FR-005 detail: quantities, daily series, monthly table, unit breakdown and shadow comparison", () => {
  const detail = mapWalletResultDetail({ response: response(), locale: "en-US", translate });
  assert.deepEqual(detail.quantities.rows, [{
    key: "BTC", label: "BTC", quantity: "1.5", valueUsd: "$135,000.00", change: "overview:walletResult.change.down",
    note: "overview:walletResult.assumptions.cbbtc_as_btc_assumption", start: "2", end: "1.75",
    series: [{ day: "2026-12-07", quantity: 2 }, { day: "2026-12-08", quantity: 1.75 }],
    reasons: ["coverage:reasons.asset_quantity_position_basis"],
  }]);
  assert.deepEqual(detail.quantities.reasons, ["coverage:reasons.asset_quantity_position_basis"]);
  assert.equal(detail.quantities.historyAsOf, `overview:walletResult.historyAsOf${JSON.stringify({ date: "2026-12-08" })}`);
  assert.deepEqual(detail.series.points, [{ day: "2026-12-07", units: null }, { day: "2026-12-08", units: 0.125 }]);
  assert.deepEqual(detail.monthly.rows[0], {
    month: "2026-11", rewardsUsd: "$500.00", rewardsUnits: "0.005 BTC", withdrawalsUsd: "$1,000.00", withdrawalsUnits: "0.01 BTC",
    mark: "overview:walletResult.capitalWithdrawal", notes: [], reasons: [],
  });
  assert.equal(detail.monthly.rows[1].rewardsUsd, "—");
  assert.equal(detail.monthly.rows[1].rewardsUnits, "—");
  assert.deepEqual(detail.monthly.rows[1].notes, [
    "overview:walletResult.excludedRewards{\"usd\":\"$40.00\"}",
    "overview:walletResult.unresolvedRewards{\"usd\":\"$30.00\"}",
  ]);
  assert.equal(detail.quantities.asOf, `overview:walletResult.asOf${JSON.stringify({ date: formatDateTime("2026-12-08T12:00:00.000Z", "en-US") })}`);
  assert.equal(detail.monthly.rows[1].mark, null);
  assert.equal(item(detail.breakdown.items, "start"), "0.1 BTC");
  assert.equal(item(detail.breakdown.items, "unsignedContributed"), "0.02 BTC");
  assert.equal(item(detail.breakdown.items, "result"), "+0.015 BTC");
  assert.equal(item(detail.shadow.items, "shadowValue"), "0.1 BTC");
  assert.equal(item(detail.shadow.items, "difference"), "+0.025 BTC");
  assert.equal(item(detail.shadow.items, "differenceUsd"), "+$1,000.00");
  assert.deepEqual(detail.shadow.reasons, ["coverage:reasons.asset_quantity_position_basis"]);
  assert.deepEqual(detail.referenceOptions, [{ key: "USD", label: "USD" }, { key: "BTC", label: "BTC" }]);
  assert.equal(detail.selectedReference, "BTC");
});

test("FR-001: an asset without stored history shows dashes and no series, never a zero", () => {
  const base = response();
  const detail = mapWalletResultDetail({
    response: response({ quantities: { ...base.quantities, assets: [{ ...base.quantities.assets[0], change: null, history: null }], historyAsOfDay: null, history: { coverage: { state: "unavailable", reasonCodes: ["asset_quantity_history_missing"] } } } }),
    locale: "en-US", translate,
  });
  assert.deepEqual([detail.quantities.rows[0].start, detail.quantities.rows[0].end, detail.quantities.rows[0].change, detail.quantities.rows[0].series], ["—", "—", "—", []]);
  assert.equal(detail.quantities.historyAsOf, null);
  assert.deepEqual(detail.quantities.reasons, ["coverage:reasons.asset_quantity_history_missing"]);
});
