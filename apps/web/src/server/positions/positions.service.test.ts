import assert from "node:assert/strict";
import test from "node:test";

import { POSITIONS_DEFAULTS } from "@/server/positions/positions.contract";
import { depositToPosition, strategyToPosition } from "@/server/positions/positions.mappers";
import { depositRow, strategyRow } from "@/server/positions/__fixtures__/positionRows";
import { buildPositionsListResponse, findPosition, readPositionRows, type PositionsListQuery } from "@/server/positions/positions.service";
import type { PositionSummaryView } from "@/server/positions/positions.types";

const CHAIN = 8453;
const NEW_AERO = "0x3f5bf3edac59d650d8fdf9657a71f2f904a3a4ee";
const PM = "0x827922686190790b37229fd06084350e74485b72";

function query(overrides: Partial<PositionsListQuery> = {}): PositionsListQuery {
  return {
    kind: POSITIONS_DEFAULTS.kind,
    status: "all",
    protocol: POSITIONS_DEFAULTS.protocol,
    poolId: null,
    from: null,
    to: null,
    returnSign: POSITIONS_DEFAULTS.returnSign,
    coverage: POSITIONS_DEFAULTS.coverage,
    search: "",
    sort: POSITIONS_DEFAULTS.sort,
    page: 1,
    pageSize: 25,
    ...overrides,
  };
}

function build(rows: PositionSummaryView[], overrides: Partial<PositionsListQuery> = {}) {
  return buildPositionsListResponse({ walletAddress: "0xwallet", chainId: CHAIN, analysisStatus: "ready", request: query(overrides), rows });
}

const depositA = depositToPosition(depositRow({ depositId: `${CHAIN}:${PM}:1`, tokenId: "1", currentValueUsd: 300, totalRewardsUsd: 10 }), CHAIN);
const depositB = depositToPosition(depositRow({
  depositId: `${CHAIN}:${PM}:2`,
  tokenId: "2",
  status: "open_out_of_range",
  poolId: "8453:pool-b",
  poolLabel: "AERO / USDC",
  positionLabel: "AERO / USDC #2",
  currentValueUsd: 900,
  totalRewardsUsd: 30,
  openedAt: "2026-08-01T00:00:00.000Z",
}), CHAIN);
const depositClosed = depositToPosition(depositRow({
  depositId: `${CHAIN}:${PM}:3`,
  tokenId: "3",
  status: "closed",
  currentValueUsd: 2000,
  closedAt: "2026-07-01T00:00:00.000Z",
  totalRewardsUsd: 5,
  totalReturnPct: -0.1,
  realizedPnlUsd: -60,
  unrealizedPnlUsd: 0,
  totalReturnUsd: -55,
}), CHAIN);
const strategy = strategyToPosition(strategyRow({ currentEstimatedValueUsd: 500, totalRewardsUsd: 20 }), CHAIN);
const strategyClosed = strategyToPosition(strategyRow({
  id: "exposure-2",
  strategyExposureId: "exposure-2",
  status: "closed",
  currentEstimatedValueUsd: null,
  closeValueUsd: 100,
  totalRewardsUsd: 7,
}), CHAIN);
const strategyUnknown = strategyToPosition(strategyRow({ id: "exposure-3", strategyExposureId: "exposure-3", status: "unknown", totalRewardsUsd: 0 }), CHAIN);
const ALL = [depositA, depositB, depositClosed, strategy, strategyClosed, strategyUnknown];

test("the merged list holds every deposit and strategy exactly once", () => {
  const response = build(ALL, { pageSize: 100 });
  assert.equal(response.totalPositionCount, 6);
  assert.deepEqual(response.kindCounts, { deposits: 3, strategies: 3 });
  assert.equal(response.items.length, 6);
  assert.equal(new Set(response.items.map((item) => item.positionKey)).size, 6);
});

test("rewards total equals deposit-owned plus strategy-owned rewards, with no position counted twice", () => {
  const response = build(ALL, { pageSize: 10 });
  const depositRewards = 10 + 30 + 5;
  const strategyRewards = 20 + 7 + 0;
  assert.equal(response.kpis.totalRewardsUsd.value, depositRewards + strategyRewards);
  assert.equal(response.kpis.totalRewardsUsd.includedCount, 6);
});

test("current value sums open positions only, each counted once", () => {
  const response = build(ALL);
  assert.equal(response.kpis.currentValueUsd.value, 300 + 900 + 500 + 500);
});

test("the default status filter `open` matches every open status but never `unknown` or closed", () => {
  const response = build(ALL, { status: POSITIONS_DEFAULTS.status });
  assert.deepEqual(response.items.map((item) => item.status).sort(), ["open", "open_in_range", "open_out_of_range"]);
  assert.deepEqual(build(ALL, { status: "closed" }).items.map((item) => item.positionKey).sort(), [depositClosed.positionKey, strategyClosed.positionKey].sort());
  assert.equal(build(ALL, { status: "all" }).items.some((item) => item.status === "unknown"), true);
});

test("range status filters match deposits only", () => {
  assert.deepEqual(build(ALL, { status: "open_in_range" }).items.map((item) => item.positionKey), [depositA.positionKey]);
  assert.deepEqual(build(ALL, { status: "open_out_of_range" }).items.map((item) => item.positionKey), [depositB.positionKey]);
});

test("kind, protocol, pool, coverage and search filters", () => {
  assert.equal(build(ALL, { kind: "deposit" }).items.every((item) => item.kind === "deposit"), true);
  assert.equal(build(ALL, { kind: "strategy" }).items.length, 3);
  assert.equal(build(ALL, { protocol: "mellow" }).items.every((item) => item.kind === "strategy"), true);
  assert.deepEqual(build(ALL, { poolId: "8453:pool-b" }).items.map((item) => item.positionKey), [depositB.positionKey]);
  assert.equal(build(ALL, { coverage: "share_level" }).items.every((item) => item.kind === "strategy"), true);
  assert.deepEqual(build(ALL, { search: "aero / usdc" }).items.map((item) => item.positionKey), [depositB.positionKey]);
  assert.deepEqual(build(ALL, { search: "2" }).items.map((item) => item.positionKey).includes(depositB.positionKey), true);
  assert.deepEqual(build(ALL, { search: "exposure-2" }).items.map((item) => item.positionKey), [strategyClosed.positionKey]);
  assert.deepEqual(build(ALL, { search: "0x00000000000000000000000000000000000000AA" }).items.length, 3);
});

test("date range filters by opened date and return sign by total return", () => {
  assert.deepEqual(build(ALL, { kind: "deposit", from: "2026-07-15" }).items.map((item) => item.positionKey), [depositB.positionKey]);
  assert.deepEqual(build(ALL, { kind: "deposit", to: "2026-07-15" }).items.map((item) => item.positionKey).sort(), [depositA.positionKey, depositClosed.positionKey].sort());
  assert.deepEqual(build(ALL, { returnSign: "negative" }).items.map((item) => item.positionKey).sort(), [depositClosed.positionKey, strategy.positionKey, strategyClosed.positionKey, strategyUnknown.positionKey].sort());
});

test("value sort uses the closed value for closed positions and breaks ties by position key", () => {
  const order = build(ALL).items.map((item) => item.positionKey);
  assert.deepEqual(order, [
    depositClosed.positionKey,
    depositB.positionKey,
    strategy.positionKey,
    strategyUnknown.positionKey,
    depositA.positionKey,
    strategyClosed.positionKey,
  ]);
  assert.deepEqual(build(ALL, { sort: "value_asc" }).items.at(0)?.positionKey, strategyClosed.positionKey);
});

test("pagination runs over the merged set, never per kind", () => {
  const first = build(ALL, { pageSize: 10, page: 1 });
  assert.equal(first.page.totalCount, 6);
  const paged = buildPositionsListResponse({
    walletAddress: "0xwallet",
    chainId: CHAIN,
    analysisStatus: "ready",
    request: { ...query(), pageSize: 10, page: 2 },
    rows: Array.from({ length: 12 }, (_, index) => depositToPosition(depositRow({ depositId: `${CHAIN}:${PM}:${100 + index}`, currentValueUsd: index }), CHAIN)),
  });
  assert.equal(paged.page.totalPages, 2);
  assert.equal(paged.items.length, 2);
  assert.equal(build(ALL, { pageSize: 10, page: 9 }).page.page, 1);
});

test("a KPI with an excluded or non-full position is partial and counts what it includes and excludes", () => {
  const deposits = build([depositA, depositB], { kind: "deposit" });
  assert.deepEqual(deposits.kpis.impermanentLossUsd, { value: -80, coverage: "full", includedCount: 2, excludedCount: 0, excludedStrategyCount: 0 });
  const mixed = build(ALL);
  assert.deepEqual(mixed.kpis.impermanentLossUsd, { value: -120, coverage: "partial", includedCount: 3, excludedCount: 3, excludedStrategyCount: 3 });
  assert.equal(mixed.kpis.realizedPnlUsd.coverage, "partial");
  assert.equal(mixed.kpis.realizedPnlUsd.excludedCount, 3);
  assert.equal(mixed.kpis.netCapitalUsd.coverage, "partial");
  const onlyStrategies = build([strategy], { kind: "strategy" });
  assert.deepEqual(onlyStrategies.kpis.differenceVsHoldingUsd, { value: null, coverage: "partial", includedCount: 0, excludedCount: 1, excludedStrategyCount: 1 });
});

test("spec 021 FR-008: a strategy's own IL is shown per position only and the IL totals say they exclude it", () => {
  const withIl = strategyToPosition(strategyRow({
    id: "exposure-9", strategyExposureId: "exposure-9", status: "closed", currentEstimatedValueUsd: null, closeValueUsd: 4700,
    impermanentLossInputs: {
      entryBasket: [], exitBasket: [], hodlValueUsd: 5000, exitValueUsd: 4700, ilUsd: -300, ilReasonCodes: [],
      aeroClaimed: 10, otherIncomeUsd: 0, reasonCodes: [], rewardsUsd: 0, coverageStatus: "share_level",
    },
  }), CHAIN, { priceUsd: 1, reasonCodes: [] });
  assert.equal(withIl.impermanentLossUsd.value, -300);
  const response = build([depositA, depositB, withIl]);
  assert.deepEqual(response.kpis.impermanentLossUsd, { value: -80, coverage: "partial", includedCount: 2, excludedCount: 1, excludedStrategyCount: 1 });
  // Each deposit fixture: rewards 50 + IL −40; the strategy's 100 − 300 is left out.
  assert.equal(response.kpis.differenceVsHoldingUsd.value, 20);
  assert.equal(response.kpis.differenceVsHoldingUsd.excludedStrategyCount, 1);
  // Other totals still include strategies (spec 019 FR-009).
  assert.equal(response.kpis.totalRewardsUsd.includedCount, 3);
});

test("KPI counts split by status and kind", () => {
  assert.deepEqual(build(ALL).kpis.count, { total: 6, open: 3, closed: 2, unknown: 1, deposits: 3, strategies: 3 });
});

test("available pools and protocols come from the unfiltered set", () => {
  const response = build(ALL, { kind: "deposit" });
  assert.deepEqual(response.availablePools.map((pool) => pool.poolId), ["8453:pool-b", "8453:pool-a"]);
  assert.deepEqual(response.availableProtocols, ["mellow"]);
});

test("a position is found only by its full key on the active chain", () => {
  assert.equal(findPosition(ALL, depositA.positionKey, CHAIN), depositA);
  assert.equal(findPosition(ALL, strategy.positionKey, CHAIN), strategy);
  assert.equal(findPosition(ALL, strategy.positionKey, 10), null);
  assert.equal(findPosition(ALL, "strategy:10:exposure-1", 10), null);
  assert.equal(findPosition(ALL, "1", CHAIN), null);
});

function rowDeps(calls: string[]) {
  return {
    findDepositSummaries: async () => { calls.push("deposits"); return [depositRow()]; },
    findStrategyExposures: async () => { calls.push("strategies"); return [strategyRow()]; },
    getLiveSnapshot: async () => { calls.push("live"); return null; },
    pendingContext: async () => { calls.push("pending"); return { metadata: new Map() } as never; },
    peekLiveSnapshot: async () => { calls.push("peek"); return null; },
    applyLivePositionBreakEven: async (rows: unknown[]) => { calls.push("break-even"); return rows; },
  };
}

test("strategy details and strategy-only lists make no live read, and still count every position", async () => {
  const calls: string[] = [];
  const rows = await readPositionRows({ walletAddress: "0xabc", chainId: CHAIN, liveDeposits: false }, rowDeps(calls) as never);
  assert.deepEqual(calls.sort(), ["deposits", "strategies"]);
  assert.deepEqual(rows.map((row) => row.kind).sort(), ["deposit", "strategy"]);
});

const closedStrategyWithIl = () => strategyRow({ status: "closed", impermanentLossInputs: {
  entryBasket: [], exitBasket: [], hodlValueUsd: 5000, exitValueUsd: 4700, ilUsd: -300, ilReasonCodes: [],
  aeroClaimed: 100, otherIncomeUsd: 0, reasonCodes: [], rewardsUsd: 20, coverageStatus: "share_level",
} });

test("a strategy-only read never starts a live read; without a cached snapshot the AERO price says so", async () => {
  const calls: string[] = [];
  const deps = {
    ...rowDeps(calls),
    findStrategyExposures: async () => { calls.push("strategies"); return [closedStrategyWithIl()]; },
    peekLiveSnapshot: async () => { calls.push("peek"); return null; },
  };
  const rows = await readPositionRows({ walletAddress: "0xabc", chainId: CHAIN, liveDeposits: false }, deps as never);
  assert.deepEqual(calls.sort(), ["deposits", "peek", "strategies"]);
  const strategyPosition = rows.find((row) => row.kind === "strategy")!;
  assert.equal(strategyPosition.aeroBreakEven.status, "unavailable");
  assert.deepEqual(strategyPosition.aeroBreakEven.reasonCodes, ["strategy_aero_price_not_cached"]);
  assert.equal(strategyPosition.impermanentLossUsd.value, -300);
});

test("a strategy-only read takes the AERO price from a snapshot already cached", async () => {
  const calls: string[] = [];
  const snapshot = { status: "ok", source: "cache", ageSeconds: 5, snapshot: { tokenInfo: { [NEW_AERO]: { price: { usd: 4 } } }, positions: [] } };
  const deps = {
    ...rowDeps(calls),
    findStrategyExposures: async () => { calls.push("strategies"); return [closedStrategyWithIl()]; },
    peekLiveSnapshot: async () => { calls.push("peek"); return snapshot; },
  };
  const rows = await readPositionRows({ walletAddress: "0xabc", chainId: CHAIN, liveDeposits: false }, deps as never);
  assert.ok(!calls.includes("live"));
  assert.equal(rows.find((row) => row.kind === "strategy")!.aeroBreakEven.currentAeroPriceUsd, 4);
});

test("lists that can show deposits keep the deposits' live overlay", async () => {
  const calls: string[] = [];
  await readPositionRows({ walletAddress: "0xabc", chainId: CHAIN }, rowDeps(calls) as never);
  assert.ok(calls.includes("live") && calls.includes("pending"));
  // The deposits' asset and capital break-even are read once, as on the deposits screen.
  assert.equal(calls.filter((call) => call === "break-even").length, 1);
});

test("a read without deposit values does not read the deposits' break-even prices", async () => {
  const calls: string[] = [];
  await readPositionRows({ walletAddress: "0xabc", chainId: CHAIN, liveDeposits: false }, rowDeps(calls) as never);
  assert.ok(!calls.includes("break-even"));
});
