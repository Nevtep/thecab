"use client";

import { useMemo } from "react";
import { useTranslation } from "react-i18next";

import { CabLineChart } from "@/design-system";
import { cabColors } from "@/design-system/tokens";
import { formatDateParts } from "@/i18n/formatters";

export function PoolHistoryChart(input: {
  data: Array<{
    timestamp: string;
    deployedValueUsd: number;
    residualValueUsd: number | null;
    rewardValueUsd: number;
    cumulativeRewardsUsd: number;
  }>;
  title: string;
}) {
  const { i18n, t } = useTranslation();
  const chartData = useMemo(() => {
    return input.data.map((point) => ({
      dateLabel: formatDateParts(point.timestamp, i18n.language, {
        month: "short",
        day: "numeric",
      }),
      deployedValueUsd: point.deployedValueUsd,
      residualValueUsd: point.residualValueUsd,
      cumulativeRewardsUsd: point.cumulativeRewardsUsd,
    }));
  }, [i18n.language, input.data]);

  return (
    <CabLineChart
      data={chartData}
      xKey="dateLabel"
      series={[
        { key: "deployedValueUsd", label: t("pools:chart.deployedValue"), color: cabColors.brandExtended.signalTealUi },
        { key: "residualValueUsd", label: t("pools:chart.idleValue"), color: cabColors.dataViz.orange },
        { key: "cumulativeRewardsUsd", label: t("pools:chart.cumulativeRewards"), color: cabColors.brand.cabGold },
      ]}
      title={input.title}
      height={180}
      ariaLabel={input.title}
    />
  );
}
