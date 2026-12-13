import assert from "node:assert/strict";
import test from "node:test";

import type { CapitalBreakEvenView } from "@/server/overview/capitalBreakEven";

import { mapCapitalBreakEvenToViewModel } from "./capitalBreakEven.mappers";

const translate = (key: string, options?: Record<string, unknown>) => (options ? `${key}${JSON.stringify(options)}` : key);
const value = (model: { items: Array<{ key: string; value: string }> }, key: string) => model.items.find((item) => item.key === key)?.value;

const view = (overrides: Partial<CapitalBreakEvenView> = {}): CapitalBreakEvenView => ({
  chainId: 8453,
  netCapitalUsd: 10_000,
  walletValueUsd: 9_000,
  resultUsd: -1_000,
  rows: [{
    assetKey: "BTC", label: "BTC", quantity: 0.1, valueUsd: 7_000, currentPriceUsd: 70_000, breakEvenPriceUsd: 80_000, moveNeededPct: 1 / 7,
    status: "not_covered", reasonCodes: ["cbbtc_as_btc_assumption"], lockedAero: null,
  }, {
    assetKey: "AERO", label: "AERO", quantity: 500, valueUsd: 500, currentPriceUsd: 1, breakEvenPriceUsd: 3, moveNeededPct: 2,
    status: "not_covered", reasonCodes: ["capital_locked_aero_at_current_price"], lockedAero: { quantity: 200, usd: 200 },
  }],
  coverage: { state: "full", reasonCodes: [] },
  pendingUsd: 0,
  withoutPending: null,
  ...overrides,
});

test("each volatile asset shows its break-even price next to the current price and the move needed", () => {
  const model = mapCapitalBreakEvenToViewModel({ view: view(), locale: "en-US", translate })!;
  assert.equal(model.summary.length, 3);
  assert.equal(model.summary.find((item) => item.key === "netCapital")?.value, "$10,000.00");
  assert.equal(model.summary.find((item) => item.key === "walletValue")?.value, "$9,000.00");
  assert.equal(model.summary.find((item) => item.key === "result")?.value, "-$1,000.00");
  const btc = model.assets[0];
  assert.equal(value(btc, "breakEvenPrice"), "$80,000.0000");
  assert.equal(value(btc, "currentPrice"), "$70,000.0000");
  assert.equal(value(btc, "moveNeeded"), "+14.29%");
  assert.equal(btc.statusLabel, "overview:capitalBreakEven.status.not_covered");
  assert.equal(btc.statusTone, "danger");
});

test("the AERO row says its locked AERO counts at the current price", () => {
  const model = mapCapitalBreakEvenToViewModel({ view: view(), locale: "en-US", translate })!;
  const aero = model.assets[1];
  assert.ok(value(aero, "lockedAero")?.includes("200"));
  assert.ok(aero.reasons.includes("coverage:reasons.capital_locked_aero_at_current_price"));
});

test("a partial figure is marked partial with its reasons; no price shows a dash, never a number", () => {
  const model = mapCapitalBreakEvenToViewModel({
    view: view({
      coverage: { state: "partial", reasonCodes: ["capital_net_capital_bridge_legs"] },
      rows: [{ assetKey: "ETH", label: "ETH", quantity: 1, valueUsd: 3000, currentPriceUsd: null, breakEvenPriceUsd: null, moveNeededPct: null, status: "unavailable", reasonCodes: ["capital_asset_price_unavailable"], lockedAero: null }],
    }),
    locale: "en-US",
    translate,
  })!;
  assert.equal(model.partialLabel, "overview:capitalBreakEven.partial");
  assert.deepEqual(model.reasons, ["coverage:reasons.capital_net_capital_bridge_legs"]);
  assert.equal(value(model.assets[0], "breakEvenPrice"), "—");
  assert.equal(model.assets[0].statusTone, "warning");
});

test("an unavailable figure shows its reasons and no net capital or wallet value", () => {
  const model = mapCapitalBreakEvenToViewModel({
    view: view({ netCapitalUsd: null, walletValueUsd: null, resultUsd: null, rows: [], coverage: { state: "unavailable", reasonCodes: ["capital_net_capital_not_analyzed"] } }),
    locale: "en-US",
    translate,
  })!;
  assert.equal(model.summary.find((item) => item.key === "netCapital")?.value, "—");
  assert.equal(model.statusLabel, "overview:capitalBreakEven.coverage.unavailable");
  assert.deepEqual(model.assets, []);
});

test("no figure at all renders nothing", () => {
  assert.equal(mapCapitalBreakEvenToViewModel({ view: null, locale: "en-US", translate }), null);
});

test("with unclaimed rewards the summary and each asset show the figure with and without them", () => {
  const model = mapCapitalBreakEvenToViewModel({
    view: view({
      pendingUsd: 500,
      withoutPending: { walletValueUsd: 8_500, resultUsd: -1_500, rows: [{ assetKey: "BTC", breakEvenPriceUsd: 85_000, moveNeededPct: 0.2, status: "not_covered" }] },
    }),
    locale: "en-US",
    translate,
  })!;
  assert.equal(model.summary.find((item) => item.key === "pending")?.value, "$500.00");
  assert.equal(model.summary.find((item) => item.key === "resultWithoutPending")?.value, "-$1,500.00");
  assert.equal(value(model.assets[0], "breakEvenPriceWithoutPending"), "$85,000.0000");
  assert.equal(value(model.assets[1], "breakEvenPriceWithoutPending"), "—", "no AERO is held without the unclaimed rewards");
});

test("with nothing unclaimed no breakdown line appears", () => {
  const model = mapCapitalBreakEvenToViewModel({ view: view(), locale: "en-US", translate })!;
  assert.equal(model.summary.some((item) => item.key === "pending" || item.key === "resultWithoutPending"), false);
  assert.equal(value(model.assets[0], "breakEvenPriceWithoutPending"), undefined);
});
