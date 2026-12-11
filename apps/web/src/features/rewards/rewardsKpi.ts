import { platformName } from "@/server/protocols/platform";
import { formatPercentPoints, formatTokenAmount } from "@/i18n/formatters";
import type { RewardsKpi, RewardsOverTimeBucket } from "@/features/rewards/rewards.types";

/**
 * The reward APR card has no series: each daily bucket annualizes one day and reads as a return spike.
 * A card whose note lists a breakdown has none either: the note wraps and the sparkline would cover it.
 */
export function buildKpiSeries(kpi: RewardsKpi, buckets: RewardsOverTimeBucket[]) {
  if (kpi.id === "estimatedRewardReturn") return [];
  if (kpi.breakdown && kpi.breakdown.length > 0) return [];
  return buckets.map((bucket) => {
    if (kpi.id === "rewardEvents") return bucket.rewardEventCount;
    if (kpi.id === "resolvedRewardsValue") return Number(bucket.resolvedValueUsd);
    if (kpi.id === "unresolvedExcludedValue") return Number(bucket.unresolvedExcludedValueUsd);
    return Number(bucket.claimedValueUsd);
  });
}

export function formatKpiContextValue(labelKey: string, value: string | number | null | undefined, locale: string) {
  if (value === undefined || value === null) return "";
  if (labelKey !== "rewards:kpis.ofTotal") return ` ${value}`;
  return ` ${formatShare(value, locale)}`;
}

/** A share the server sends as a decimal string ("80.6"), shown with the locale's separator ("80,6%"). */
export function formatShare(value: string | number | null | undefined, locale: string) {
  if (value === undefined || value === null) return "";
  const share = Number(value);
  return Number.isFinite(share) ? formatPercentPoints(share, locale) : `${value}%`;
}

/** Smallest amount the six displayed decimals can show. */
const SMALLEST_SHOWN = 0.000001;

export function formatPendingAmount(amount: number | null, locale: string, unavailable: string) {
  if (amount === null) return unavailable;
  return amount > 0 && amount < SMALLEST_SHOWN
    ? `<${formatTokenAmount(SMALLEST_SHOWN, locale)}`
    : formatTokenAmount(amount, locale);
}

/** Two tokens can share a symbol; their options carry the short address to stay apart. */
export function tokenOptionLabel(
  token: { tokenAddress: string; symbol: string | null },
  tokens: Array<{ tokenAddress: string; symbol: string | null }>,
) {
  if (!token.symbol) return token.tokenAddress;
  const platform = platformName(token.tokenAddress);
  if (platform) return `${token.symbol} · ${platform}`;
  return new Set(tokens.filter((other) => other.symbol === token.symbol).map((other) => other.tokenAddress)).size > 1
    ? `${token.symbol} (${token.tokenAddress.slice(0, 6)}…${token.tokenAddress.slice(-4)})`
    : token.symbol;
}
