import assert from "node:assert/strict";
import test from "node:test";

import {
  activeFilterChips,
  derivePositionsEmptyState,
  derivePositionsScreenState,
  mapPositionRow,
  mapPositionsKpis,
  positionsSortFromSorting,
  positionsSortingFromSort,
} from "@/features/positions/positions.mappers";
import { createDefaultPositionsUrlState } from "@/features/positions/positions.urlState";
import { depositRow, strategyRow } from "@/server/positions/__fixtures__/positionRows";
import { depositToPosition, strategyToPosition } from "@/server/positions/positions.mappers";
import { summarizePositions } from "@/server/positions/positions.service";

const t = (key: string, options?: Record<string, unknown>) => (options && Object.keys(options).length > 0 ? `${key}${JSON.stringify(options)}` : key);
const deposit = depositToPosition(depositRow(), 8453);
const strategy = strategyToPosition(strategyRow(), 8453);

test("every row says its kind; a strategy names its protocol", () => {
  assert.equal(mapPositionRow(deposit, "en", t).cells.type.text, "positions:type.deposit");
  assert.equal(mapPositionRow(strategy, "en", t).cells.type.text, "positions:type.strategy · positions:protocol.mellow");
});

test("a field meaningless for the kind shows the not-applicable marker, never a dash with a coverage warning", () => {
  const row = mapPositionRow(strategy, "en", t);
  assert.deepEqual(row.cells.rangeShare, { kind: "not_applicable", text: "positions:cell.notApplicable" });
  assert.deepEqual(row.cells.statusBadge, { kind: "not_applicable", text: "positions:cell.notApplicable" });
  assert.equal(row.statusBadgeDepositId, null);
});

test("an unavailable field shows the dash with its reasons, distinct from not applicable", () => {
  const row = mapPositionRow(strategy, "en", t);
  assert.deepEqual(row.cells.impermanentLoss, { kind: "unavailable", text: "—", reasons: ["coverage:reasons.strategy_il_inputs_not_materialized"] });
  assert.deepEqual(row.cells.differenceVsHolding, { kind: "unavailable", text: "—", reasons: ["coverage:reasons.strategy_il_inputs_not_materialized"] });
  assert.equal(row.cells.aeroBreakEven.kind, "unavailable");
  assert.deepEqual(row.cells.realizedPnl, { kind: "unavailable", text: "—", reasons: [] });
  assert.equal(mapPositionRow(deposit, "en", t).cells.rangeShare.kind, "unavailable");
});

test("deposit cells carry the spec 018 figures and the badge applies to open concentrated deposits", () => {
  const row = mapPositionRow(deposit, "en", t);
  assert.equal(row.cells.impermanentLoss.kind, "value");
  assert.equal(row.cells.impermanentLoss.text, "-$40.00");
  assert.equal(row.cells.differenceVsHolding.text, "+$10.00");
  assert.equal(row.cells.netCapital.text, "$800.00");
  assert.equal(row.statusBadgeDepositId, deposit.references.depositId);
  assert.equal(row.cells.status.text, "positions:status.open_in_range");
});

test("an out-of-range deposit's range share reads 0% and says it earns nothing now", () => {
  const row = mapPositionRow(depositToPosition(depositRow({ status: "open_out_of_range" }), 8453), "en", t);
  assert.deepEqual(row.cells.rangeShare, { kind: "value", text: "0%", secondary: "positions:rangeShare.outOfRange" });
});

test("a closed position shows its closed value, labeled as such", () => {
  const row = mapPositionRow(depositToPosition(depositRow({ status: "closed", currentValueUsd: 900 }), 8453), "en", t);
  assert.deepEqual(row.cells.value, { kind: "value", text: "$900.00", secondary: "positions:value.closed" });
});

test("KPIs with excluded or non-full positions say they are partial and how many they include and exclude", () => {
  const kpis = mapPositionsKpis(summarizePositions([deposit, strategy]), "en", t);
  const il = kpis.find((item) => item.key === "impermanentLoss");
  assert.equal(il?.value, "-$40.00");
  // Spec 021 FR-008: the IL total says it leaves strategies out.
  assert.equal(il?.meta, 'positions:kpis.excludesStrategies{"included":1,"excluded":1,"strategies":1}');
  assert.equal(kpis.find((item) => item.key === "rewards")?.meta, 'positions:kpis.partial{"included":2,"excluded":0}');
  const count = kpis.find((item) => item.key === "count");
  assert.equal(count?.value, "2");
  assert.equal(count?.meta, 'positions:kpis.countMeta{"open":2,"closed":0,"deposits":1,"strategies":1}');
  const onlyDeposit = mapPositionsKpis(summarizePositions([deposit]), "en", t).find((item) => item.key === "differenceVsHolding");
  assert.equal(onlyDeposit?.meta, "positions:kpis.full");
  assert.equal(mapPositionsKpis(summarizePositions([strategy]), "en", t).find((item) => item.key === "impermanentLoss")?.value, "—");
  assert.equal(kpis.some((item) => item.key === "aeroBreakEven"), false);
});

test("active filters become removable chips; range chips say they match deposits only", () => {
  const chips = activeFilterChips({
    ...createDefaultPositionsUrlState(),
    kind: "deposit",
    status: "open_in_range",
    poolId: "p1",
    search: "weth",
  }, [{ poolId: "p1", label: "WETH / USDC" }], t);
  assert.deepEqual(chips.map((chip) => chip.key), ["kind", "status", "pool", "search"]);
  assert.equal(chips[1]?.label, "positions:filters.status.label: positions:filters.status.open_in_range positions:filters.depositsOnly");
  assert.equal(chips[2]?.label, "positions:filters.pool: WETH / USDC");
  assert.deepEqual(activeFilterChips(createDefaultPositionsUrlState(), [], t), []);
});

test("empty states distinguish no positions, no strategy exposure and no match", () => {
  const defaults = createDefaultPositionsUrlState();
  assert.equal(derivePositionsEmptyState({ totalPositionCount: 0, itemCount: 0, kindCounts: { deposits: 0, strategies: 0 } }, defaults), "no_positions");
  assert.equal(derivePositionsEmptyState({ totalPositionCount: 3, itemCount: 0, kindCounts: { deposits: 3, strategies: 0 } }, { ...defaults, kind: "strategy" }), "no_strategy");
  assert.equal(derivePositionsEmptyState({ totalPositionCount: 3, itemCount: 0, kindCounts: { deposits: 3, strategies: 0 } }, defaults), "filtered");
  assert.equal(derivePositionsEmptyState({ totalPositionCount: 3, itemCount: 1, kindCounts: { deposits: 3, strategies: 0 } }, defaults), null);
});

test("the view is locked until a successful analysis on the active chain", () => {
  const base = { isWalletReady: true, analysisStatus: "ready", analysisStatusIsLoading: false, listIsLoading: false, listErrorCode: null };
  assert.equal(derivePositionsScreenState(base), "ready");
  assert.equal(derivePositionsScreenState({ ...base, analysisStatus: "not_analyzed" }), "locked");
  assert.equal(derivePositionsScreenState({ ...base, analysisStatus: "running" }), "locked");
  assert.equal(derivePositionsScreenState({ ...base, listErrorCode: "analysis_required" }), "locked");
  assert.equal(derivePositionsScreenState({ ...base, listErrorCode: "internal_error" }), "error");
  assert.equal(derivePositionsScreenState({ ...base, isWalletReady: false }), "loading");
  assert.equal(derivePositionsScreenState({ ...base, analysisStatus: "stale" }), "ready");
});

test("the detail header and results describe the same state as the list row", async () => {
  const { mapPositionDetail } = await import("@/features/positions/positions.mappers");
  const detail = mapPositionDetail(deposit, "en", t);
  const row = mapPositionRow(deposit, "en", t);
  const header = Object.fromEntries(detail.header.map((item) => [item.key, item.value]));
  assert.equal(header.type, "positions:type.deposit");
  assert.equal(header.reference, "1001");
  assert.equal(header.value, row.cells.value.text);
  const results = Object.fromEntries(detail.results.map((item) => [item.key, item.value]));
  assert.equal(results.netCapital, row.cells.netCapital.text);
  assert.equal(results.differenceVsHolding, row.cells.differenceVsHolding.text);
  assert.equal(results.assetBreakEven, "— (coverage:reasons.break_even_inputs_not_materialized)");
  assert.equal(detail.aeroBreakEven, deposit.aeroBreakEven);
});

test("a strategy detail names its references and keeps its spec 018 blocks unavailable with their reasons", async () => {
  const { mapPositionDetail } = await import("@/features/positions/positions.mappers");
  const detail = mapPositionDetail(strategy, "en", t);
  const header = Object.fromEntries(detail.header.map((item) => [item.key, item.value]));
  assert.equal(header.type, "positions:type.strategy · positions:protocol.mellow");
  assert.equal(header.strategyExposure, "exposure-1");
  assert.equal(header.wrapper, "0x00000000000000000000000000000000000000aa");
  const results = Object.fromEntries(detail.results.map((item) => [item.key, item.value]));
  assert.equal(results.impermanentLoss, "— (coverage:reasons.strategy_il_inputs_not_materialized)");
  assert.equal(results.capitalBreakEven, "— (coverage:reasons.strategy_il_inputs_not_materialized)");
  assert.equal(results.rangeShare, undefined);
});

test("a strategy detail explains what its figure vs holding includes; a deposit detail has no such note", async () => {
  const { mapPositionDetail } = await import("@/features/positions/positions.mappers");
  assert.equal(mapPositionDetail(strategy, "en", t).strategyResultNote, "positions:detail.strategyResultNote");
  assert.equal(mapPositionDetail(deposit, "en", t).strategyResultNote, null);
});

test("a closed strategy shows its IL and difference vs holding in the existing cells", () => {
  const closed = strategyToPosition(strategyRow({
    status: "closed", currentEstimatedValueUsd: null, closeValueUsd: 4700, totalRewardsUsd: 400,
    impermanentLossInputs: {
      entryBasket: [], exitBasket: [], hodlValueUsd: 5000, exitValueUsd: 4700, ilUsd: -300, ilReasonCodes: [],
      aeroClaimed: 100, otherIncomeUsd: 50, reasonCodes: [], rewardsUsd: 400, coverageStatus: "share_level",
    },
  }), 8453, { priceUsd: 4, reasonCodes: [] });
  const row = mapPositionRow(closed, "en", t);
  assert.equal(row.cells.impermanentLoss.text, "-$300.00");
  assert.equal(row.cells.differenceVsHolding.text, "+$100.00");
  assert.equal(row.cells.aeroBreakEven.kind, "value");
});

test("the detail keeps the value's as-of age when the live value fell back to a persisted one", async () => {
  const { mapPositionDetail } = await import("@/features/positions/positions.mappers");
  const stale = depositToPosition(depositRow({ coverageReasonCodes: ["live_value_stale"] }), 8453);
  const header = Object.fromEntries(mapPositionDetail(stale, "en", t).header.map((item) => [item.key, item.value]));
  assert.match(header.value!, /positions:value\.asOf/);
});

test("header sorting maps to the named server sorts, Coverage included, and back", () => {
  assert.deepEqual(positionsSortingFromSort("value_desc"), [{ id: "value", desc: true }]);
  assert.deepEqual(positionsSortingFromSort("coverage_asc"), [{ id: "coverage", desc: false }]);
  assert.deepEqual(positionsSortingFromSort("returnpct_desc"), []);
  assert.equal(positionsSortFromSorting([{ id: "coverage", desc: true }]), "coverage_desc");
  assert.equal(positionsSortFromSorting([{ id: "totalReturn", desc: false }]), "return_asc");
  assert.equal(positionsSortFromSorting([{ id: "rewards", desc: false }]), null);
  assert.equal(positionsSortFromSorting([]), null);
});

test("strategy figures resting on an estimated share cost keep the estimate mark; unavailable ones stay a dash", () => {
  const estimated = strategyToPosition(strategyRow({ coverageReasonCodes: ["share_level_only", "strategy_share_cost_estimated"], totalReturnPct: -0.05 }), 8453);
  const row = mapPositionRow(estimated, "en", t);
  assert.equal(row.cells.netCapital.text, "≈ $550.00");
  assert.equal(row.cells.totalReturn.text, "≈ -$30.00");
  assert.equal(row.cells.totalReturn.kind === "value" ? row.cells.totalReturn.secondary : null, "≈ -5%");
  assert.deepEqual(mapPositionRow(strategyToPosition(strategyRow({ coverageReasonCodes: ["strategy_share_cost_estimated"], totalReturnUsd: null }), 8453), "en", t).cells.totalReturn, { kind: "unavailable", text: "—", reasons: [] });
  // Without the estimate, figures are shown as they were.
  assert.equal(mapPositionRow(strategy, "en", t).cells.netCapital.text, "$550.00");
});
