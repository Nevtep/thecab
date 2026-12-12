"use client";

import { useTranslation } from "react-i18next";

import { CabBox, CabButton, CabDetailSheet, CabErrorPanel, CabIcon, CabLoadingPanel, CabSectionHeader, CabStack, CabText } from "@/design-system";
import { sheetSelectionId } from "@/features/governance/governance.sheetSelection";
import { useDetailSheetLabels, type DetailSheetController } from "@/features/shared/useDetailSheet";
import { GovernanceEmptyState } from "@/features/governance/components/GovernanceEmptyState";
import { observedWeekDate } from "@/features/governance/governance.labels";
import { GovernanceEpochTimeline } from "@/features/governance/components/GovernanceEpochTimeline";
import { GovernanceFiltersBar } from "@/features/governance/components/GovernanceFiltersBar";
import { GovernanceKpiStrip } from "@/features/governance/components/GovernanceKpiStrip";
import { GovernanceLockLifecycle, GovernanceLockPanel, GovernanceSelectedLockHeader } from "@/features/governance/components/GovernanceLockPanel";
import { GovernanceRewardBreakdown } from "@/features/governance/components/GovernanceRewardBreakdown";
import { GovernanceRewardsTable } from "@/features/governance/components/GovernanceRewardsTable";
import { SelectedGovernanceRail } from "@/features/governance/components/SelectedGovernanceRail";
import type { GovernanceUrlState, GovernanceViewModel } from "@/features/governance/governance.types";
import { formatDateTime, formatUsdValue, formatDecimalAmount, formatPercentPoints } from "@/i18n/formatters";

import { shownLockId } from "@/features/governance/governance.lockRegister";
import { governanceKpiIds, governanceKpiMeta, governanceKpiValue } from "@/features/governance/governance.kpis";
import styles from "@/features/governance/GovernanceWorkspace.module.css";

type Props = {
  screenState: "loading" | "locked" | "error" | "empty" | "ready";
  viewModel: GovernanceViewModel | null;
  urlState: GovernanceUrlState;
  errorCode: string | null;
  isRefreshing?: boolean;
  onRetry: () => void;
  onStateChange: (state: GovernanceUrlState) => void;
  onClearFilter: (target: string) => void;
  onClearAll: () => void;
  onOpenHref: (href: string) => void;
  sheet: DetailSheetController;
};

function formatDate(value: string | null | undefined, locale: string, unavailable: string) {
  return value ? formatDateTime(value, locale) : unavailable;
}

export function GovernanceComponent(input: Props) {
  const sheetLabels = useDetailSheetLabels();
  const epochText = (value: string) => {
    const date = observedWeekDate(value);
    return date ? t("governance:timeline.observedWeek", { date }) : value;
  };
  const { i18n, t } = useTranslation(["governance", "coverage", "common", "errors"]);
  const unavailable = t("common:unavailable");

  if (input.screenState === "loading") {
    return <CabLoadingPanel label={t("governance:states.loading")} />;
  }

  if (input.screenState === "locked") {
    return (
      <CabStack className={styles.workspace}>
        <CabSectionHeader title={t("governance:title")} subtitle={t("governance:subtitle")} />
        <GovernanceEmptyState
          title={t("governance:locked.title")}
          description={t("governance:locked.description")}
          tone="locked"
        />
      </CabStack>
    );
  }

  if (input.screenState === "error") {
    return (
      <CabErrorPanel
        title={t("governance:states.errorTitle")}
        description={t(`errors:governance.${input.errorCode}`, { defaultValue: input.errorCode ?? "" })}
        retryLabel={t("governance:actions.refresh")}
        onRetry={input.onRetry}
      />
    );
  }

  if (!input.viewModel) {
    return (
      <CabStack className={styles.workspace}>
        <CabSectionHeader title={t("governance:title")} subtitle={t("governance:subtitle")} />
        <GovernanceFiltersBar
          state={input.urlState}
          viewModel={input.viewModel}
          labels={{
            getEpochLabel: epochText,
            searchPlaceholder: t("governance:filters.searchPlaceholder"),
            datePreset: t("governance:filters.datePreset"),
            eventType: t("governance:filters.eventType"),
            rewardType: t("governance:filters.rewardType"),
            protocolSurface: t("governance:filters.protocolSurface"),
            epoch: t("governance:filters.epoch"),
            token: t("governance:filters.token"),
            coverage: t("governance:filters.coverage"),
            confidence: t("governance:filters.confidence"),
            all: t("common:all"),
            clearAll: t("common:clearAll"),
            getDatePreset: (value) => t(`governance:datePresets.${value}`, { defaultValue: value }),
            getEvent: (value) => t(`governance:events.${value}`, { defaultValue: value }),
            getRewardType: (value) => t(`governance:rewards.${value}`, { defaultValue: value }),
            getSurface: (value) => t(`governance:surfaces.${value}`, { defaultValue: value }),
            getCoverage: (value) => t(`coverage:level.${value}`, { defaultValue: value }),
            getConfidence: (value) => t(`governance:confidence.${value}`, { defaultValue: value }),
          }}
          onStateChange={input.onStateChange}
          onClearFilter={input.onClearFilter}
          onClearAll={input.onClearAll}
        />
        <GovernanceEmptyState
          title={t("governance:empty.title")}
          description={t("governance:empty.description")}
        />
      </CabStack>
    );
  }

  const selectedLockId = shownLockId(input.urlState, input.viewModel.locks.primaryLockId);
  const lockLabels = {
      title: t("governance:panels.lock"),
      empty: t("governance:lock.empty"),
      primary: t("governance:lock.primary"),
      kind: t("governance:lock.kind"),
      status: t("governance:lock.status"),
      lockId: t("governance:lock.lockId"),
      platform: t("governance:lock.platform"),
      managedTokenId: t("governance:lock.managedTokenId"),
      delegated: t("governance:lock.delegated"),
      perpetual: t("governance:lock.perpetual"),
      createdAt: t("governance:lock.createdAt"),
      expiresAt: t("governance:lock.expiresAt"),
      lockedAero: t("governance:lock.lockedAero"),
      veAero: t("governance:lock.veAero"),
      coverage: t("governance:lock.coverage"),
      confidence: t("governance:lock.confidence"),
      lifecycle: t("governance:lock.lifecycle"),
      noLifecycle: t("governance:lock.noLifecycle"),
      getKind: (value: string) => t(`governance:lock.kinds.${value}`, { defaultValue: value }),
      getStatus: (value: string) => t(`governance:lock.statuses.${value}`, { defaultValue: value }),
      getCoverage: (value: string) => t(`coverage:level.${value}`, { defaultValue: value }),
      getConfidence: (value: string) => t(`governance:confidence.${value}`, { defaultValue: value }),
      getEvent: (value: string) => t(`governance:events.${value}`, { defaultValue: value }),
      amountDelta: (value: string) => t("governance:lock.amountDelta", { value }),
      durationDelta: (days: number) => t("governance:lock.durationDelta", { count: days }),
      unavailable,
      formatDateTime: (value: string | null) => formatDate(value, i18n.language, unavailable),
      formatAmount: (value: string | null) => formatDecimalAmount(value, i18n.language, unavailable, { maximumFractionDigits: 2 }),
      formatUsd: (value: string | null) => formatUsdValue(value, i18n.language, unavailable),
      relay: t("governance:register.relay"),
      inRelay: t("governance:register.inRelay"),
      lastActivity: t("governance:register.lastActivity"),
      rewardsClaimed: t("governance:register.rewardsClaimed"),
      claims: (count: number) => t("governance:register.claims", { count }),
      remaining: (days: number) => t("governance:register.remainingDays", { count: days }),
      selected: t("governance:register.selected"),
      noMatches: t("governance:register.noMatches"),
      getFilter: (value: string) => t(`governance:register.filters.${value}`),
  };
  const selectedDetailIsLoading = Boolean(
    input.isRefreshing &&
    input.urlState.selectedGovernanceId &&
    input.viewModel.selectedDetail.selectionId !== input.urlState.selectedGovernanceId,
  );

  return (
    <CabStack className={styles.workspace}>
      <CabSectionHeader
        title={t("governance:title")}
        subtitle={t("governance:subtitle")}
        actions={
          <CabButton tone="ghost" controlSize="sm" onPress={input.onRetry}>
            <CabIcon name="refreshCcw" width={14} height={14} />
            <CabText variant="caption" fontSize={12}>{t("governance:actions.refresh")}</CabText>
          </CabButton>
        }
      />

      <GovernanceKpiStrip
        ids={governanceKpiIds(input.viewModel)}
        labels={{
          getLabel: (key) => t(key),
          formatValue: (id) => governanceKpiValue(input.viewModel!, id, { locale: i18n.language, unavailable, t }),
          getMeta: (id) => governanceKpiMeta(input.viewModel!, id, { locale: i18n.language, unavailable, t }),
        }}
      />

      <GovernanceFiltersBar
        state={input.urlState}
        viewModel={input.viewModel}
        labels={{
            getEpochLabel: epochText,
          searchPlaceholder: t("governance:filters.searchPlaceholder"),
          datePreset: t("governance:filters.datePreset"),
          eventType: t("governance:filters.eventType"),
          rewardType: t("governance:filters.rewardType"),
          protocolSurface: t("governance:filters.protocolSurface"),
          epoch: t("governance:filters.epoch"),
          token: t("governance:filters.token"),
          coverage: t("governance:filters.coverage"),
          confidence: t("governance:filters.confidence"),
          all: t("common:all"),
          clearAll: t("common:clearAll"),
          getDatePreset: (value) => t(`governance:datePresets.${value}`, { defaultValue: value }),
          getEvent: (value) => t(`governance:events.${value}`, { defaultValue: value }),
          getRewardType: (value) => t(`governance:rewards.${value}`, { defaultValue: value }),
          getSurface: (value) => t(`governance:surfaces.${value}`, { defaultValue: value }),
          getCoverage: (value) => t(`coverage:level.${value}`, { defaultValue: value }),
          getConfidence: (value) => t(`governance:confidence.${value}`, { defaultValue: value }),
        }}
        onStateChange={input.onStateChange}
        onClearFilter={input.onClearFilter}
        onClearAll={input.onClearAll}
      />

      {input.screenState === "empty" ? (
        <GovernanceEmptyState
          title={input.viewModel.filters.activeChips.length > 0 ? t("governance:empty.filteredTitle") : t("governance:empty.title")}
          description={input.viewModel.filters.activeChips.length > 0 ? t("governance:empty.filteredDescription") : t("governance:empty.description")}
        />
      ) : null}

      <CabBox className={styles.dataView}>
        <CabStack className={styles.leftArea}>
          <GovernanceLockPanel
              locks={input.viewModel.locks}
              selectedLockId={selectedLockId}
              labels={lockLabels}
              onSelectLock={(lockId) => input.onStateChange({
                ...input.urlState,
                selectedKind: "lock",
                selectedGovernanceId: lockId,
                lock: lockId,
                page: 1,
              })}
          />

          <GovernanceSelectedLockHeader locks={input.viewModel.locks} selectedLockId={selectedLockId} labels={lockLabels} />

          {input.urlState.lock && input.viewModel.epochTimeline.scopedToLock === false ? (
            <CabText variant="caption">{t("governance:register.epochsNotScoped")}</CabText>
          ) : null}

          <div className={styles.panelGrid}>
            <GovernanceLockLifecycle
              locks={input.viewModel.locks}
              selectedLockId={selectedLockId}
              labels={lockLabels}
            />
            <GovernanceEpochTimeline
              epochs={input.viewModel.epochTimeline.epochs}
              selectedEpochId={input.urlState.selectedKind === "epoch" ? input.urlState.selectedGovernanceId : null}
              labels={{
            getEpochLabel: epochText,
                title: t("governance:panels.timeline"),
                empty: t("governance:timeline.empty"),
                votedPools: t("governance:timeline.votedPools"),
                voteMode: t("governance:timeline.voteMode"),
                rewardState: t("governance:timeline.rewardState"),
                resetState: t("governance:timeline.resetState"),
                fees: t("governance:rewards.fee"),
                bribes: t("governance:rewards.bribe"),
                rebases: t("governance:rewards.rebase"),
                getCoverage: (value) => t(`coverage:level.${value}`, { defaultValue: value }),
                getVoteMode: (value) => t(`governance:timeline.voteModes.${value}`, { defaultValue: value }),
                getRewardState: (value) => t(`governance:timeline.rewardStates.${value}`, { defaultValue: value }),
                getResetState: (value) => t(`governance:timeline.resetStates.${value}`, { defaultValue: value }),
                unavailable,
                formatUsd: (value) => formatUsdValue(value, i18n.language, unavailable),
                formatPercent: (value) => formatPercentPoints(Number(value), i18n.language),
              }}
              onSelectEpoch={(epochId) => input.sheet.open(`epoch:${epochId}`)}
            />
          </div>

          {input.urlState.lock ? (
            <CabStack row alignItems="center" justifyContent="space-between" gap="$3">
              <CabText variant="caption">{t("governance:lock.rewardsOfLock", { lock: input.urlState.lock.split(":").at(-1) })}</CabText>
              <CabButton tone="ghost" controlSize="sm" onPress={() => input.onStateChange({ ...input.urlState, lock: null, page: 1 })}>
                <CabText variant="caption">{t("governance:lock.showAllRewards")}</CabText>
              </CabButton>
            </CabStack>
          ) : null}

          <GovernanceRewardsTable
            viewModel={input.viewModel}
            state={input.urlState}
            loading={input.isRefreshing}
            labels={{
            getEpochLabel: epochText,
              title: t("governance:panels.rewards"),
              date: t("governance:table.date"),
              rewardType: t("governance:table.rewardType"),
              token: t("governance:table.token"),
              amount: t("governance:table.amount"),
              value: t("governance:table.value"),
              epoch: t("governance:table.epoch"),
              pool: t("governance:table.pool"),
              coverage: t("governance:table.coverage"),
              confidence: t("governance:table.confidence"),
              previous: t("common:previous"),
              next: t("common:next"),
              page: (page, totalPages) => t("common:pageIndicator", { page, totalPages }),
              rowsPerPage: t("common:rowsPerPage"),
              showing: (from, to, total) => t("common:showingRange", { from, to, total }),
              emptyTitle: t("governance:empty.rewardsTitle"),
              emptyDescription: t("governance:empty.rewardsDescription"),
              getRewardType: (value) => t(`governance:rewards.${value}`, { defaultValue: value }),
              getCoverage: (value) => t(`coverage:level.${value}`, { defaultValue: value }),
              getConfidence: (value) => t(`governance:confidence.${value}`, { defaultValue: value }),
              unavailable,
              formatDateTime: (value) => formatDate(value, i18n.language, unavailable),
              formatAmount: (value) => formatDecimalAmount(value, i18n.language, unavailable, { maximumFractionDigits: 6 }),
              formatUsd: (value) => formatUsdValue(value, i18n.language, unavailable),
            }}
            onStateChange={input.onStateChange}
            onSelectRow={(rowId) => input.sheet.open(`reward:${rowId}`)}
          />

          <GovernanceRewardBreakdown
            breakdown={input.viewModel.rewardBreakdown}
            labels={{
              title: t("governance:panels.breakdown"),
              subtitle: t("governance:breakdown.subtitle"),
              empty: t("governance:breakdown.empty"),
              total: t("governance:breakdown.total"),
              getRewardType: (value) => t(`governance:rewards.${value}`, { defaultValue: value }),
              formatUsd: (value) => formatUsdValue(value, i18n.language, unavailable),
              formatPercent: (value) => value ? `${formatDecimalAmount(value, i18n.language, unavailable, { maximumFractionDigits: 1 })}%` : unavailable,
            }}
          />
        </CabStack>

        <CabDetailSheet
          open={sheetSelectionId(input.urlState) !== null}
          onClose={input.sheet.close}
          title={t("governance:detail.title")}
          subtitle={null}
          labels={sheetLabels}
          onPrevious={input.sheet.onPrevious}
          onNext={input.sheet.onNext}
          position={input.sheet.position}
          rowId={input.urlState.selectedGovernanceId}
        >
        <SelectedGovernanceRail
          selectedDetail={input.viewModel.selectedDetail}
          chainId={input.viewModel.chainId}
          loading={selectedDetailIsLoading}
          labels={{
            title: t("governance:detail.title"),
            empty: t("governance:detail.empty"),
            loading: t("governance:detail.loading"),
            actionSummary: t("governance:detail.actionSummary"),
            transaction: t("governance:detail.transaction"),
            protocolSurface: t("governance:detail.protocolSurface"),
            tokenMovements: t("governance:detail.tokenMovements"),
            valueEffect: t("governance:detail.valueEffect"),
            epochContext: t("governance:detail.epochContext"),
            poolContext: t("governance:detail.poolContext"),
            classificationEvidence: t("governance:detail.classificationEvidence"),
            linkedContexts: t("governance:detail.linkedContexts"),
            coverageNotes: t("governance:detail.coverageNotes"),
            evidenceSources: t("governance:detail.evidenceSources"),
            txHash: t("governance:detail.txHash"),
            occurredAt: t("governance:detail.occurredAt"),
            coverage: t("governance:detail.coverage"),
            confidence: t("governance:detail.confidence"),
            affectsTotals: t("governance:detail.affectsTotals"),
            reasonCodes: t("governance:detail.reasonCodes"),
            noMovements: t("governance:detail.noMovements"),
            noLinkedContexts: t("governance:detail.noLinkedContexts"),
            noEvidenceSources: t("governance:detail.noEvidenceSources"),
            amount: t("governance:detail.amount"),
            valueUsd: t("governance:detail.valueUsd"),
            open: t("common:openExternalLink"),
            yes: t("common:yes"),
            no: t("common:no"),
            unavailable,
            getActionLabel: (key) => t(key, { defaultValue: key }),
            getSurface: (value) => t(`governance:surfaces.${value}`, { defaultValue: value }),
            getCoverage: (value) => t(`coverage:level.${value}`, { defaultValue: value }),
            getConfidence: (value) => t(`governance:confidence.${value}`, { defaultValue: value }),
            getReason: (value) => t(value, { defaultValue: t(`governance:evidence.${value}`, { defaultValue: t(`coverage:reasons.${value}`, { defaultValue: value }) }) }),
            getLinkKind: (value) => t(`governance:detail.linkKinds.${value}`),
            formatDateTime: (value) => formatDate(value, i18n.language, unavailable),
            formatUsd: (value) => formatUsdValue(value, i18n.language, unavailable),
          }}
          onOpenHref={input.onOpenHref}
        />
        </CabDetailSheet>
      </CabBox>
    </CabStack>
  );
}
