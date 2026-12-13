import assert from "node:assert/strict";
import test from "node:test";

import { mapAeroBreakEvenToViewModel } from "@/features/deposits/aeroBreakEven.mappers";
import type { AeroBreakEvenView, PoolAeroBreakEvenView } from "@/server/deposits/aeroBreakEven";

const translate = (key: string, options?: Record<string, unknown>) => (options ? `${key}${JSON.stringify(options)}` : key);

const block = (overrides: Partial<AeroBreakEvenView> = {}): AeroBreakEvenView => ({
  basis: "realized",
  ilUsd: -1000,
  aeroEarned: { claimed: 1000, pending: null, total: 1000, claimedIsLowerBound: false },
  otherIncomeUsd: 200,
  rewardsUsd: 700,
  differenceVsHoldingUsd: -300,
  breakEvenPriceUsd: 0.8,
  currentAeroPriceUsd: 0.6,
  marginPct: -0.25,
  status: "not_covered",
  reasonCodes: [],
  ...overrides,
});

const value = (viewModel: ReturnType<typeof mapAeroBreakEvenToViewModel>, key: string) => viewModel?.items.find((item) => item.key === key)?.value;

test("the break-even shows next to the current price, with its status and margin", () => {
  const viewModel = mapAeroBreakEvenToViewModel({ block: block(), ns: "deposits", locale: "en-US", translate });
  assert.ok(viewModel);
  assert.equal(value(viewModel, "breakEvenPrice"), "$0.8000");
  assert.equal(value(viewModel, "currentAeroPrice"), "$0.6000");
  assert.equal(value(viewModel, "margin"), "-25%");
  assert.equal(viewModel.statusLabel, "deposits:aeroBreakEven.status.not_covered");
  assert.equal(viewModel.statusTone, "danger");
});

test("a closed deposit is labeled realized and says the price is a reference, not advice", () => {
  const viewModel = mapAeroBreakEvenToViewModel({ block: block(), ns: "deposits", locale: "en-US", translate });
  assert.equal(viewModel?.basisLabel, "deposits:aeroBreakEven.basis.realized");
  assert.ok(viewModel?.notes.includes("deposits:aeroBreakEven.notes.realizedReference"));
  assert.ok(viewModel?.notes.includes("deposits:aeroBreakEven.notes.allAeroAtCurrentPrice"));
});

test("an open deposit is labeled at current price", () => {
  const viewModel = mapAeroBreakEvenToViewModel({ block: block({ basis: "current" }), ns: "deposits", locale: "en-US", translate });
  assert.equal(viewModel?.basisLabel, "deposits:aeroBreakEven.basis.current");
  assert.ok(!viewModel?.notes.includes("deposits:aeroBreakEven.notes.realizedReference"));
});

test("rewards, impermanent loss and their sum are shown together as the difference vs holding", () => {
  const viewModel = mapAeroBreakEvenToViewModel({ block: block(), ns: "deposits", locale: "en-US", translate });
  assert.equal(value(viewModel, "rewards"), "+$700.00");
  assert.equal(value(viewModel, "impermanentLoss"), "-$1,000.00");
  assert.equal(value(viewModel, "differenceVsHolding"), "-$300.00");
});

test("covered by other income shows no break-even price", () => {
  const viewModel = mapAeroBreakEvenToViewModel({
    block: block({ status: "covered_by_other_income", breakEvenPriceUsd: null, marginPct: null, ilUsd: 100 }),
    ns: "deposits", locale: "en-US", translate,
  });
  assert.equal(value(viewModel, "breakEvenPrice"), "deposits:aeroBreakEven.anyPrice");
  assert.equal(value(viewModel, "margin"), "—");
});

test("an unavailable block shows its reasons and the claimed AERO only as a partial lower bound", () => {
  const viewModel = mapAeroBreakEvenToViewModel({
    block: block({
      status: "unavailable", breakEvenPriceUsd: null, marginPct: null, basis: "current",
      aeroEarned: { claimed: 1000, pending: null, total: null, claimedIsLowerBound: true },
      reasonCodes: ["earned_shared_across_gauge_positions"],
    }),
    ns: "deposits", locale: "en-US", translate,
  });
  assert.equal(viewModel?.statusTone, "warning");
  assert.equal(value(viewModel, "aeroEarned"), "deposits:aeroBreakEven.lowerBound{\"amount\":\"1,000\"}");
  assert.deepEqual(viewModel?.reasons, ["coverage:reasons.earned_shared_across_gauge_positions"]);
});

test("a pool block counts the deposits it includes and leaves out", () => {
  const pool: PoolAeroBreakEvenView = { ...block({ status: "unavailable", breakEvenPriceUsd: null }), includedCount: 2, excludedCount: 1 };
  const viewModel = mapAeroBreakEvenToViewModel({ block: pool, ns: "pools", locale: "en-US", translate });
  assert.equal(value(viewModel, "deposits"), "pools:aeroBreakEven.depositCounts{\"included\":2,\"excluded\":1}");
  assert.equal(viewModel?.title, "pools:aeroBreakEven.title");
});

test("no block, no panel", () => {
  assert.equal(mapAeroBreakEvenToViewModel({ block: undefined, ns: "deposits", locale: "en-US", translate }), null);
  assert.equal(mapAeroBreakEvenToViewModel({ block: null, ns: "pools", locale: "en-US", translate }), null);
});
