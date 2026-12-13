"use client";

import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";

import {
  CabBadge,
  CabButton,
  CabCard,
  CabEmptyState,
  CabErrorPanel,
  CabImpactMetricCard,
  CabLoadingPanel,
  CabStack,
  CabText,
} from "@/design-system";
import { getExplorerTokenUrl, getSupportedChain } from "@/chains/chains";
import { cabColors } from "@/design-system/tokens";
import { CoverageStatement } from "@/features/data-coverage/CoverageStatement.component";
import { DepositCoveredRangeNote } from "@/features/deposits/components/DepositCoveredRangeNote";
import { DepositDetailHeader } from "@/features/deposits/components/DepositDetailHeader";
import { DepositLifecycleTimeline } from "@/features/deposits/components/DepositLifecycleTimeline";
import { AeroBreakEvenPanel } from "@/features/deposits/components/AeroBreakEvenPanel";
import { mapAeroBreakEvenToViewModel } from "@/features/deposits/aeroBreakEven.mappers";
import { mapAssetBreakEvenToViewModel, mapCapitalBreakEvenToViewModel } from "@/features/deposits/positionBreakEven.mappers";
import { DepositPerformanceDecomposition } from "@/features/deposits/components/DepositPerformanceDecomposition";
import { DepositRangeIndicator } from "@/features/deposits/components/DepositRangeIndicator";
import { DepositStrategiesCrossLink } from "@/features/deposits/components/DepositStrategiesCrossLink";
import { DepositValueChart } from "@/features/deposits/components/DepositValueChart";
import { PendingRewardsPanel } from "@/features/rewards/components/PendingRewardsPanel";
import { buildDepositRewardsHref } from "@/features/rewards/rewards.navigation";
import type { DepositDetailResponse } from "@/features/deposits/deposits.types";
import { getDepositCoverageLabelKey, mapDepositDetailResponseToViewModel } from "@/features/deposits/deposits.mappers";

type DepositDetailComponentProps = {
  screenState: "loading" | "error" | "empty" | "ready";
  response: DepositDetailResponse | null;
  errorCode: string | null;
  locale: string;
  onRetry: () => void;
  onClose?: () => void;
  /** The position cockpit of an open concentrated deposit (spec 020 FR-011), rendered by the container. */
  cockpit?: (deposit: DepositDetailResponse["deposit"]) => ReactNode;
  /**
   * Inside the Positions detail (spec 019 FR-015): the shared header and results block already show the header,
   * the headline figures and the spec 018 blocks, so only the deposit-specific sections render here.
   */
  embedded?: boolean;
  /** The range share (spec 019 FR-008a), shown with the range indicator. */
  rangeShare?: ReactNode;
};

function explorerUrl(chainId: number, tokenId: string | null) {
  if (!tokenId) return null;
  const positionManagerAddress = getSupportedChain(chainId)?.aerodromePositionManagerAddress ?? null;
  return positionManagerAddress ? getExplorerTokenUrl(chainId, positionManagerAddress, tokenId) : null;
}

export function DepositDetailComponent(input: DepositDetailComponentProps) {
  const { t } = useTranslation(["deposits", "rewards", "coverage"]);
  const label = (key: string, fallback: string) => t(key, { defaultValue: fallback }) ?? fallback;

  if (input.screenState === "loading") {
    return <CabLoadingPanel label={label("detail.loading", "Loading deposit detail…")} />;
  }

  if (input.screenState === "error") {
    return (
      <CabErrorPanel
        title={label("detail.error.title", "We couldn’t load this deposit")}
        description={label("detail.error.description", "Please retry.")}
        retryLabel={label("list.error.actionLabel", "Try again")}
        onRetry={input.onRetry}
      />
    );
  }

  if (input.screenState === "empty" || !input.response) {
    return (
      <CabEmptyState
        title={label("detail.empty.title", "Deposit not found")}
        description={label("detail.empty.description", "This deposit is no longer available in the analyzed set.")}
      />
    );
  }

  const deposit = input.response.deposit;
  const depositExplorerUrl = explorerUrl(input.response.chainId, deposit.tokenId);
  const viewModel = mapDepositDetailResponseToViewModel({
    response: input.response,
    locale: input.locale,
    translate: (key, options) => t(key, { defaultValue: options?.defaultValue ?? key }),
  });

  return (
    <CabStack gap="$4">
      {input.embedded ? null : <DepositDetailHeader
        title={viewModel.header.title}
        subtitle={viewModel.header.subtitle}
        statusLabel={viewModel.header.statusLabel}
        tokenIdLabel={viewModel.header.tokenIdLabel}
        explorerUrl={depositExplorerUrl}
        viewInExplorerLabel={viewModel.actions.viewInExplorerLabel}
        rewardsHref={buildDepositRewardsHref(deposit.depositId)}
        viewRewardsLabel={t("navigation:items.rewards")}
        closeLabel={viewModel.actions.closeLabel}
        onClose={input.onClose}
      />}

      <CoverageStatement
        state={deposit.coverageStatus}
        levelLabel={t(getDepositCoverageLabelKey(deposit.coverageStatus), { defaultValue: deposit.coverageStatus })}
        reasons={deposit.coverageReasonCodes.map((code) => t(`coverage:reasons.${code}`, { defaultValue: code }))}
      />

      {input.cockpit?.(deposit) ?? null}

      {input.embedded ? null : <CabStack row gap="$3" flexWrap="wrap">
        <CabImpactMetricCard
          label={viewModel.kpis.currentValueLabel}
          value={viewModel.kpis.currentValueValue}
          meta={viewModel.kpis.currentValueMeta}
          iconName="dashboard"
          accentColor={cabColors.brand.electricBlue}
          size="compact"
        />
        <CabImpactMetricCard
          label={viewModel.kpis.totalReturnLabel}
          value={viewModel.kpis.totalReturnValue}
          meta={viewModel.kpis.totalReturnMeta}
          iconName="activity"
          accentColor={cabColors.brandExtended.signalTealRaw}
          size="compact"
        />
      </CabStack>}

      <CabCard density="spacious">
        <CabStack gap="$2">
          <CabText variant="label">{viewModel.secondaryStatsTitle}</CabText>
          <CabStack row gap="$3" flexWrap="wrap">
            {viewModel.secondaryStats.map((stat) => stat.emphasized ? (
              <CabStack key={stat.key} row gap="$2" alignItems="center">
                <CabText variant="caption">{stat.label}:</CabText>
                <CabBadge tone={stat.tone ?? "neutral"}>{stat.value}</CabBadge>
              </CabStack>
            ) : (
              <CabText key={stat.key} variant="caption">{stat.label}: {stat.value}</CabText>
            ))}
          </CabStack>
        </CabStack>
      </CabCard>

      <PendingRewardsPanel pending={input.response.pending} locale={input.locale} />

      <DepositCoveredRangeNote
        title={viewModel.coveredRange.title}
        value={viewModel.coveredRange.value}
        hint={viewModel.coveredRange.hint}
      />

      {viewModel.range ? (
        <DepositRangeIndicator
          title={viewModel.range.title}
          lowerLabel={viewModel.range.lowerLabel}
          upperLabel={viewModel.range.upperLabel}
          stateLabel={viewModel.range.stateLabel}
          stateTone={viewModel.range.stateTone}
        />
      ) : null}
      {input.rangeShare ?? null}

      <DepositValueChart
        chart={viewModel.valueChart}
        locale={input.locale}
        title={viewModel.valueChartCopy.title}
        gapTitle={viewModel.valueChartCopy.gapTitle}
        gapDescription={viewModel.valueChartCopy.gapDescription}
      />

      <DepositLifecycleTimeline
        events={viewModel.lifecycle.events}
        title={viewModel.lifecycle.title}
        emptyLabel={viewModel.lifecycle.emptyLabel}
        movementLabels={viewModel.lifecycle.movementLabels}
      />

      <DepositPerformanceDecomposition viewModel={viewModel.decomposition} />

      {input.embedded ? null : <AeroBreakEvenPanel
        viewModel={mapAeroBreakEvenToViewModel({
          block: deposit.aeroBreakEven,
          ns: "deposits",
          locale: input.locale,
          translate: (key, options) => t(key, options ?? {}),
        })}
      />}

      {/* Also embedded: the Positions detail mounts this component and shows no other copy of these panels. */}
      {(
        <>
          {/* Asset break-even is for closed deposits (spec 018 FR-014); the capital one is for every deposit (FR-015). */}
          {deposit.status === "closed" ? <AeroBreakEvenPanel
            viewModel={mapAssetBreakEvenToViewModel({
              block: deposit.assetBreakEven,
              ns: "deposits",
              locale: input.locale,
              translate: (key, options) => t(key, options ?? {}),
            })}
          /> : null}
          <AeroBreakEvenPanel
            viewModel={mapCapitalBreakEvenToViewModel({
              block: deposit.capitalBreakEven,
              ns: "deposits",
              locale: input.locale,
              translate: (key, options) => t(key, options ?? {}),
            })}
          />
        </>
      )}

      {viewModel.strategyCrossLink ? (
        <DepositStrategiesCrossLink
          title={viewModel.strategyCrossLink.title}
          description={viewModel.strategyCrossLink.description}
          actionLabel={viewModel.strategyCrossLink.actionLabel}
          rewardsActionLabel={t("navigation:items.rewards")}
          depositId={deposit.depositId}
          strategyId={viewModel.strategyCrossLink.strategyId}
        />
      ) : null}

      <CabStack row gap="$2" flexWrap="wrap">
        {depositExplorerUrl ? (
          <CabButton
            tone="warning"
            onPress={() => {
              window.open(depositExplorerUrl, "_blank", "noopener,noreferrer");
            }}
          >
            {viewModel.actions.viewInExplorerLabel}
          </CabButton>
        ) : null}
        {input.onClose ? (
          <CabButton tone="secondary" onPress={input.onClose}>
            {viewModel.actions.closeLabel}
          </CabButton>
        ) : null}
      </CabStack>
    </CabStack>
  );
}
