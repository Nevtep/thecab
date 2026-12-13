/**
 * Stored daily quantity per asset (spec 022 FR-001 series and change, FR-005 start quantities).
 * Pure: reads the `asset_quantities` read model rows the analysis stored (spec 017 FR-012); the
 * request never rebuilds a quantity and never reads a price here.
 */
import { resolveUnderlyingAsset } from "./underlying-assets";
import type { CoverageState, FigureCoverage } from "./wallet-result.calc";

export type QuantityPoint = { day: string; quantity: number; walletQuantity: number; positionQuantity: number };

export type StoredTokenQuantities = {
  tokenAddress: string;
  symbol: string | null;
  decimals: number;
  points: QuantityPoint[];
  reasonCodes: string[];
};

export type StoredQuantityHistory = {
  chainId: number;
  /** Last UTC day the stored quantities stand for. */
  asOfDay: string;
  summaryReasonCodes: string[];
  tokens: StoredTokenQuantities[];
};

export const HISTORY_REASON = {
  missing: "asset_quantity_history_missing",
  assetMissing: "asset_quantity_history_asset_missing",
  notCurrent: "asset_quantity_history_not_current",
} as const;

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const strings = (value: unknown) => (Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : []);

function parsePoints(value: unknown): QuantityPoint[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    if (!isRecord(item) || typeof item.day !== "string") return [];
    const { quantity, walletQuantity, positionQuantity } = item;
    if (typeof quantity !== "number" || typeof walletQuantity !== "number" || typeof positionQuantity !== "number") return [];
    return [{ day: item.day, quantity, walletQuantity, positionQuantity }];
  }).sort((left, right) => left.day.localeCompare(right.day));
}

/** Null when no analysis stored quantities for this wallet and chain: unknown, not zero. */
export function parseAssetQuantityRows(chainId: number, rows: Array<Record<string, unknown>> | null): StoredQuantityHistory | null {
  if (!rows) return null;
  const summary = rows.find((row) => typeof row.asOfDay === "string");
  if (!summary) return null;
  const tokens = rows.flatMap((row): StoredTokenQuantities[] => {
    if (row.chainId !== chainId || typeof row.tokenAddress !== "string" || typeof row.decimals !== "number") return [];
    return [{
      tokenAddress: row.tokenAddress.toLowerCase(),
      symbol: typeof row.symbol === "string" ? row.symbol : null,
      decimals: row.decimals,
      points: parsePoints(row.points),
      reasonCodes: strings(row.reasonCodes),
    }];
  });
  return { chainId, asOfDay: summary.asOfDay as string, summaryReasonCodes: strings(summary.reasonCodes), tokens };
}

/** Quantity at the end of a UTC day: the last stored point on or before it; zero before the first. */
export function quantityAtDay(points: QuantityPoint[], day: string): number {
  let quantity = 0;
  for (const point of points) {
    if (point.day > day) break;
    quantity = point.quantity;
  }
  return quantity;
}

const sorted = (codes: Iterable<string>) => [...new Set(codes)].sort();
const coverageOf = (codes: Iterable<string>, state?: CoverageState): FigureCoverage => {
  const reasonCodes = sorted(codes);
  return { state: state ?? (reasonCodes.length > 0 ? "partial" : "full"), reasonCodes };
};

export type AssetQuantityChange = "up" | "down" | "flat";

/** Flat when the two quantities differ only by rounding noise. */
export function quantityChange(start: number, end: number): AssetQuantityChange {
  const tolerance = 1e-9 * Math.max(Math.abs(start), Math.abs(end), 1e-12);
  if (Math.abs(end - start) <= tolerance) return "flat";
  return end > start ? "up" : "down";
}

export type AssetQuantitySeries = {
  assetKey: string;
  points: Array<{ day: string; quantity: number }>;
  startQuantity: number | null;
  endQuantity: number | null;
  change: AssetQuantityChange | null;
  coverage: FigureCoverage;
};

const DAY_MS = 24 * 60 * 60 * 1000;
function daysBetween(startDay: string, endDay: string) {
  const days: string[] = [];
  for (let time = Date.parse(`${startDay}T00:00:00.000Z`); time <= Date.parse(`${endDay}T00:00:00.000Z`); time += DAY_MS) {
    days.push(new Date(time).toISOString().slice(0, 10));
  }
  return days;
}

/**
 * FR-001: the daily series of each underlying asset over a range, and its change. Tokens are grouped
 * by the same explicit mapping the live quantities use. The series stops at the last day the
 * analysis stored; a range that goes past it is `partial`, never carried forward. `heldAssetKeys` are
 * the assets held now; an asset also counts when a position held it on a day of the range.
 */
export function buildAssetQuantitySeries(input: {
  chainId: number;
  history: StoredQuantityHistory;
  heldAssetKeys: string[];
  startDay: string;
  endDay: string;
}): AssetQuantitySeries[] {
  const { history } = input;
  const byAsset = new Map<string, StoredTokenQuantities[]>();
  for (const token of history.tokens) {
    const { assetKey } = resolveUnderlyingAsset(input.chainId, token.tokenAddress, token.symbol);
    byAsset.set(assetKey, [...(byAsset.get(assetKey) ?? []), token]);
  }
  const heldInPosition = (tokens: StoredTokenQuantities[]) =>
    tokens.some((token) => token.points.some((point) => point.day <= input.endDay && point.positionQuantity > 0));
  const lastDay = history.asOfDay < input.endDay ? history.asOfDay : input.endDay;
  const days = input.startDay <= lastDay ? daysBetween(input.startDay, lastDay) : [];

  const series: AssetQuantitySeries[] = [];
  for (const assetKey of new Set([...input.heldAssetKeys, ...[...byAsset].filter(([, tokens]) => heldInPosition(tokens)).map(([key]) => key)])) {
    const tokens = byAsset.get(assetKey);
    if (!tokens || days.length === 0) {
      series.push({ assetKey, points: [], startQuantity: null, endQuantity: null, change: null, coverage: coverageOf([HISTORY_REASON.assetMissing], "unavailable") });
      continue;
    }
    const points = days.map((day) => ({ day, quantity: tokens.reduce((total, token) => total + quantityAtDay(token.points, day), 0) }));
    const codes = new Set(tokens.flatMap((token) => token.reasonCodes));
    if (history.asOfDay < input.endDay) codes.add(HISTORY_REASON.notCurrent);
    const startQuantity = points[0].quantity;
    const endQuantity = points[points.length - 1].quantity;
    series.push({ assetKey, points, startQuantity, endQuantity, change: quantityChange(startQuantity, endQuantity), coverage: coverageOf(codes) });
  }
  return series;
}
