import type { GovernanceViewModel } from "@/features/governance/governance.types";
import { formatDateTime, formatPercentPoints, formatTokenAmount, formatUsd } from "@/i18n/formatters";

export type GovernanceKpiId = keyof GovernanceViewModel["summary"] | "coverage";

type Options = { locale: string; unavailable: string; t: (key: string, options?: Record<string, unknown>) => string };

function numeric(value: string | null | undefined) {
  const parsed = value === null || value === undefined || value === "" ? Number.NaN : Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

/** Large amounts drop their decimals so they fit the card. */
function quantity(value: string | null, { locale, unavailable }: Options) {
  const parsed = numeric(value);
  if (parsed === null) return unavailable;
  return formatTokenAmount(parsed, locale, { maximumFractionDigits: Math.abs(parsed) >= 1000 ? 0 : 2 });
}

export function governanceKpiValue(viewModel: GovernanceViewModel, id: GovernanceKpiId, options: Options) {
  const { locale, unavailable, t } = options;
  const summary = viewModel.summary;
  if (id === "coverage") return t(`coverage:level.${summary.overallCoverage.coverageState}`);
  if (id === "lockExpiry") {
    const days = summary.lockExpiry.remainingDays;
    return days === null ? unavailable : formatTokenAmount(days, locale, { maximumFractionDigits: 0 });
  }
  if (id === "governanceRewardsClaimedUsd") {
    const usd = numeric(summary.governanceRewardsClaimedUsd.valueUsd);
    return usd === null ? unavailable : formatUsd(usd, locale);
  }
  if (id === "estimatedGovernanceReturn") {
    const value = numeric(summary.estimatedGovernanceReturn.value);
    return value === null ? unavailable : formatPercentPoints(value, locale);
  }
  if (id === "lockedAero") return quantity(summary.lockedAero.value, options);
  if (id === "veAeroExposure") return quantity(summary.veAeroExposure.value, options);
  return unavailable;
}

export function governanceKpiMeta(viewModel: GovernanceViewModel, id: GovernanceKpiId, { locale, unavailable, t }: Options) {
  const summary = viewModel.summary;
  if (id === "lockedAero") {
    const usd = numeric(summary.lockedAero.valueUsd);
    const value = usd === null ? unavailable : formatUsd(usd, locale);
    const { reasonCodes, asOf } = summary.lockedAero;
    return reasonCodes.includes("live_value_stale") && asOf
      ? `${value} · ${t("governance:kpis.lastRead", { time: formatDateTime(asOf, locale) })}`
      : value;
  }
  if (id === "lockExpiry") return summary.lockExpiry.expiresAt ? formatDateTime(summary.lockExpiry.expiresAt, locale) : null;
  if (id === "coverage") return t(`governance:confidence.${summary.overallCoverage.confidence}`);
  if (id === "estimatedGovernanceReturn") {
    const { reasonCodes, periodPct, periodDays } = summary.estimatedGovernanceReturn;
    if (reasonCodes[0]) return t(`coverage:reasons.${reasonCodes[0]}`);
    return periodPct == null || !periodDays
      ? null
      : t("governance:kpis.returnPeriod", { value: formatPercentPoints(periodPct, locale), days: periodDays });
  }
  return null;
}
