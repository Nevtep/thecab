import assert from "node:assert/strict";
import test from "node:test";

import type { PortfolioAeroBreakEvenView } from "@/server/deposits/aeroBreakEven";
import type { LiveSnapshot, LiveSnapshotResult } from "@/server/live/snapshot";

import type { StoredQuantityHistory } from "./asset-quantity-history";
import { getWalletResult, type WalletResultDeps } from "./wallet-result.service";

const WALLET = "0x00000000000000000000000000000000000000a1";
const CBBTC = "0xcbb7c0000ab88b473b1f5afd9ef808440eed33bf";
const WETH = "0x4200000000000000000000000000000000000006";
const USDC = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913";

const snapshot: LiveSnapshot = {
  chainId: 8453, walletAddress: WALLET, blockNumber: "1", blockTimestamp: null, capturedAt: "2026-12-08T12:00:00.000Z",
  positions: [], locks: [], basicPositions: [], coverage: "full", reasonCodes: [],
  walletBalances: { [CBBTC]: "100000000", [WETH]: "2000000000000000000" },
  tokenInfo: {
    [CBBTC]: { decimals: 8, price: { usd: 90_000, lastUpdatedAt: null } },
    [WETH]: { decimals: 18, price: { usd: 3_000, lastUpdatedAt: null } },
  },
};

const aeroView = { status: "not_covered", coverage: "full", reasonCodes: [], averageBreakEvenPriceUsd: 0.84, currentAeroPriceUsd: 0.6 } as unknown as PortfolioAeroBreakEvenView;

function deps(storedKey: string | null, calls: string[] = []): Partial<WalletResultDeps> {
  return {
    now: () => new Date("2026-12-08T12:00:00Z"),
    readDailyValues: async () => [{ day: "2026-11-10", valueUsd: 10_000 }, { day: "2026-12-08", valueUsd: 12_000 }],
    readCashFlows: async () => [
      { flowKind: "cash_out", valueUsd: 1_000, occurredAt: new Date("2026-11-20T00:00:00Z"), coverageStatus: "full", reasonCodes: [] },
      { flowKind: "cash_in", valueUsd: 2_000, occurredAt: new Date("2026-11-12T00:00:00Z"), coverageStatus: "unresolved", reasonCodes: ["third_party_transaction"] },
    ],
    readRewards: async () => [
      { occurredAt: new Date("2026-11-15T00:00:00Z"), usd: 500, ownerStatus: "manual_deposit", coverageState: "full" },
      { occurredAt: new Date("2026-12-01T00:00:00Z"), usd: 100, ownerStatus: "manual_deposit", coverageState: "full" },
    ],
    readReferenceKey: async () => storedKey,
    readAssetQuantities: async () => null,
    readTokenPrices: async () => [],
    readReferencePrices: async ({ tokenAddress }) => {
      calls.push(tokenAddress);
      return ["2026-11-10", "2026-11-12", "2026-11-15", "2026-11-20", "2026-12-01", "2026-12-08"]
        .map((day) => ({ pricedAt: new Date(`${day}T00:00:00Z`), priceUsd: "100" }));
    },
    getLiveSnapshot: async (): Promise<LiveSnapshotResult> => ({ status: "ok", source: "live", snapshot, ageSeconds: 0 }),
    getAeroBreakEven: async () => aeroView,
    lookupSymbol: async () => null,
  };
}

test("spec 022: with no stored choice the default is the largest volatile asset, since Base has a stablecoin list", async () => {
  const result = await getWalletResult({ chainId: 8453, walletAddress: WALLET, range: "30d" }, deps(null));
  assert.deepEqual({ key: result.reference.key, source: result.reference.source, reasonCodes: result.reference.reasonCodes },
    { key: "BTC", source: "default", reasonCodes: [] });
});

test("spec 022: figures in USD when the user stores USD", async () => {
  const result = await getWalletResult({ chainId: 8453, walletAddress: WALLET, range: "30d" }, deps("USD"));
  assert.deepEqual({ key: result.reference.key, source: result.reference.source, reasonCodes: result.reference.reasonCodes },
    { key: "USD", source: "stored", reasonCodes: [] });
  assert.deepEqual(result.reference.options.map((option) => option.key), ["USD", "BTC", "ETH"]);
  assert.deepEqual(result.holdings.today, { day: "2026-12-08", valueUsd: 12_000, units: 12_000 });
  // 12,000 + 1,000 − 2,000 − 10,000, with the unsigned contribution flagged (FR-007).
  assert.equal(result.strategyResult.resultUnits, 1_000);
  assert.deepEqual(result.strategyResult.coverage, { state: "partial", reasonCodes: ["wallet_result_contribution_unsigned"] });
  assert.deepEqual(result.monthly.rows.map((row) => [row.month, row.rewardsUsd, row.withdrawalsUsd, row.capitalWithdrawal]), [
    ["2026-11", 500, 1_000, true],
    ["2026-12", 100, 0, false],
  ]);
  assert.equal(result.monthly.capitalWithdrawalInRange, true);
});

test("FR-005: with no stored start quantities the shadow portfolio is unavailable, never estimated", async () => {
  const result = await getWalletResult({ chainId: 8453, walletAddress: WALLET, range: "30d" }, deps("USD"));
  assert.deepEqual(result.shadow, {
    walletValueUsd: 12_000, walletUnits: null, shadowValueUsd: null, shadowUnits: null, differenceUsd: null, differenceUnits: null,
    coverage: { state: "unavailable", reasonCodes: ["shadow_start_quantities_missing"] },
  });
});

const point = (day: string, quantity: number, positionQuantity = 0) => ({ day, quantity, walletQuantity: quantity - positionQuantity, positionQuantity });
const storedHistory: StoredQuantityHistory = {
  chainId: 8453, asOfDay: "2026-12-08", summaryReasonCodes: [],
  tokens: [
    { tokenAddress: CBBTC, symbol: "cbBTC", decimals: 8, points: [point("2026-11-01", 2), point("2026-11-20", 1.5, 1)], reasonCodes: ["asset_quantity_position_basis"] },
    { tokenAddress: WETH, symbol: "WETH", decimals: 18, points: [point("2026-11-05", 4), point("2026-11-30", 5)], reasonCodes: [] },
    { tokenAddress: USDC, symbol: "USDC", decimals: 6, points: [point("2026-11-01", 5000), point("2026-11-18", 0)], reasonCodes: [] },
  ],
};
const withHistory = (storedKey: string | null = "USD"): Partial<WalletResultDeps> => ({ ...deps(storedKey), readAssetQuantities: async () => storedHistory });

test("FR-001: the stored daily quantities give each asset its series and its change over the range", async () => {
  const result = await getWalletResult({ chainId: 8453, walletAddress: WALLET, range: "30d" }, withHistory());
  const [btc, eth] = result.quantities.assets;
  assert.deepEqual([btc.assetKey, btc.quantity, btc.change, btc.history?.startQuantity, btc.history?.endQuantity], ["BTC", 1, "down", 2, 1.5]);
  assert.deepEqual([eth.assetKey, eth.change, eth.history?.points.length, eth.history?.points[0], eth.history?.points.at(-1)], ["ETH", "up", 31, { day: "2026-11-08", quantity: 4 }, { day: "2026-12-08", quantity: 5 }]);
  // Today's quantity is the live read; the history is a separate figure and is flagged for the position basis.
  assert.deepEqual(btc.history?.coverage, { state: "partial", reasonCodes: ["asset_quantity_position_basis"] });
  assert.deepEqual(result.quantities.history.coverage, { state: "partial", reasonCodes: ["asset_quantity_position_basis"] });
  assert.equal(result.quantities.historyAsOfDay, "2026-12-08");
});

test("FR-001: without stored quantities the history is unavailable but today's quantities stay visible", async () => {
  const result = await getWalletResult({ chainId: 8453, walletAddress: WALLET, range: "30d" }, deps("USD"));
  assert.deepEqual(result.quantities.history.coverage, { state: "unavailable", reasonCodes: ["asset_quantity_history_missing"] });
  assert.deepEqual(result.quantities.assets.map((asset) => [asset.assetKey, asset.quantity, asset.change, asset.history]), [["BTC", 1, null, null], ["ETH", 2, null, null]]);
});

test("FR-005: the shadow holds the start quantities, with the flows of the range, at the end-day prices", async () => {
  const requested: string[][] = [];
  const result = await getWalletResult({ chainId: 8453, walletAddress: WALLET, range: "30d" }, {
    ...withHistory(),
    readDailyValues: async () => [{ day: "2026-11-10", valueUsd: 10_000 }, { day: "2026-12-08", valueUsd: 12_000 }],
    readCashFlows: async () => [{ flowKind: "cash_out", tokenAddress: WETH, amountRaw: "500000000000000000", valueUsd: 1_500, occurredAt: new Date("2026-11-25T00:00:00Z"), coverageStatus: "full", reasonCodes: [] }],
    readTokenPrices: async ({ tokenAddresses }) => {
      requested.push(tokenAddresses);
      const at = new Date("2026-12-08T00:00:00Z");
      return [{ tokenAddress: CBBTC, pricedAt: at, priceUsd: "5000" }, { tokenAddress: WETH, pricedAt: at, priceUsd: "3000" }, { tokenAddress: USDC, pricedAt: at, priceUsd: "1" }];
    },
  });
  // Start (end of 2026-11-10): 2 BTC, 4 ETH and 5000 USDC. The withdrawal takes 0.5 ETH.
  assert.deepEqual(requested, [[CBBTC, WETH, USDC]]);
  assert.equal(result.shadow.shadowValueUsd, 2 * 5000 + 3.5 * 3000 + 5000);
  assert.equal(result.shadow.differenceUsd, 12_000 - (2 * 5000 + 3.5 * 3000 + 5000));
  assert.deepEqual(result.shadow.coverage, { state: "partial", reasonCodes: ["asset_quantity_position_basis"] });
});

test("FR-006: the AERO sell price is the spec 018 FR-011 portfolio break-even next to the current price", async () => {
  const result = await getWalletResult({ chainId: 8453, walletAddress: WALLET, range: "30d" }, deps(null));
  assert.deepEqual(result.aeroSellPrice, { breakEvenPriceUsd: 0.84, currentAeroPriceUsd: 0.6, coverage: { state: "full", reasonCodes: [] } });
  const missing = await getWalletResult({ chainId: 8453, walletAddress: WALLET, range: "30d" }, { ...deps(null), getAeroBreakEven: async () => { throw new Error("rpc"); } });
  assert.deepEqual(missing.aeroSellPrice.coverage, { state: "unavailable", reasonCodes: ["wallet_result_aero_break_even_unavailable"] });
});

test("acceptance: changing the reference asset changes FR-002 to FR-005 only, FR-001 quantities stay the same", async () => {
  const calls: string[] = [];
  const inUsd = await getWalletResult({ chainId: 8453, walletAddress: WALLET, range: "30d" }, deps("USD"));
  const inBtc = await getWalletResult({ chainId: 8453, walletAddress: WALLET, range: "30d" }, deps("BTC", calls));
  assert.equal(inBtc.reference.key, "BTC");
  assert.equal(inBtc.reference.source, "stored");
  assert.deepEqual(inBtc.reference.assumptionCodes, ["cbbtc_as_btc_assumption"]);
  assert.deepEqual(calls, [CBBTC]);
  assert.deepEqual(inBtc.quantities, inUsd.quantities);
  assert.deepEqual(inBtc.quantities.assets.map((asset) => [asset.assetKey, asset.quantity, asset.change]), [["BTC", 1, null], ["ETH", 2, null]]);
  assert.deepEqual(inBtc.quantities.history.coverage, { state: "unavailable", reasonCodes: ["asset_quantity_history_missing"] });
  assert.equal(inBtc.holdings.today?.units, 120);
  assert.equal(inBtc.strategyResult.resultUnits, 10);
  assert.deepEqual(inBtc.monthly.rows.map((row) => row.rewardsUnits), [5, 1]);
  assert.deepEqual(inBtc.aeroSellPrice, inUsd.aeroSellPrice);
});

test("the reference price read starts at the UTC day start of the range, the events keep the exact bound", async () => {
  const starts: string[] = [];
  const flowStarts: string[] = [];
  await getWalletResult({ chainId: 8453, walletAddress: WALLET, range: "30d" }, {
    ...deps("BTC"),
    readCashFlows: async ({ startAt }) => { flowStarts.push(startAt.toISOString()); return []; },
    readReferencePrices: async ({ startAt }) => { starts.push(startAt.toISOString()); return []; },
  });
  assert.deepEqual(starts, ["2026-11-08T00:00:00.000Z"]);
  assert.deepEqual(flowStarts, ["2026-11-08T12:00:00.000Z"]);
});

test("FR-003: the monthly calendar covers the requested range through today, not only the snapshot days", async () => {
  const result = await getWalletResult({ chainId: 8453, walletAddress: WALLET, range: "90d" }, {
    ...deps(null),
    readDailyValues: async () => [{ day: "2026-10-01", valueUsd: 10_000 }, { day: "2026-11-01", valueUsd: 10_000 }],
    readCashFlows: async () => [{ flowKind: "cash_out", valueUsd: 50, occurredAt: new Date("2026-12-05T00:00:00Z"), coverageStatus: "full", reasonCodes: [] }],
    readRewards: async () => [],
  });
  assert.deepEqual(result.monthly.rows.map((row) => [row.month, row.withdrawalsUsd]), [["2026-09", 0], ["2026-10", 0], ["2026-11", 0], ["2026-12", 50]]);
});

test("FR-003: full history starts at the earliest snapshot or activity, and an empty one is just this month", async () => {
  const months = async (over: Partial<WalletResultDeps>) =>
    (await getWalletResult({ chainId: 8453, walletAddress: WALLET, range: "full_history" }, { ...deps(null), readDailyValues: async () => [], readCashFlows: async () => [], readRewards: async () => [], ...over }))
      .monthly.rows.map((row) => row.month);
  assert.deepEqual(await months({}), ["2026-12"]);
  assert.deepEqual(await months({
    readCashFlows: async () => [{ flowKind: "cash_in", valueUsd: 1, occurredAt: new Date("2026-10-20T00:00:00Z"), coverageStatus: "full", reasonCodes: [] }],
    readRewards: async () => [{ occurredAt: new Date("2026-11-02T00:00:00Z"), usd: 1, ownerStatus: "manual_deposit", coverageState: "full" }],
  }), ["2026-10", "2026-11", "2026-12"]);
});

test("FR-003: an unpublished rewards surface leaves every month without rewards or a capital withdrawal mark", async () => {
  const result = await getWalletResult({ chainId: 8453, walletAddress: WALLET, range: "30d" }, { ...deps(null), readRewards: async () => null });
  assert.deepEqual(result.monthly.rows.map((row) => [row.rewardsUsd, row.capitalWithdrawal]), [[null, null], [null, null]]);
  assert.equal(result.monthly.capitalWithdrawalInRange, false);
  assert.deepEqual(result.monthly.coverage.reasonCodes, ["wallet_result_contribution_unsigned", "wallet_result_rewards_unavailable"]);
});
