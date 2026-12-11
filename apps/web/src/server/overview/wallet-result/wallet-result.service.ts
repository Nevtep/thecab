/**
 * Wallet result in underlying assets (spec 022). History and accounting come from stored rows only
 * (FR-008); current quantities and the AERO price come from the shared live read.
 */
import { getSupportedChain, usdStablecoinAddresses } from "@/chains/chains";
import { getLiveSnapshot, type LiveSnapshotResult } from "@/server/live/snapshot";
import type { OverviewRange } from "@/server/overview/overview.types";
import { getPortfolioAeroBreakEven } from "@/server/overview/aeroBreakEven";
import { readPrices } from "@/server/prices/price-store";
import { getAlchemyTokenMetadata } from "@/server/providers/alchemy/getTokenMetadata";
import { listProtocolContracts } from "@/server/protocols/registry";
import type { PortfolioAeroBreakEvenView } from "@/server/deposits/aeroBreakEven";

import { currentAssetQuantities, type CurrentAsset } from "./live-quantities";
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

export type WalletResultResponse = {
  chainId: number;
  range: OverviewRange;
  reference: ReferenceChoice & { label: string; assumptionCodes: string[]; options: ReferenceOption[] };
  /** FR-001: quantities today; the daily series and the range change need stored quantity history. */
  quantities: {
    asOf: string | null;
    assets: Array<CurrentAsset & { change: "up" | "down" | "flat" | null }>;
    coverage: FigureCoverage;
    history: { coverage: FigureCoverage };
  };
  /** FR-002. */
  holdings: { today: UnitPoint | null; points: UnitPoint[]; coverage: FigureCoverage };
  /** FR-003. */
  monthly: { rows: MonthlyRow[]; capitalWithdrawalInRange: boolean; coverage: FigureCoverage };
  /** FR-004. */
  strategyResult: StrategyResult;
  /** FR-005. */
  shadow: {
    walletValueUsd: number | null;
    walletUnits: number | null;
    shadowValueUsd: number | null;
    shadowUnits: number | null;
    differenceUsd: number | null;
    differenceUnits: number | null;
    coverage: FigureCoverage;
  };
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

export async function getWalletResult(
  input: { chainId: number; walletAddress: string; range: OverviewRange },
  overrides: Partial<WalletResultDeps> = {},
): Promise<WalletResultResponse> {
  const deps = { ...defaultDeps, ...overrides };
  const scope = { chainId: input.chainId, walletAddress: input.walletAddress };
  const endAt = deps.now();
  const days = RANGE_DAYS[input.range];
  const startAt = days === null ? new Date(0) : new Date(endAt.getTime() - days * DAY_MS);

  const [values, flows, rewards, storedKey, live, aeroView] = await Promise.all([
    deps.readDailyValues({ ...scope, startAt, endAt }),
    deps.readCashFlows({ ...scope, startAt, endAt }),
    deps.readRewards(scope),
    deps.readReferenceKey(scope),
    deps.getLiveSnapshot(scope),
    deps.getAeroBreakEven(scope).catch(() => null),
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
      // No stored per-asset quantity history exists yet (spec 017 FR-012), so no range change.
      assets: quantities.assets.map((asset) => ({ ...asset, change: null })),
      history: { coverage: unavailable("asset_quantity_history_not_stored") },
    },
    holdings,
    monthly: {
      rows,
      capitalWithdrawalInRange: rows.some((row) => row.capitalWithdrawal === true),
      coverage: mergeCoverage(rows.map((row) => row.coverage)),
    },
    strategyResult,
    shadow: {
      walletValueUsd: holdings.today?.valueUsd ?? null,
      walletUnits: holdings.today?.units ?? null,
      shadowValueUsd: null,
      shadowUnits: null,
      differenceUsd: null,
      differenceUnits: null,
      // The start token quantities need stored per-token quantity history; never estimated.
      coverage: unavailable("shadow_start_quantities_not_stored"),
    },
    aeroSellPrice: aeroSellPrice(aeroView),
  };
}

