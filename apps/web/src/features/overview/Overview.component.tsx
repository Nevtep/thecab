"use client";

import { sumUsd } from "@/server/analysis/engine-v2/accounting/money";
import { hasReadableAnalysis, readableAnalysisStatus } from "@/analysis/analysisStatus";
import { useRouter } from "next/navigation";
import { useMemo, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";

import {
  CabAnalysisCta,
  CabAnalysisStatusBadge,
  CabBadge,
  CabButton,
  CabCard,
  CabDashboardGrid,
  CabEmptyState,
  CabErrorPanel,
  CabIcon,
  CabLoadingPanel,
  CabSectionHeader,
  CabSidebar,
  CabSidebarNavItem,
  CabStack,
  CabSwitch,
  CabText,
  CabTopNav,
  CabTooltip,
  CabImpactMetricCard,
  ConnectedShell,
} from "@/design-system";
import { formatDateTime, formatDecimalAmount, formatPercent, formatRelativeTime, formatUsd, formatUsdValue } from "@/i18n/formatters";
import { getExplorerBaseUrl } from "@/chains/chains";

import { coverageStatement } from "@/features/data-coverage/coverageStatement";
import {
  formatWalletAddressLabel,
  getOverviewAnalysisAction,
  getOverviewCoverageReasonLabelKeys,
  getOverviewNavigationItems,
  getOverviewTrustBadgeTone,
  getOverviewTrustReasonLabelKeys,
  getOverviewTrustStatusLabelKey,
  mapOverviewAnalysisStatusToBadgeStatus,
} from "@/features/overview/overview.mappers";
import { CapitalAllocationSection } from "@/features/overview/CapitalAllocationSection";
import { OverviewBalanceCheck } from "@/features/overview/OverviewBalanceCheck";
import { CapitalBreakEven } from "@/features/overview/CapitalBreakEven";
import { PortfolioAeroBreakEven } from "@/features/overview/PortfolioAeroBreakEven";
import type { PortfolioAeroBreakEvenView } from "@/server/deposits/aeroBreakEven";
import { WalletResultCard } from "@/features/overview/wallet-result/WalletResultCard";
import type { WalletResultResponse } from "@/server/overview/wallet-result/wallet-result.service";
import type { BalanceCheckResponse } from "@/server/overview/balanceCheck";
import { LockedAeroSection } from "@/features/overview/LockedAeroSection";
import { WalletChainsSection } from "@/features/overview/wallet-chains/WalletChainsSection";
import { ProtocolPositionsSection } from "@/features/overview/ProtocolPositionsSection";
import { portfolioEvolutionSeriesMeta } from "@/features/overview/portfolio-evolution/portfolioEvolution.meta";
import { buildPortfolioEvolutionModel } from "@/features/overview/portfolio-evolution/portfolioEvolution.utils";
import { PortfolioEvolutionSection } from "@/features/overview/portfolio-evolution/PortfolioEvolutionSection.component";
import type { OverviewRange, OverviewViewModel } from "@/features/overview/overview.types";
import { SUPPORTED_CHAIN_ID } from "@/wallet/supportedChains";

import type { WalletChainHoldings } from "@/server/live/multichain";

import styles from "./Overview.module.css";

type OverviewComponentProps = {
  walletAddress: string | null;
  /** Live positions and locks of every supported chain (F6-T4). */
  walletChains?: WalletChainHoldings;
  chainId: number | null;
  walletStatus: "connected" | "connecting" | "reconnecting" | "disconnected";
  isConnected: boolean;
  isSupportedChain: boolean;
  range: OverviewRange;
  shellViewModel: OverviewViewModel | null;
  overviewViewModel: OverviewViewModel | null;
  chartViewModel: OverviewViewModel | null;
  activityViewModel: OverviewViewModel["activity"] | null;
  protocolPositionsViewModel: OverviewViewModel | null;
  balanceCheck: BalanceCheckResponse | null;
  /** Wallet-wide AERO break-even (spec 018 FR-011); null without manual deposits. */
  aeroBreakEven?: PortfolioAeroBreakEvenView | null;
  /** Wallet result in underlying assets (spec 022 FR-009); links to its detail screen. */
  walletResult?: WalletResultResponse | null;
  visibleAssetRows: OverviewViewModel["assets"]["rows"];
  hiddenAssetRows: OverviewViewModel["assets"]["rows"];
  showHiddenAssets: boolean;
  showUnpricedAssets: boolean;
  showDustAssets: boolean;
  analysis: OverviewViewModel["analysis"] | null;
  isShellLoading: boolean;
  isOverviewSectionsLoading: boolean;
  isChartLoading: boolean;
  isChartRefreshing: boolean;
  isActivityLoading: boolean;
  isProtocolPositionsLoading: boolean;
  isRefreshing: boolean;
  isStartingAnalysis: boolean;
  errorCode: string | null;
  sectionsErrorCode: string | null;
  chartErrorCode: string | null;
  activityErrorCode: string | null;
  protocolPositionsErrorCode: string | null;
  isWarmingSnapshots: boolean;
  onConnect: () => void;
  onDisconnect: () => void;
  onSwitchChain: () => void;
  onRefresh: () => void;
  onStartAnalysis: (mode: "full_history" | "incremental") => void;
  onRangeChange: (range: OverviewRange) => void;
  onToggleHiddenAssets: (checked: boolean) => void;
  onToggleUnpricedAssets: (checked: boolean) => void;
  onToggleDustAssets: (checked: boolean) => void;
};

function sumKnownUsd(values: Array<number | null | undefined>) {
  const knownValues = values.filter((value): value is number => typeof value === "number");

  if (knownValues.length === 0) {
    return null;
  }

  return sumUsd(knownValues);
}

function buildTransactionExplorerUrl(txHash: string | null, chainId: number | null) {
  if (!txHash || !chainId) {
    return null;
  }

  return `${getExplorerBaseUrl(chainId)}/tx/${txHash}`;
}

function buildCoverageMessage(
  status: OverviewViewModel["coverage"]["status"],
  reasonCodes: OverviewViewModel["coverage"]["reasonCodes"] | null,
  translate: (key: string) => string,
) {
  const reasonLabels = getOverviewCoverageReasonLabelKeys(reasonCodes).map((labelKey) => translate(labelKey));

  return coverageStatement(status, translate(`coverage:status.${status}`), reasonLabels).text;
}

function buildSourceSubtitle(
  source: OverviewViewModel["summary"]["source"],
  coverageStatus: OverviewViewModel["coverage"]["status"],
  reasonCodes: OverviewViewModel["summary"]["coverageReasonCodes"],
  translate: (key: string) => string,
) {
  return [
    translate(`overview:sources.${source}`),
    buildCoverageMessage(coverageStatus, reasonCodes, translate),
  ].join(" · ");
}

function buildExclusionMessage(
  summary: OverviewViewModel["metrics"]["exclusions"] | null,
  translate: (key: string, options?: Record<string, unknown>) => string,
  locale: string,
) {
  if (!summary) {
    return null;
  }

  const reasonLabels = summary.reasonCodes.map((reasonCode) => translate(`coverage:reasons.${reasonCode}`));

  return [
    translate("assets.exclusionsSummary", {
      count: summary.excludedAssetCount,
      value:
        summary.excludedValueUsd === null
          ? translate("states.unavailableValue")
          : formatUsd(summary.excludedValueUsd, locale),
    }),
    ...reasonLabels,
  ].join(" · ");
}

function isDustValueRow(row: OverviewViewModel["assets"]["rows"][number]) {
  return row.trustReasonCodes.includes("zeroOrDustValue");
}

function renderAssetRows(
  rows: OverviewViewModel["assets"]["rows"],
  input: {
    locale: string;
    translate: (key: string, options?: Record<string, unknown>) => string;
  },
) {
  return rows.map((row) => {
    const hasCurrentSpotPrice = row.priceUsd !== null;
    const displayedTrustStatus = !hasCurrentSpotPrice && row.trustStatus === "priced"
      ? "unknown"
      : row.trustStatus;
    const trustStatusLabel = input.translate(getOverviewTrustStatusLabelKey(displayedTrustStatus));
    const trustReasonLabels = getOverviewTrustReasonLabelKeys(
      !hasCurrentSpotPrice
        ? row.trustReasonCodes.filter((reasonCode) => reasonCode !== "hasReliablePrice")
        : row.trustReasonCodes,
    ).map((labelKey) => input.translate(labelKey));

    return (
      <CabCard key={`${row.tokenAddress ?? row.symbol}-${row.balance}-${row.isHiddenByDefault}`} density="default">
        <CabStack gap="$2">
          <CabStack row justifyContent="space-between" alignItems="center" gap="$3">
            <CabStack gap="$1">
              <CabStack row alignItems="center" gap="$2" flexWrap="wrap">
                <CabText variant="label">{row.symbol}</CabText>
                <CabTooltip label={trustReasonLabels.join(" · ") || trustStatusLabel}>
                  <span>
                    <CabBadge tone={getOverviewTrustBadgeTone(displayedTrustStatus)} size="sm">
                      {trustStatusLabel}
                    </CabBadge>
                  </span>
                </CabTooltip>
                {row.isHiddenByDefault ? (
                  <CabBadge tone="warning" size="sm">
                    {input.translate("assets.hiddenByDefault")}
                  </CabBadge>
                ) : null}
              </CabStack>
              <CabText variant="caption" fontSize={12}>
                {row.name ?? input.translate("states.unavailableValue")}
              </CabText>
              <CabText variant="caption" fontSize={12}>
                {formatDecimalAmount(row.balance, input.locale, input.translate("states.unavailableValue"))}
              </CabText>
            </CabStack>
            <CabStack alignItems="flex-end" gap="$1">
              <CabText variant="label">
                {formatUsdValue(row.priceUsd, input.locale, input.translate("states.unavailableValue"))}
              </CabText>
              <CabText variant="caption" fontSize={12}>
                {row.valueUsd === null
                  ? input.translate("assets.priceUnavailable")
                  : input.translate("assets.positionValue", { value: formatUsd(row.valueUsd, input.locale) })}
              </CabText>
              <CabText variant="caption" fontSize={12}>
                {row.movement24hPct !== null
                  ? input.translate("assets.change24h", { value: formatPercent(row.movement24hPct, input.locale) })
                  : row.movement7dPct !== null
                    ? input.translate("assets.change7d", { value: formatPercent(row.movement7dPct, input.locale) })
                    : input.translate("coverage:reasons.missingPrices")}
              </CabText>
            </CabStack>
          </CabStack>
          {trustReasonLabels.length > 0 ? (
            <CabText variant="caption" fontSize={12}>
              {input.translate("assets.trustReasons", { reasons: trustReasonLabels.join(" · ") })}
            </CabText>
          ) : null}
        </CabStack>
      </CabCard>
    );
  });
}

function buildProtocolCoverageMessage(
  status: OverviewViewModel["protocolPositions"]["coverageStatus"],
  reasonCodes: OverviewViewModel["protocolPositions"]["coverageReasonCodes"],
  translate: (key: string) => string,
) {
  const reasonLabels = getOverviewCoverageReasonLabelKeys(reasonCodes).map((labelKey) => translate(labelKey));

  return [translate(`protocolPositions.coverageStatus.${status}`), ...reasonLabels].join(" · ");
}

export function OverviewComponent({
  walletAddress,
  walletChains,
  chainId,
  walletStatus,
  isConnected,
  isSupportedChain,
  range,
  shellViewModel,
  overviewViewModel,
  chartViewModel,
  activityViewModel,
  protocolPositionsViewModel,
  balanceCheck,
  aeroBreakEven = null,
  walletResult = null,
  visibleAssetRows,
  hiddenAssetRows,
  showHiddenAssets,
  showUnpricedAssets,
  showDustAssets,
  analysis,
  isShellLoading,
  isOverviewSectionsLoading,
  isChartLoading,
  isChartRefreshing,
  isActivityLoading,
  isProtocolPositionsLoading,
  isRefreshing,
  isStartingAnalysis,
  errorCode,
  sectionsErrorCode,
  chartErrorCode,
  activityErrorCode,
  protocolPositionsErrorCode,
  isWarmingSnapshots,
  onConnect,
  onDisconnect,
  onSwitchChain,
  onRefresh,
  onStartAnalysis,
  onRangeChange,
  onToggleHiddenAssets,
  onToggleUnpricedAssets,
  onToggleDustAssets,
}: OverviewComponentProps) {
  const router = useRouter();
  const { t, i18n } = useTranslation(["overview", "navigation", "analysis", "coverage", "charts", "trust", "wallet"]);
  const isHydrated = useSyncExternalStore(
    () => () => undefined,
    () => true,
    () => false,
  );

  const locale = i18n.language;
  const isWalletPending = walletStatus === "connecting" || walletStatus === "reconnecting";
  const portfolioEvolutionModel = useMemo(
    () => chartViewModel
      ? buildPortfolioEvolutionModel({
          viewModel: chartViewModel,
          activity: activityViewModel,
          range,
          locale,
        })
      : null,
    [activityViewModel, chartViewModel, locale, range],
  );

  if (!isHydrated) {
    return (
      <section data-overview-root>
        <CabLoadingPanel label={t("states.loadingTitle")} />
      </section>
    );
  }

  if (!isConnected && !isWalletPending) {
    return (
      <section data-overview-root>
        <CabEmptyState
          title={t("states.disconnectedTitle")}
          description={t("states.disconnectedDescription")}
          actionLabel={t("actions.connectWallet")}
          onAction={onConnect}
        />
      </section>
    );
  }

  if (!isSupportedChain) {
    return (
      <section data-overview-root>
        <CabEmptyState
          title={t("states.unsupportedChainTitle")}
          description={t("states.unsupportedChainDescription")}
          actionLabel={t("actions.switchNetwork")}
          onAction={onSwitchChain}
        />
      </section>
    );
  }

  if (!shellViewModel && !overviewViewModel && errorCode) {
    return (
      <section data-overview-root>
        <CabErrorPanel
          title={t("states.providerFailureTitle")}
          description={t(`states.errors.${errorCode}`, { defaultValue: t("states.providerFailureDescription") })}
          retryLabel={t("actions.refresh")}
          onRetry={onRefresh}
        />
      </section>
    );
  }

  if (!shellViewModel && !overviewViewModel && !isShellLoading && !isOverviewSectionsLoading && !isWalletPending) {
    return (
      <section data-overview-root>
        <CabEmptyState
          title={t("states.emptyTitle")}
          description={t("states.emptyDescription")}
          actionLabel={t("actions.refresh")}
          onAction={onRefresh}
        />
      </section>
    );
  }

  const baseViewModel = overviewViewModel ?? shellViewModel;
  const resolvedProtocolPositionsViewModel = protocolPositionsViewModel;
  const resolvedChartViewModel = chartViewModel;
  const isInitialShellLoading = isWalletPending || (isShellLoading && !baseViewModel);
  const isInitialSectionsLoading = isWalletPending || (isOverviewSectionsLoading && !overviewViewModel);
  const isInitialChartLoading = isWalletPending || (isChartLoading && !resolvedChartViewModel);
  const isInitialActivityLoading = isWalletPending || (isActivityLoading && !activityViewModel);
  const isInitialProtocolPositionsLoading =
    isWalletPending || (isProtocolPositionsLoading && !resolvedProtocolPositionsViewModel);
  const resolvedShellViewModel = baseViewModel as OverviewViewModel;
  const pageCoverageMessage = baseViewModel
    ? buildCoverageMessage(
        baseViewModel.coverage.status,
        baseViewModel.coverage.reasonCodes,
        t,
      )
    : t("states.loadingTitle");
  const activeAnalysis = analysis ?? baseViewModel?.analysis ?? {
    status: "not_analyzed",
    runId: null,
    stage: "idle",
    progressPct: 0,
    lastSuccessfulRunAt: null,
    lastUpdatedAt: null,
    lastError: null,
  };
  const analysisStatusLabel = t(`analysis:status.${activeAnalysis.status}`);
  const formattedWalletAddress = walletAddress ? formatWalletAddressLabel(walletAddress) : t("states.unavailableValue");
  const openTransactionLabel = t("activity.openInExplorer");
  const navigationItems = getOverviewNavigationItems(readableAnalysisStatus(activeAnalysis) ?? "not_analyzed");
  const analysisAction = getOverviewAnalysisAction(activeAnalysis.status);
  const isHistoricalAnalysisReady = hasReadableAnalysis(activeAnalysis);
  const showHistoricalAnalysisCards = isHistoricalAnalysisReady;
  const exclusionMessage = buildExclusionMessage(overviewViewModel?.metrics.exclusions ?? null, t, locale);
  const visibleRenderableRows = visibleAssetRows.filter((row) => {
    if (!showUnpricedAssets && row.priceUsd === null) {
      return false;
    }

    if (!showDustAssets && isDustValueRow(row)) {
      return false;
    }

    return true;
  });
  const hiddenRenderableRows = hiddenAssetRows.filter((row) => {
    if (!showUnpricedAssets && row.priceUsd === null) {
      return false;
    }

    if (!showDustAssets && isDustValueRow(row)) {
      return false;
    }

    return true;
  });
  const protocolPositionsCoverageMessage = protocolPositionsViewModel
    ? buildProtocolCoverageMessage(
        protocolPositionsViewModel.protocolPositions.coverageStatus,
        protocolPositionsViewModel.protocolPositions.coverageReasonCodes,
        t,
      )
    : t("states.loadingProtocolPositions");
  const deployedValueFromProtocolPositions = sumKnownUsd(
    resolvedProtocolPositionsViewModel?.protocolPositions.rows.map((row) => row.valueUsd) ?? [],
  );
  const deployedMetricValueUsd =
    overviewViewModel?.metrics.deployedValueUsd ??
    deployedValueFromProtocolPositions ??
    shellViewModel?.metrics.deployedValueUsd ??
    null;
  const idleMetricValueUsd =
    overviewViewModel?.metrics.idleValueUsd ?? shellViewModel?.metrics.idleValueUsd ?? null;
  const netPortfolioMetricValueUsd =
    overviewViewModel?.metrics.netPortfolioValueUsd ??
    sumKnownUsd([idleMetricValueUsd, deployedMetricValueUsd]) ??
    shellViewModel?.metrics.netPortfolioValueUsd ??
    null;
  const estimatedRealizedRewardsMetricValueUsd =
    overviewViewModel?.metrics.estimatedRealizedRewardsUsd ??
    resolvedChartViewModel?.metrics.estimatedRealizedRewardsUsd ??
    shellViewModel?.metrics.estimatedRealizedRewardsUsd ??
    null;
  const realizedRewardsByKind =
    overviewViewModel?.metrics.realizedRewardsByKind ??
    resolvedChartViewModel?.metrics.realizedRewardsByKind ??
    shellViewModel?.metrics.realizedRewardsByKind ??
    null;
  const realizedRewardsKindParts = realizedRewardsByKind
    ? ([
        ["emissions", realizedRewardsByKind.emissionsUsd],
        ["tradingFees", realizedRewardsByKind.tradingFeesUsd],
        ["governance", realizedRewardsByKind.governanceUsd],
        ["unidentified", realizedRewardsByKind.unidentifiedUsd],
      ] as const)
        .filter(([kind, value]) => kind !== "unidentified" || value > 0)
        .map(([kind, value]) => `${t(`metrics.realizedRewardKinds.${kind}`)} ${formatUsdValue(value, locale, t("states.unavailableValue"))}`)
    : [];
  const changeOverSelectedPeriodPct =
    overviewViewModel?.metrics.changeOverSelectedPeriodPct ??
    shellViewModel?.metrics.changeOverSelectedPeriodPct ??
    null;
  const hasProtocolPositions = (resolvedProtocolPositionsViewModel?.protocolPositions.rows.length ?? 0) > 0;
  const analysisStatusCard = isInitialShellLoading ? (
    <CabCard density="spacious">
      <CabText variant="caption" fontSize={12}>
        {t("states.loadingAnalysis")}
      </CabText>
    </CabCard>
  ) : (
    <CabCard density="spacious">
      <CabStack gap="$3">
        <CabSectionHeader
          title={t("analysis:title")}
          subtitle={t(`analysis:banner.${activeAnalysis.status}`, {
            chain: chainId === SUPPORTED_CHAIN_ID ? "Base" : String(chainId ?? ""),
            relative: activeAnalysis.lastSuccessfulRunAt
              ? formatRelativeTime(activeAnalysis.lastSuccessfulRunAt, locale)
              : t("analysis:lastSuccessful.never"),
          })}
          actions={
            <CabAnalysisStatusBadge
              status={mapOverviewAnalysisStatusToBadgeStatus(activeAnalysis.status)}
              label={analysisStatusLabel}
            />
          }
        />
        {isWarmingSnapshots ? (
          <CabText variant="caption" fontSize={12}>
            {t("states.loadingWarmup30d")}
          </CabText>
        ) : null}
        {activeAnalysis.lastSuccessfulRunAt ? (
          <CabText variant="caption" fontSize={12}>
            {t("analysis:lastSuccessful.atUtc", {
              datetime: formatDateTime(activeAnalysis.lastSuccessfulRunAt, locale),
            })}
          </CabText>
        ) : null}
        {activeAnalysis.lastError ? (
          <CabStack gap="$1">
            <CabText variant="caption" fontSize={12}>
              {t("analysis:fallback.recentViewAvailable")}
            </CabText>
            <CabText variant="caption" fontSize={12}>
              {activeAnalysis.lastError}
            </CabText>
          </CabStack>
        ) : null}
        {analysisAction.visible && analysisAction.mode ? (
          <CabAnalysisCta
            label={t(analysisAction.labelKey)}
            disabled={isStartingAnalysis}
            onPress={() => onStartAnalysis(analysisAction.mode)}
          />
        ) : null}
      </CabStack>
    </CabCard>
  );

  return (
    <section data-overview-root>
      <ConnectedShell
        sidebar={
          <CabSidebar
            header={
              <CabText variant="heading" fontSize={18}>
                {t("title")}
              </CabText>
            }
            footer={
              <CabText variant="caption" fontSize={12}>
                {pageCoverageMessage}
              </CabText>
            }
          >
            <CabStack gap="$2">
              {navigationItems.map((item) => (
                <CabSidebarNavItem
                  key={item.key}
                  iconName={item.iconName}
                  label={t(item.labelKey)}
                  state={item.stateKey}
                  stateLabel={item.stateKey === "active" ? undefined : t(`navigation:states.${item.stateKey}`)}
                  disabled={item.disabled}
                  onPress={item.href ? () => router.push(item.href!) : undefined}
                />
              ))}
            </CabStack>
            <CabCard density="spacious">
              <CabStack gap="$3">
                <CabStack row alignItems="center" gap="$2">
                  <CabIcon name="wallet" tone="muted" size="sm" />
                  <CabText variant="caption" fontSize={12}>
                    {t("summary.wallet")}
                  </CabText>
                </CabStack>
                <CabText variant="label">{formattedWalletAddress}</CabText>
                <CabStack row alignItems="center" gap="$2">
                  <CabIcon name="navigation" tone="muted" size="sm" />
                  <CabText variant="caption" fontSize={12}>
                    {t("summary.chain")}
                  </CabText>
                </CabStack>
                <CabText variant="label">
                  {baseViewModel?.summary.chainLabel ?? t("states.unavailableValue")} {chainId ? `(${chainId})` : ""}
                </CabText>
                <CabStack row alignItems="center" gap="$2">
                  <CabIcon name="activity" tone="muted" size="sm" />
                  <CabText variant="caption" fontSize={12}>
                    {t("summary.lastRefreshed")}
                  </CabText>
                </CabStack>
                <CabText variant="label">
                  {baseViewModel?.summary.lastRefreshedAt
                    ? formatRelativeTime(baseViewModel.summary.lastRefreshedAt, locale)
                    : t("states.unavailableValue")}
                </CabText>
              </CabStack>
            </CabCard>
            {analysisStatusCard}
          </CabSidebar>
        }
        topBar={
          <CabTopNav title={t("title")}>
            <CabStack row gap="$2" flexWrap="wrap" alignItems="center">
              <CabButton tone="secondary" onPress={onRefresh} disabled={isRefreshing}>
                {isRefreshing ? t("actions.refreshing") : t("actions.refresh")}
              </CabButton>
              <CabButton tone="secondary" onPress={onDisconnect}>
                {t("wallet:actions.disconnect")}
              </CabButton>
            </CabStack>
          </CabTopNav>
        }
      >
        <CabStack gap="$4">
          <CabDashboardGrid>
            {isInitialShellLoading ? (
              <>
                <CabLoadingPanel label={t("states.loadingMetrics")} />
                <CabLoadingPanel label={t("states.loadingMetrics")} />
                <CabLoadingPanel label={t("states.loadingMetrics")} />
                <CabLoadingPanel label={t("states.loadingMetrics")} />
              </>
            ) : (
              <>
                <CabImpactMetricCard
                  label={t("metrics.netPortfolioValue")}
                  value={formatUsdValue(netPortfolioMetricValueUsd, locale, t("states.unavailableValue"))}
                  iconName="dashboard"
                  accentColor={portfolioEvolutionSeriesMeta.total.color}
                  series={portfolioEvolutionModel?.data.map((point) => point.totalValueUsd) ?? []}
                  meta={changeOverSelectedPeriodPct === null ? null : formatPercent(changeOverSelectedPeriodPct, locale)}
                />
                <CabImpactMetricCard
                  label={t("metrics.deployedValue")}
                  value={formatUsdValue(deployedMetricValueUsd, locale, t("states.unavailableValue"))}
                  iconName="arrowUpToLine"
                  accentColor={portfolioEvolutionSeriesMeta.deployed.color}
                  series={portfolioEvolutionModel?.data.map((point) => point.deployedValueUsd) ?? []}
                />
                <CabImpactMetricCard
                  label={t("metrics.idleValue")}
                  value={formatUsdValue(idleMetricValueUsd, locale, t("states.unavailableValue"))}
                  iconName="wallet"
                  accentColor={portfolioEvolutionSeriesMeta.idle.color}
                  series={portfolioEvolutionModel?.data.map((point) => point.idleValueUsd) ?? []}
                />
                {showHistoricalAnalysisCards ? (
                  <CabImpactMetricCard
                    label={t("metrics.estimatedRealizedRewards")}
                    value={formatUsdValue(estimatedRealizedRewardsMetricValueUsd, locale, t("states.unavailableValue"))}
                    iconName="rewards"
                    accentColor={portfolioEvolutionSeriesMeta.rewards.color}
                    series={portfolioEvolutionModel?.data.map((point) => point.cumulativeRewardValueUsd) ?? []}
                    meta={realizedRewardsKindParts.join(" · ") || null}
                  />
                ) : null}
              </>
            )}
          </CabDashboardGrid>
          {!isInitialSectionsLoading && exclusionMessage ? (
            <CabText variant="caption" fontSize={12}>
              {exclusionMessage}
            </CabText>
          ) : null}

          <div className={`${styles.primaryGrid} ${!showHistoricalAnalysisCards ? styles.primaryGridWithoutHistorical : ""}`.trim()}>
            {showHistoricalAnalysisCards ? (
              <div className={`${styles.primaryPanel} ${styles.historicalPanel}`}>
                {isInitialChartLoading ? (
                  <CabLoadingPanel label={t("states.loadingChart")} />
                ) : !resolvedChartViewModel && chartErrorCode ? (
                  <CabErrorPanel
                    title={t("states.providerFailureTitle")}
                    description={t(`states.errors.${chartErrorCode}`, { defaultValue: t("states.providerFailureDescription") })}
                    retryLabel={t("actions.refresh")}
                    onRetry={onRefresh}
                  />
                ) : !resolvedChartViewModel ? (
                  <CabEmptyState
                    title={t("states.emptyTitle")}
                    description={t("states.emptyDescription")}
                  />
                ) : (
                  <PortfolioEvolutionSection
                    viewModel={resolvedChartViewModel}
                    model={portfolioEvolutionModel}
                    activity={activityViewModel}
                    range={range}
                    locale={locale}
                    isRefreshing={isChartRefreshing}
                    onRangeChange={onRangeChange}
                  />
                )}
              </div>
            ) : null}

            <div className={`${styles.primaryPanel} ${styles.capitalPanel}`}>
              {isInitialChartLoading ? (
                <CabLoadingPanel label={t("states.loadingDistribution")} />
              ) : !resolvedChartViewModel && chartErrorCode ? (
                <CabErrorPanel
                  title={t("states.providerFailureTitle")}
                  description={t(`states.errors.${chartErrorCode}`, { defaultValue: t("states.providerFailureDescription") })}
                  retryLabel={t("actions.refresh")}
                  onRetry={onRefresh}
                />
              ) : !resolvedChartViewModel ? (
                <CabEmptyState
                  title={t("states.emptyTitle")}
                  description={t("states.emptyDescription")}
                />
              ) : (
                <CapitalAllocationSection
                  distribution={resolvedChartViewModel.distribution}
                  assetRows={(overviewViewModel?.assets.rows ?? [...visibleAssetRows, ...hiddenAssetRows])
                    .filter((row) => !row.isHiddenByDefault && row.priceUsd !== null && !isDustValueRow(row))}
                  range={range}
                />
              )}
              <WalletResultCard response={walletResult} />
              <PortfolioAeroBreakEven view={aeroBreakEven} />
              <CapitalBreakEven view={overviewViewModel?.capitalBreakEven} />
              <OverviewBalanceCheck check={balanceCheck} />
            </div>

            <div className={`${styles.primaryPanel} ${styles.protocolPanel}`}>
              {isInitialProtocolPositionsLoading ? (
                <CabLoadingPanel label={t("states.loadingProtocolPositions")} />
              ) : !resolvedProtocolPositionsViewModel && protocolPositionsErrorCode ? (
                <CabErrorPanel
                  title={t("states.providerFailureTitle")}
                  description={t(`states.errors.${protocolPositionsErrorCode}`, { defaultValue: t("states.providerFailureDescription") })}
                  retryLabel={t("actions.refresh")}
                  onRetry={onRefresh}
                />
              ) : !resolvedProtocolPositionsViewModel ? (
                <CabEmptyState
                  title={t("states.emptyTitle")}
                  description={t("states.emptyDescription")}
                />
              ) : (
                <>
                  <ProtocolPositionsSection
                    protocolPositions={resolvedProtocolPositionsViewModel.protocolPositions}
                    sourceSubtitle={t(`overview:sources.${resolvedProtocolPositionsViewModel.protocolPositions.source}`)}
                    coverageMessage={protocolPositionsCoverageMessage}
                  />
                  <LockedAeroSection protocolPositions={resolvedProtocolPositionsViewModel.protocolPositions} />
                </>
              )}
              {/* Every chain is read on its own: a failure of the selected chain's slice must not hide them. */}
              <WalletChainsSection holdings={walletChains} />
            </div>
          </div>

          <div
            style={{
              display: "grid",
              gap: 16,
              gridTemplateColumns: "repeat(auto-fit, minmax(0, 1fr))",
            }}
          >
            {isInitialSectionsLoading ? (
              <CabLoadingPanel label={t("states.loadingAssets")} />
            ) : !overviewViewModel && sectionsErrorCode ? (
              <CabErrorPanel
                title={t("states.providerFailureTitle")}
                description={t(`states.errors.${sectionsErrorCode}`, { defaultValue: t("states.providerFailureDescription") })}
                retryLabel={t("actions.refresh")}
                onRetry={onRefresh}
              />
            ) : !overviewViewModel ? (
              <CabEmptyState
                title={t("states.emptyTitle")}
                description={t("states.emptyDescription")}
              />
            ) : (
              <CabCard density="spacious">
                <CabStack gap="$3">
                  <CabSectionHeader
                    title={t("sections.assets")}
                    subtitle={buildSourceSubtitle(
                      overviewViewModel.assets.source,
                      overviewViewModel.assets.coverageStatus,
                      overviewViewModel.assets.coverageReasonCodes,
                      t,
                    )}
                    actions={
                      <CabStack row gap="$3" flexWrap="wrap" alignItems="center">
                        <CabSwitch
                          checked={showHiddenAssets}
                          onCheckedChange={onToggleHiddenAssets}
                          label={t("assets.showHiddenAssets")}
                        />
                        <CabSwitch
                          checked={showUnpricedAssets}
                          onCheckedChange={onToggleUnpricedAssets}
                          label={t("assets.showUnpricedAssets")}
                        />
                        <CabSwitch
                          checked={showDustAssets}
                          onCheckedChange={onToggleDustAssets}
                          label={t("assets.showDustAssets")}
                        />
                      </CabStack>
                    }
                  />

                  {visibleRenderableRows.length === 0 && hiddenRenderableRows.length === 0 ? (
                    hasProtocolPositions ? (
                      <CabEmptyState
                        title={t("assets.protocolPositionsOnlyTitle")}
                        description={t("assets.protocolPositionsOnlyDescription")}
                      />
                    ) : (
                      <CabEmptyState
                        title={t("assets.filteredEmptyTitle")}
                        description={t("assets.filteredEmptyDescription")}
                      />
                    )
                  ) : visibleRenderableRows.length === 0 && hiddenRenderableRows.length > 0 && !showHiddenAssets ? (
                    <CabEmptyState
                      title={t("assets.hiddenOnlyTitle")}
                      description={t("assets.hiddenOnlyDescription")}
                    />
                  ) : (
                    <CabStack gap="$2">
                      {renderAssetRows(visibleRenderableRows, { locale, translate: t })}
                      {showHiddenAssets && hiddenRenderableRows.length > 0 ? (
                        <CabStack gap="$2">
                          <CabSectionHeader
                            title={t("assets.hiddenInspectionTitle")}
                            subtitle={t("assets.hiddenInspectionDescription")}
                          />
                          {renderAssetRows(hiddenRenderableRows, { locale, translate: t })}
                        </CabStack>
                      ) : null}
                    </CabStack>
                  )}
                </CabStack>
              </CabCard>
            )}

            {isInitialActivityLoading ? (
              <CabLoadingPanel label={t("states.loadingActivity")} />
            ) : !activityViewModel && activityErrorCode ? (
              <CabErrorPanel
                title={t("states.providerFailureTitle")}
                description={t(`states.errors.${activityErrorCode}`, { defaultValue: t("states.providerFailureDescription") })}
                retryLabel={t("actions.refresh")}
                onRetry={onRefresh}
              />
            ) : !activityViewModel ? (
              <CabEmptyState
                title={t("states.emptyTitle")}
                description={t("states.emptyDescription")}
              />
            ) : (
              <CabCard density="spacious">
                <CabStack gap="$3">
                  <CabSectionHeader
                    title={t("sections.activity")}
                    subtitle={buildSourceSubtitle(
                      activityViewModel.source,
                      activityViewModel.coverageStatus,
                      activityViewModel.coverageReasonCodes,
                      t,
                    )}
                  />
                  {activityViewModel.items.length === 0 ? (
                    <CabEmptyState
                      title={t("states.emptyActivityTitle")}
                      description={t("states.emptyActivityDescription")}
                    />
                  ) : (
                    <CabStack gap="$2">
                      {activityViewModel.items.map((item) => (
                        <CabCard key={item.id} density="default">
                          <CabStack row justifyContent="space-between" alignItems="center" gap="$3">
                            <CabStack gap="$1">
                              <CabStack row gap="$2" alignItems="center" flexWrap="wrap">
                                <CabText variant="label">
                                  {item.detail ?? t(item.labelKey, { defaultValue: t("activity.unclassified") })}
                                </CabText>
                                <CabBadge tone={item.isUnclassified ? "warning" : "neutral"} size="sm">
                                  {t(item.labelKey, { defaultValue: t("activity.unclassified") })}
                                </CabBadge>
                              </CabStack>
                              <CabText variant="caption" fontSize={12}>
                                {formatDateTime(item.occurredAt, locale)}
                              </CabText>
                            </CabStack>
                            <CabStack row alignItems="center" gap="$2">
                              <CabText variant="caption" fontSize={12} textAlign="right">
                                {item.txHash ? formatWalletAddressLabel(item.txHash) : t("states.unavailableValue")}
                              </CabText>
                              {buildTransactionExplorerUrl(item.txHash, chainId) ? (
                                <a
                                  href={buildTransactionExplorerUrl(item.txHash, chainId) ?? undefined}
                                  target="_blank"
                                  rel="noreferrer noopener"
                                  aria-label={openTransactionLabel}
                                  title={openTransactionLabel}
                                  style={{ display: "inline-flex", alignItems: "center" }}
                                >
                                  <CabIcon name="externalLink" tone="muted" size="sm" />
                                </a>
                              ) : null}
                            </CabStack>
                          </CabStack>
                        </CabCard>
                      ))}
                    </CabStack>
                  )}
                </CabStack>
              </CabCard>
            )}
          </div>

          {isInitialShellLoading ? (
            <CabLoadingPanel label={t("states.loadingTitle")} />
          ) : (
            <CabCard density="spacious">
              <CabSectionHeader
                title={t("summary.title")}
                subtitle={t(resolvedShellViewModel.summary.modeLabelKey)}
              />
              <CabStack row justifyContent="space-between" alignItems="center" flexWrap="wrap" gap="$3">
                <CabText variant="label">
                  {t("summary.wallet")}: {formattedWalletAddress}
                </CabText>
                <CabText variant="label">
                  {t("summary.chain")}: {resolvedShellViewModel.summary.chainLabel}
                </CabText>
                <CabText variant="label">
                  {t("summary.lastRefreshed")}: {resolvedShellViewModel.summary.lastRefreshedAt
                    ? formatRelativeTime(resolvedShellViewModel.summary.lastRefreshedAt, locale)
                    : t("states.unavailableValue")}
                </CabText>
              </CabStack>
            </CabCard>
          )}
        </CabStack>
      </ConnectedShell>
    </section>
  );
}