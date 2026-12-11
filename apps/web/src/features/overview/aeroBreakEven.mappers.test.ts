import assert from "node:assert/strict";
import test from "node:test";

import { mapPortfolioAeroBreakEvenToViewModel } from "@/features/overview/aeroBreakEven.mappers";
import type { PortfolioAeroBreakEvenView } from "@/server/deposits/aeroBreakEven";

const translate = (key: string, options?: Record<string, unknown>) => (options ? `${key}${JSON.stringify(options)}` : key);

const view = (overrides: Partial<PortfolioAeroBreakEvenView> = {}): PortfolioAeroBreakEvenView => ({
  status: "covered",
  coverage: "full",
  reasonCodes: [],
  includedCount: 2,
  excludedCount: 0,
  ilUsd: -1400,
  otherIncomeUsd: 200,
  rewardsUsd: 1500,
  differenceVsHoldingUsd: 100,
  aeroEarnedTotal: 2000,
  averageBreakEvenPriceUsd: 0.6,
  earned: { claimedAero: 2000, heldAero: 1000, heldLegacyAero: 0, soldAero: 1000, soldProceedsUsd: 500, unpricedSoldAero: 0, lockedAero: 0, sentAero: 0, bridgedAero: 0, unclassifiedAero: 0, reasonCodes: [] },
  pendingAero: 0,
  remainingToCoverUsd: 700,
  uncoveredUsd: null,
  breakEvenPriceUsd: 0.7,
  currentAeroPriceUsd: 1,
  marginPct: 0.4286,
  ...overrides,
});

const value = (viewModel: ReturnType<typeof mapPortfolioAeroBreakEvenToViewModel>, key: string) => viewModel?.items.find((item) => item.key === key)?.value;

test("the Overview answers at what AERO price the impermanent loss is offset", () => {
  const viewModel = mapPortfolioAeroBreakEvenToViewModel({ view: view(), locale: "en-US", translate });
  assert.equal(viewModel?.title, "overview:aeroBreakEven.title");
  assert.equal(value(viewModel, "breakEvenPrice"), "$0.7000");
  assert.equal(value(viewModel, "currentAeroPrice"), "$1.0000");
  assert.equal(value(viewModel, "averageBreakEvenPrice"), "$0.6000");
  assert.equal(value(viewModel, "soldAero"), "overview:aeroBreakEven.soldFor{\"amount\":\"1,000\",\"usd\":\"$500.00\"}");
  assert.equal(value(viewModel, "heldAero"), "1,000");
  assert.equal(value(viewModel, "impermanentLoss"), "-$1,400.00");
  assert.equal(value(viewModel, "differenceVsHolding"), "+$100.00");
  assert.equal(viewModel?.partialLabel, null);
});

test("a partial figure says so, with its counts and reasons", () => {
  const viewModel = mapPortfolioAeroBreakEvenToViewModel({
    view: view({ coverage: "partial", excludedCount: 1, reasonCodes: ["earned_aero_bridged"] }),
    locale: "en-US", translate,
  });
  assert.equal(viewModel?.partialLabel, "overview:aeroBreakEven.partial{\"included\":2,\"excluded\":1}");
  assert.deepEqual(viewModel?.reasons, ["coverage:reasons.earned_aero_bridged"]);
});

test("no AERO left to sell shows the uncovered amount", () => {
  const viewModel = mapPortfolioAeroBreakEvenToViewModel({
    view: view({ status: "no_aero", breakEvenPriceUsd: null, marginPct: null, uncoveredUsd: 700 }),
    locale: "en-US", translate,
  });
  assert.equal(value(viewModel, "uncovered"), "$700.00");
  assert.equal(viewModel?.statusTone, "danger");
});

test("earned legacy AERO not migrated is shown apart from the AERO held", () => {
  const base = view();
  const viewModel = mapPortfolioAeroBreakEvenToViewModel({ view: view({ earned: { ...base.earned!, heldLegacyAero: 25 } }), locale: "en-US", translate });
  assert.equal(value(viewModel, "heldLegacyAero"), "25");
  assert.equal(value(viewModel, "heldAero"), "1,000");
});

test("no deposits, no panel", () => {
  assert.equal(mapPortfolioAeroBreakEvenToViewModel({ view: null, locale: "en-US", translate }), null);
});

test("the AERO break-even is refreshed with the rest of the overview", async () => {
  const { queryKeys } = await import("@/queries/keys");
  const scope = queryKeys.overviewScope({ chainId: 8453, walletAddress: "0xabc" });
  const key = JSON.stringify(queryKeys.overviewAeroBreakEven({ chainId: 8453, walletAddress: "0xabc" }));
  assert.ok(scope.some((item) => JSON.stringify(item) === key));
});
