import assert from "node:assert/strict";
import test from "node:test";

import { mapAssetBreakEvenToViewModel, mapCapitalBreakEvenToViewModel } from "@/features/deposits/positionBreakEven.mappers";
import type { AssetBreakEvenView, CapitalBreakEvenView } from "@/server/deposits/positionBreakEven";

const translate = (key: string, options?: Record<string, unknown>) => (options ? `${key}${JSON.stringify(options)}` : key);
const value = (viewModel: { items: Array<{ key: string; value: string }> } | null, key: string) => viewModel?.items.find((item) => item.key === key)?.value;

const asset = (overrides: Partial<AssetBreakEvenView> = {}): AssetBreakEvenView => ({
  volatileAddress: "0xv", volatileSymbol: "cbBTC", breakEvenPriceUsd: 1_000, currentPriceUsd: 1_200, differenceAtCurrentUsd: 500, marginPct: 0.2,
  direction: "ahead_above", status: "ahead", reasonCodes: [], components: null, ...overrides,
});
const capital = (overrides: Partial<CapitalBreakEvenView> = {}): CapitalBreakEvenView => ({
  basis: "realized", volatileAddress: "0xv", volatileSymbol: "cbBTC", entryUsd: 10_000, rewardsUsd: 650, breakEvenPriceUsd: 1_837.5, currentPriceUsd: 1_500,
  moveNeededPct: 0.225, resultUsd: -1_350, status: "not_covered", reasonCodes: [], ...overrides,
});

test("asset break-even shows the price next to the current price, the margin and the difference at today's price", () => {
  const model = mapAssetBreakEvenToViewModel({ block: asset(), ns: "deposits", locale: "en-US", translate });
  assert.equal(model?.statusLabel, "deposits:positionBreakEven.asset.status.ahead");
  assert.equal(model?.statusTone, "success");
  assert.equal(value(model, "breakEvenPrice"), "$1,000.0000");
  assert.equal(value(model, "currentPrice"), "$1,200.0000");
  assert.equal(value(model, "margin"), "+20%");
  assert.equal(value(model, "differenceAtCurrent"), "+$500.00");
  assert.equal(value(model, "direction"), "deposits:positionBreakEven.asset.direction.ahead_above");
  // It is a forward comparison and leaves the accounting loss alone.
  assert.ok(model?.notes.includes("deposits:positionBreakEven.asset.notes.forward"));
});

test("asset break-even with no price dependence or no reachable price shows no price", () => {
  const flat = mapAssetBreakEvenToViewModel({ block: asset({ status: "not_price_dependent", breakEvenPriceUsd: null, direction: null, marginPct: null }), ns: "deposits", locale: "en-US", translate });
  assert.equal(value(flat, "breakEvenPrice"), "—");
  assert.equal(flat?.statusTone, "neutral");
  const none = mapAssetBreakEvenToViewModel({ block: asset({ status: "unreachable", breakEvenPriceUsd: null, direction: null, marginPct: null }), ns: "deposits", locale: "en-US", translate });
  assert.equal(none?.statusTone, "warning");
});

test("an unavailable block keeps its reasons and no figure", () => {
  const model = mapAssetBreakEvenToViewModel({ block: asset({ status: "unavailable", breakEvenPriceUsd: null, currentPriceUsd: null, differenceAtCurrentUsd: null, marginPct: null, direction: null, reasonCodes: ["il_unavailable_multiple_exits"] }), ns: "deposits", locale: "en-US", translate });
  assert.equal(model?.statusTone, "warning");
  assert.deepEqual(model?.reasons, ["coverage:reasons.il_unavailable_multiple_exits"]);
  assert.equal(value(model, "breakEvenPrice"), "—");
  assert.equal(mapAssetBreakEvenToViewModel({ block: null, ns: "deposits", locale: "en-US", translate }), null);
});

test("capital break-even shows the price, the move needed and the capital against the position plus rewards", () => {
  const model = mapCapitalBreakEvenToViewModel({ block: capital(), ns: "deposits", locale: "en-US", translate });
  assert.equal(model?.basisLabel, "deposits:positionBreakEven.capital.basis.realized");
  assert.equal(model?.statusTone, "danger");
  assert.equal(value(model, "breakEvenPrice"), "$1,837.5000");
  assert.equal(value(model, "moveNeeded"), "+22.5%");
  assert.equal(value(model, "entry"), "$10,000.00");
  assert.equal(value(model, "rewards"), "$650.00");
  assert.equal(value(model, "result"), "-$1,350.00");
});

test("capital break-even says when no price matters or none solves it", () => {
  const flat = mapCapitalBreakEvenToViewModel({ block: capital({ status: "not_price_dependent", breakEvenPriceUsd: null, moveNeededPct: null, resultUsd: -300 }), ns: "deposits", locale: "en-US", translate });
  assert.equal(value(flat, "breakEvenPrice"), "—");
  assert.equal(value(flat, "result"), "-$300.00");
  const anyPrice = mapCapitalBreakEvenToViewModel({ block: capital({ status: "covered_at_any_price", breakEvenPriceUsd: null, moveNeededPct: null }), ns: "deposits", locale: "en-US", translate });
  assert.equal(value(anyPrice, "breakEvenPrice"), "deposits:positionBreakEven.anyPrice");
  assert.equal(anyPrice?.statusTone, "success");
  const open = mapCapitalBreakEvenToViewModel({ block: capital({ basis: "current" }), ns: "deposits", locale: "en-US", translate });
  assert.equal(open?.basisLabel, "deposits:positionBreakEven.capital.basis.current");
});
