import { platformName } from "@/server/protocols/platform";
import { formatTokenAmount } from "@/i18n/formatters";
import type { RewardsKpi, RewardsOverTimeBucket } from "@/features/rewards/rewards.types";

/** The reward APR card has no series: each daily bucket annualizes one day and reads as a return spike. */
export function buildKpiSeries(kpi: RewardsKpi, buckets: RewardsOverTimeBucket[]) {
  if (kpi.id === "estimatedRewardReturn") return [];
  return buckets.map((bucket) => {
    if (kpi.id === "rewardEvents") return bucket.rewardEventCount;
    if (kpi.id === "resolvedRewardsValue") return Number(bucket.resolvedValueUsd);
    if (kpi.id === "unresolvedExcludedValue") return Number(bucket.unresolvedExcludedValueUsd);
    return Number(bucket.claimedValueUsd);
  });
}

export function formatKpiContextValue(labelKey: string, value: string | number | null | undefined) {
  if (value === undefined || value === null) return "";
  return labelKey === "rewards:kpis.ofTotal" ? ` ${value}%` : ` ${value}`;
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
