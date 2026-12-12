/**
 * Wallet result in underlying assets (spec 022). History and accounting come from stored rows only
 * (FR-008); current quantities and the AERO price come from the shared live read.
 */
import { getSupportedChain, NATIVE_TOKEN_ADDRESS, nativePriceToken, usdStablecoinAddresses } from "@/chains/chains";
import { getLiveSnapshot, type LiveSnapshotResult } from "@/server/live/snapshot";
import type { OverviewRange } from "@/server/overview/overview.types";
import { getPortfolioAeroBreakEven } from "@/server/overview/aeroBreakEven";
import { readPrices } from "@/server/prices/price-store";
import { getAlchemyTokenMetadata } from "@/server/providers/alchemy/getTokenMetadata";
import { listProtocolContracts } from "@/server/protocols/registry";
import type { PortfolioAeroBreakEvenView } from "@/server/deposits/aeroBreakEven";

import {
  buildAssetQuantitySeries,
  HISTORY_REASON,
  quantityAtDay,
  type AssetQuantityChange,
  type AssetQuantitySeries,
  type StoredQuantityHistory,
} from "./asset-quantity-history";
import { currentAssetQuantities, type CurrentAsset } from "./live-quantities";
import { buildShadowPortfolio, type ShadowPortfolio } from "./shadow-portfolio";
import { referencePriceToken, resolveUnderlyingAsset, USD_REFERENCE } from "./underlying-assets";
import {
  buildMonthlyRewardsVsWithdrawals,
  buildStrategyResult,
  buildUnitSeries,
  chooseReferenceAsset,
  dailyPriceIndex,
  dayOf,
  type FigureCoverage,
  type MonthlyRow,
  type ReferenceChoice,
  type RewardValue,
  type StrategyResult,
  type UnitPoint,
} from "./wallet-result.calc";
import {
  readAssetQuantityHistory,
  readDailyWalletValues,
  readReferenceKey,
  readRewardValues,
  readWalletCashFlows,
} from "./wallet-result.repository";

const DAY_MS = 24 * 60 * 60 * 1000;
const RANGE_DAYS: Record<OverviewRange, number | null> = { "30d": 30, "90d": 90, full_history: null };

/** The chain's USD stablecoins as underlying asset keys; null where none is configured (spec 018 decision 6). */
function stablecoinAssetKeys(chainId: number): ReadonlySet<string> | null {
  const addresses = usdStablecoinAddresses(chainId);
  return addresses ? new Set([...addresses].map((address) => `token:${address}`)) : null;
}

export type ReferenceOption = { key: string; label: string; assumptionCodes: string[] };

/** An underlying asset: held now (live read) and its stored daily quantity history. */
export type QuantityAsset = CurrentAsset & {
  change: AssetQuantityChange | null;
  history: Pick<AssetQuantitySeries, "points" | "startQuantity" | "endQuantity" | "coverage"> | null;
};

export type WalletResultResponse = {
  chainId: number;
  range: OverviewRange;
  reference: ReferenceChoice & { label: string; assumptionCodes: string[]; options: ReferenceOption[] };
  /** FR-001: quantities today, and from the stored daily quantity history the series and the range change. */
  quantities: {
    asOf: string | null;
    assets: QuantityAsset[];
    coverage: FigureCoverage;
    /** Last UTC day the stored history stands for; null when none is stored. */
    historyAsOfDay: string | null;
    history: { coverage: FigureCoverage };
  };
  /** FR-002. */
  holdings: { today: UnitPoint | null; points: UnitPoint[]; coverage: FigureCoverage };
  /** FR-003. */
  monthly: { rows: MonthlyRow[]; capitalWithdrawalInRange: boolean; coverage: FigureCoverage };
  /** FR-004. */
  strategyResult: StrategyResult;
  /** FR-005. */
  shadow: ShadowPortfolio;
  /** FR-006: spec 018 FR-011 portfolio break-even next to the current AERO price. */
  aeroSellPrice: { breakEvenPriceUsd: number | null; currentAeroPriceUsd: number | null; coverage: FigureCoverage };
};

export type WalletResultDeps = {
  now: () => Date;
  readDailyValues: typeof readDailyWalletValues;
  readCashFlows: typeof readWalletCashFlows;
  /** Null when no rewards surface is published: unknown, not zero. */
  readRewards: (input: { chainId: number; walletAddress: string }) => Promise<RewardValue[] | null>;
  readReferenceKey: typeof readReferenceKey;
  /** The stored daily asset quantities; null when none are stored. */
  readAssetQuantities: (input: { chainId: number; walletAddress: string }) => Promise<StoredQuantityHistory | null>;
  /** Stored prices of several tokens; never fetched during a request. */
  readTokenPrices: (input: { chainId: number; tokenAddresses: string[]; startAt: Date; endAt: Date }) => Promise<Array<{ tokenAddress: string; pricedAt: Date; priceUsd: string }>>;
  readReferencePrices: (input: { chainId: number; tokenAddress: string; startAt: Date; endAt: Date }) => Promise<Array<{ pricedAt: Date; priceUsd: string }>>;
  getLiveSnapshot: (input: { chainId: number; walletAddress: string }) => Promise<LiveSnapshotResult | null>;
  getAeroBreakEven: (input: { chainId: number; walletAddress: string }) => Promise<PortfolioAeroBreakEvenView | null>;
  lookupSymbol: (tokenAddress: string, chainId: number) => Promise<string | null>;
};

const defaultDeps: WalletResultDeps = {
  now: () => new Date(),
  readDailyValues: readDailyWalletValues,
  readCashFlows: readWalletCashFlows,
  readRewards: readRewardValues,
  readReferenceKey,
  readAssetQuantities: readAssetQuantityHistory,
  readTokenPrices: (input) => readPrices({ ...input, storedOnly: true }),
  // Stored history only: no provider fetch and no hourly rows (accounting resolutions).
  readReferencePrices: (input) => readPrices({ chainId: input.chainId, tokenAddresses: [input.tokenAddress], startAt: input.startAt, endAt: input.endAt, storedOnly: true }),
  getLiveSnapshot: (input) => getLiveSnapshot(input).catch(() => null),
  getAeroBreakEven: async (input) => (await getPortfolioAeroBreakEven(input)).aeroBreakEven,
  lookupSymbol: async (tokenAddress, chainId) => (await getAlchemyTokenMetadata(tokenAddress, chainId))?.symbol ?? null,
};

function monthsBetween(startDay: string, endDay: string): string[] {
  const months: string[] = [];
  let [year, month] = startDay.slice(0, 7).split("-").map(Number);
  const end = endDay.slice(0, 7);
  for (;;) {
    const key = `${year}-${String(month).padStart(2, "0")}`;
    if (key > end) return months;
    months.push(key);
    month += 1;
    if (month > 12) { month = 1; year += 1; }
  }
}

/** Symbols of the tokens the live read holds: chain configuration first, then token metadata. */
async function tokenSymbols(chainId: number, result: LiveSnapshotResult | null, lookup: WalletResultDeps["lookupSymbol"]) {
  const symbols = new Map<string, string | null>();
  if (!result || result.status === "unavailable") return symbols;
  const { snapshot } = result;
  const addresses = new Set([
    ...snapshot.positions.flatMap((position) => [position.token0, position.token1]),
    ...(snapshot.basicPositions ?? []).flatMap((position) => [position.token0, position.token1]),
    ...Object.keys(snapshot.walletBalances ?? {}),
    ...listProtocolContracts({ chainId, role: "aero_token" }).map((entry) => entry.address),
  ].map((address) => address.toLowerCase()));
  const core = getSupportedChain(chainId)?.coreTokens ?? {};
  const unknown = [...addresses].filter((address) => !core[address]);
  const found = await Promise.allSettled(unknown.map((address) => lookup(address, chainId)));
  for (const address of addresses) symbols.set(address, core[address] ?? null);
  found.forEach((entry, index) => symbols.set(unknown[index], entry.status === "fulfilled" ? entry.value : null));
  return symbols;
}

function referenceLabel(chainId: number, key: string, assets: CurrentAsset[]) {
  if (key === USD_REFERENCE) return { label: "USD", assumptionCodes: [] };
  const held = assets.find((asset) => asset.assetKey === key);
  if (held) return { label: held.label, assumptionCodes: held.assumptionCodes };
  const token = referencePriceToken(chainId, key);
  const resolved = token ? resolveUnderlyingAsset(chainId, token, null) : null;
  return { label: resolved?.label ?? key, assumptionCodes: resolved?.assumptionCodes ?? [] };
}

const unavailable = (...reasonCodes: string[]): FigureCoverage => ({ state: "unavailable", reasonCodes });

function mergeCoverage(items: FigureCoverage[]): FigureCoverage {
  const reasonCodes = [...new Set(items.flatMap((item) => item.reasonCodes))].sort();
  if (items.length > 0 && items.every((item) => item.state === "unavailable")) return { state: "unavailable", reasonCodes };
  return { state: reasonCodes.length > 0 ? "partial" : "full", reasonCodes };
}

function aeroSellPrice(view: PortfolioAeroBreakEvenView | null): WalletResultResponse["aeroSellPrice"] {
  if (!view) return { breakEvenPriceUsd: null, currentAeroPriceUsd: null, coverage: unavailable("wallet_result_aero_break_even_unavailable") };
  const state = view.status === "unavailable" || view.averageBreakEvenPriceUsd === null ? "unavailable" : view.coverage;
  return {
    breakEvenPriceUsd: view.averageBreakEvenPriceUsd,
    currentAeroPriceUsd: view.currentAeroPriceUsd,
    coverage: { state, reasonCodes: [...view.reasonCodes].sort() },
  };
}

/**
 * FR-001: today's quantities from the live read joined with the stored daily history. An asset a
 * position held in the range but the wallet no longer holds is listed too; its quantity today is
 * zero only when the live read covered everything, otherwise unknown.
 */
function buildQuantityAssets(input: {
  chainId: number;
  history: StoredQuantityHistory | null;
  live: ReturnType<typeof currentAssetQuantities>;
  firstHistoryDay: string | null;
  startAt: Date;
  endAt: Date;
  days: number | null;
}): { assets: QuantityAsset[]; coverage: FigureCoverage } {
  const { history, live } = input;
  if (!history) {
    return {
      assets: live.assets.map((asset) => ({ ...asset, change: null, history: null })),
      coverage: unavailable(HISTORY_REASON.missing),
    };
  }
  const endDay = dayOf(input.endAt);
  // Full history starts at the earliest day any stored quantity changed.
  const firstStoredDay = history.tokens.flatMap((token) => token.points.map((point) => point.day)).sort()[0] ?? endDay;
  const startDay = input.days !== null ? dayOf(input.startAt) : firstStoredDay;
  const series = buildAssetQuantitySeries({ chainId: input.chainId, history, heldAssetKeys: live.assets.map((asset) => asset.assetKey), startDay, endDay });
  const byKey = new Map(series.map((item) => [item.assetKey, item]));
  const liveCovered = live.coverage.state === "full";

  const toAsset = (asset: CurrentAsset): QuantityAsset => {
    const item = byKey.get(asset.assetKey);
    return { ...asset, change: item?.change ?? null, history: item ? { points: item.points, startQuantity: item.startQuantity, endQuantity: item.endQuantity, coverage: item.coverage } : null };
  };
  const heldKeys = new Set(live.assets.map((asset) => asset.assetKey));
  const past = series.filter((item) => !heldKeys.has(item.assetKey)).map((item): QuantityAsset => {
    const token = history.tokens.find((candidate) => resolveUnderlyingAsset(input.chainId, candidate.tokenAddress, candidate.symbol).assetKey === item.assetKey);
    const resolved = token ? resolveUnderlyingAsset(input.chainId, token.tokenAddress, token.symbol) : null;
    return {
      assetKey: item.assetKey,
      label: resolved?.label ?? item.assetKey,
      quantity: liveCovered ? 0 : null,
      valueUsd: liveCovered ? 0 : null,
      assumptionCodes: resolved?.assumptionCodes ?? [],
      tokens: [],
      change: item.change,
      history: { points: item.points, startQuantity: item.startQuantity, endQuantity: item.endQuantity, coverage: item.coverage },
    };
  });
  const assets = [...live.assets.map(toAsset), ...past];
  const codes = [...history.summaryReasonCodes];
  const coverage = series.length === 0
    ? unavailable(HISTORY_REASON.assetMissing)
    : mergeCoverage([...series.map((item) => item.coverage), { state: "full", reasonCodes: codes }]);
  return { assets, coverage };
}

/** FR-005 from the stored start quantities, the stored cash flows and stored end-day prices. */
async function buildShadow(input: {
  chainId: number;
  history: StoredQuantityHistory | null;
  values: Awaited<ReturnType<typeof readDailyWalletValues>>;
  flows: Awaited<ReturnType<typeof readWalletCashFlows>>;
  reference: { key: string; priceByDay: Map<string, number> | null };
  deps: WalletResultDeps;
}): Promise<ShadowPortfolio> {
  const { history, values, flows, deps } = input;
  const first = values[0] ?? null;
  const last = values.at(-1) ?? null;
  const startDay = first?.day ?? null;
  const endDay = last?.day ?? null;
  // The price of a native flow or balance is the one of the chain's native price token.
  const nativePrice = nativePriceToken(input.chainId);
  const priceTokenOf = (token: string) => (token === NATIVE_TOKEN_ADDRESS ? nativePrice : token);
  const tokens = history && startDay && endDay
    ? [...new Set([
      ...history.tokens.filter((token) => quantityAtDay(token.points, startDay) > 0).map((token) => token.tokenAddress),
      ...flows.flatMap((flow) => (flow.tokenAddress ? [flow.tokenAddress] : [])),
    ])]
    : [];
  const priceTokens = [...new Set(tokens.flatMap((token) => { const priced = priceTokenOf(token); return priced ? [priced] : []; }))];
  const rows = endDay && priceTokens.length > 0
    ? await deps.readTokenPrices({ chainId: input.chainId, tokenAddresses: priceTokens, startAt: new Date(`${endDay}T00:00:00.000Z`), endAt: new Date(`${endDay}T23:59:59.999Z`) })
    : [];
  // A native balance takes the price of its price token; the wrapped token keeps its own row.
  const prices = rows.flatMap((row) => (nativePrice && row.tokenAddress.toLowerCase() === nativePrice ? [row, { ...row, tokenAddress: NATIVE_TOKEN_ADDRESS }] : [row]));
  return buildShadowPortfolio({
    history, startDay, endDay,
    walletValueUsd: last?.valueUsd ?? null,
    walletUnpriced: last?.unpriced === true,
    flows, prices, reference: input.reference,
  });
}

export async function getWalletResult(
  input: { chainId: number; walletAddress: string; range: OverviewRange },
  overrides: Partial<WalletResultDeps> = {},
): Promise<WalletResultResponse> {
  const deps = { ...defaultDeps, ...overrides };
  const scope = { chainId: input.chainId, walletAddress: input.walletAddress };
  const endAt = deps.now();
  const days = RANGE_DAYS[input.range];
  const startAt = days === null ? new Date(0) : new Date(endAt.getTime() - days * DAY_MS);

  const [values, flows, rewards, storedKey, live, aeroView, history] = await Promise.all([
    deps.readDailyValues({ ...scope, startAt, endAt }),
    deps.readCashFlows({ ...scope, startAt, endAt }),
    deps.readRewards(scope),
    deps.readReferenceKey(scope),
    deps.getLiveSnapshot(scope),
    deps.getAeroBreakEven(scope).catch(() => null),
    deps.readAssetQuantities(scope),
  ]);
  const symbols = await tokenSymbols(input.chainId, live, deps.lookupSymbol);
  const quantities = currentAssetQuantities({ chainId: input.chainId, result: live, symbols });

  const priceable = (key: string) => referencePriceToken(input.chainId, key) !== null;
  const choice = chooseReferenceAsset({ storedKey, priceable, assets: quantities.assets, stablecoinAssetKeys: stablecoinAssetKeys(input.chainId) });
  const priceToken = referencePriceToken(input.chainId, choice.key);
  // Prices are stored per day: the read starts at the UTC day start so the first day's price counts.
  const priceStartAt = new Date(`${dayOf(startAt)}T00:00:00.000Z`);
  const priceRows = priceToken ? await deps.readReferencePrices({ chainId: input.chainId, tokenAddress: priceToken, startAt: priceStartAt, endAt }) : [];
  const reference = { key: choice.key, priceByDay: choice.key === USD_REFERENCE ? null : dailyPriceIndex(priceRows) };

  const inRange = <T extends { occurredAt: Date }>(item: T) => item.occurredAt >= startAt && item.occurredAt <= endAt;
  const holdings = buildUnitSeries(values, reference);
  const rangeRewards = rewards === null ? null : rewards.filter(inRange);
  // The calendar is the requested range through today; full history starts at the earliest
  // snapshot or activity, and with none it is only the current month.
  const firstDay = days !== null
    ? dayOf(startAt)
    : [values[0]?.day, ...flows.map((flow) => dayOf(flow.occurredAt)), ...(rangeRewards ?? []).map((reward) => dayOf(reward.occurredAt))]
      .filter((day): day is string => Boolean(day))
      .sort()[0] ?? dayOf(endAt);
  const rows = buildMonthlyRewardsVsWithdrawals({ months: monthsBetween(firstDay, dayOf(endAt)), rewards: rangeRewards, flows, reference });
  const strategyResult = buildStrategyResult({ values, flows, reference });

  const quantityAssets = buildQuantityAssets({ chainId: input.chainId, history, live: quantities, firstHistoryDay: values[0]?.day ?? null, startAt, endAt, days });
  const shadow = await buildShadow({ chainId: input.chainId, history, values, flows, reference, deps });

  const options: ReferenceOption[] = [
    { key: USD_REFERENCE, label: "USD", assumptionCodes: [] },
    ...quantities.assets.filter((asset) => priceable(asset.assetKey))
      .map((asset) => ({ key: asset.assetKey, label: asset.label, assumptionCodes: asset.assumptionCodes })),
  ];
  if (!options.some((option) => option.key === choice.key)) options.push({ key: choice.key, ...referenceLabel(input.chainId, choice.key, quantities.assets) });

  return {
    chainId: input.chainId,
    range: input.range,
    reference: { ...choice, ...referenceLabel(input.chainId, choice.key, quantities.assets), options },
    quantities: {
      ...quantities,
      assets: quantityAssets.assets,
      historyAsOfDay: history?.asOfDay ?? null,
      history: { coverage: quantityAssets.coverage },
    },
    holdings,
    monthly: {
      rows,
      capitalWithdrawalInRange: rows.some((row) => row.capitalWithdrawal === true),
      coverage: mergeCoverage(rows.map((row) => row.coverage)),
    },
    strategyResult,
    shadow,
    aeroSellPrice: aeroSellPrice(aeroView),
  };
}

