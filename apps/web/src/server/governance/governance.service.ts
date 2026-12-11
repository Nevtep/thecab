import { toMoneyValue } from "@/server/money/money-value";
import { sumUsd, sumDecimals } from "@/server/analysis/engine-v2/accounting/money";
import { governanceReturn } from "@/server/governance/governanceReturn";
import { lockQuantityHistory, lockTokenAddress } from "@/server/overview/lockSeries";
import { buildDailyPriceSeriesByToken } from "@/server/overview/overview.repository";
import { readPrices } from "@/server/prices/price-store";
import { applyLiveEpochVotes, applyLiveGovernance } from "@/server/live/governanceOverlay";
import { getLiveSnapshot, type LiveSnapshotResult } from "@/server/live/snapshot";
import { aeroCatalogDbStore } from "@/server/protocols/aero/catalogStore";
import { readableAnalysisStatus } from "@/analysis/analysisStatus";
import { projectAnalysisStatus } from "@/server/analysis/status-projection";
import { getExplorerTxUrl } from "@/server/chains";
import { findGovernanceDataView, readGovernanceAnalysisContext, type GovernanceRepositoryEventRow, type GovernanceRepositoryResult, type GovernanceSelectedDetailTarget, scopeEpochsToLock } from "@/server/governance/governance.repository";
import { governanceLockIdentity, resolvePrimaryGovernanceLockPanel } from "@/server/governance/governance-locks";
import type {
  GovernanceAnalysisState,
  GovernanceCoverageState,
  GovernanceEpochSummary,
  GovernanceLockPanel,
  GovernanceRequest,
  GovernanceResponse,
  GovernanceRewardRow,
  GovernanceSelectedDetail,
  GovernanceSummary,
  GovernanceValueState,
} from "@/server/governance/governance.types";

const COVERAGE_RANK: Record<GovernanceCoverageState, number> = {
  full: 5,
  partial: 4,
  unresolved: 3,
  unsupported: 2,
  excluded: 1,
  unavailable: 0,
};

function asNumber(value: unknown) {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim().length > 0) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function asString(value: unknown) {
  return typeof value === "string" && value.trim().length > 0 ? value : null;
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function asObjectArray(value: unknown) {
  return Array.isArray(value)
    ? value.filter((entry): entry is Record<string, unknown> => Boolean(entry) && typeof entry === "object" && !Array.isArray(entry))
    : [];
}

function asStringArray(value: unknown) {
  return Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === "string") : [];
}

function fixed(value: number, digits = 2) {
  return value.toFixed(digits);
}

function emptyValue(reasonCodes: string[]): GovernanceValueState {
  return {
    value: null,
    valueUsd: null,
    coverageState: "unavailable",
    confidence: "none",
    reasonCodes,
  };
}

function valueState(input: {
  value: string | null;
  valueUsd?: string | null;
  coverageState?: GovernanceCoverageState;
  confidence?: GovernanceValueState["confidence"];
  reasonCodes?: string[];
}): GovernanceValueState {
  return {
    value: input.value,
    valueUsd: input.valueUsd ?? null,
    coverageState: input.coverageState ?? (input.value === null ? "unavailable" : "partial"),
    confidence: input.confidence ?? (input.value === null ? "none" : "medium"),
    reasonCodes: input.reasonCodes ?? [],
  };
}

function worstCoverage(states: GovernanceCoverageState[]): GovernanceCoverageState {
  if (states.length === 0) return "unavailable";
  return states.reduce((worst, next) => (COVERAGE_RANK[next] < COVERAGE_RANK[worst] ? next : worst), "full" as GovernanceCoverageState);
}

function remainingDays(expiresAt: string | null) {
  if (!expiresAt) return null;
  const ms = new Date(expiresAt).getTime() - Date.now();
  if (!Number.isFinite(ms)) return null;
  return Math.ceil(ms / (24 * 60 * 60 * 1000));
}

export function createGovernanceActiveChips(input: GovernanceRequest): GovernanceResponse["filters"]["activeChips"] {
  const chips: GovernanceResponse["filters"]["activeChips"] = [];
  if (input.search) chips.push({ id: "search", labelKey: "governance:filters.searchPlaceholder", value: input.search, removeTarget: "search" });
  if (input.datePreset !== "all") chips.push({ id: "datePreset", labelKey: "governance:filters.datePreset", value: input.datePreset, removeTarget: "datePreset" });
  if (input.eventType !== "all") chips.push({ id: "eventType", labelKey: "governance:filters.eventType", value: input.eventType, removeTarget: "eventType" });
  if (input.rewardType !== "all") chips.push({ id: "rewardType", labelKey: "governance:filters.rewardType", value: input.rewardType, removeTarget: "rewardType" });
  if (input.protocolSurface !== "all") chips.push({ id: "protocolSurface", labelKey: "governance:filters.protocolSurface", value: input.protocolSurface, removeTarget: "protocolSurface" });
  if (input.epochId) chips.push({ id: "epochId", labelKey: "governance:filters.epoch", value: input.epochId, removeTarget: "epochId" });
  if (input.poolId) chips.push({ id: "poolId", labelKey: "governance:filters.pool", value: input.poolId, removeTarget: "poolId" });
  if (input.tokenAddress) chips.push({ id: "tokenAddress", labelKey: "governance:filters.token", value: input.tokenAddress, removeTarget: "tokenAddress" });
  if (input.coverage) chips.push({ id: "coverage", labelKey: "governance:filters.coverage", value: input.coverage, removeTarget: "coverage" });
  if (input.confidence) chips.push({ id: "confidence", labelKey: "governance:filters.confidence", value: input.confidence, removeTarget: "confidence" });
  if (input.selectedGovernanceId) {
    chips.push({
      id: "selectedGovernanceId",
      labelKey: "governance:filters.selected",
      value: input.selectedGovernanceId,
      removeTarget: "selected",
    });
  }
  return chips;
}

export function buildEmptyGovernanceSummary(reasonCodes = ["governanceReadModelUnavailable"]): GovernanceSummary {
  return {
    lockedAero: emptyValue(reasonCodes),
    veAeroExposure: emptyValue(reasonCodes),
    lockExpiry: {
      expiresAt: null,
      remainingDays: null,
      coverageState: "unavailable",
      confidence: "none",
      reasonCodes,
    },
    governanceRewardsClaimedUsd: emptyValue(reasonCodes),
    estimatedGovernanceReturn: emptyValue(["explicitReturnUnavailable"]),
    overallCoverage: {
      coverageState: "unavailable",
      confidence: "none",
      reasonCodes,
    },
  };
}

function buildSummary(repository: GovernanceRepositoryResult): GovernanceSummary {
  const lockPanel = resolvePrimaryGovernanceLockPanel({
    rows: repository.lockPanels,
    primaryLockId: repository.primaryLockId,
  });
  // Expired locks still hold their AERO until withdrawn.
  const holding = repository.lockPanels.filter((row) => row.status !== "withdrawn");
  const totalOf = (field: "lockedAeroAmount" | "lockedAeroValueUsd" | "veAeroExposure") => (
    holding.length === 0 || holding.some((row) => row[field] === null) ? null : sumDecimals(holding.map((row) => row[field]!))
  );
  const rewardsUsd = sumUsd(repository.allRewardRows
    .filter((row) => row.affectsTotals).map((row) => (asNumber(row.valueUsdAtClaim) ?? 0)));
  const summary = repository.metricSnapshot?.summary ?? {};
  const explicitReturn = asString(summary.estimatedGovernanceReturn);
  const coverageStates = [
    lockPanel?.coverageState,
    repository.metricSnapshot?.coverageState,
    ...repository.lockPanels.map((row) => row.coverageState),
    ...repository.allRewardRows.map((row) => row.coverageState),
    ...repository.epochs.map((epoch) => epoch.coverageState),
  ].filter((value): value is GovernanceCoverageState => Boolean(value));
  const coverageState = worstCoverage(coverageStates);
  const confidence = repository.metricSnapshot?.confidence ?? lockPanel?.confidence ?? "none";
  const reasonCodes = Array.from(new Set([
    ...(lockPanel?.reasonCodes ?? []),
    ...(coverageState === "unavailable" ? ["governanceReadModelUnavailable"] : []),
  ]));

  return {
    lockedAero: lockPanel
      ? valueState({
          value: totalOf("lockedAeroAmount"),
          valueUsd: totalOf("lockedAeroValueUsd"),
          coverageState: lockPanel.coverageState,
          confidence: lockPanel.confidence,
          reasonCodes: lockPanel.reasonCodes,
        })
      : emptyValue(["governanceLockUnavailable"]),
    veAeroExposure: lockPanel
      ? valueState({
          value: totalOf("veAeroExposure"),
          coverageState: lockPanel.coverageState,
          confidence: lockPanel.confidence,
          reasonCodes: lockPanel.reasonCodes,
        })
      : emptyValue(["governanceLockUnavailable"]),
    lockExpiry: {
      expiresAt: lockPanel?.expiresAt ?? null,
      remainingDays: remainingDays(lockPanel?.expiresAt ?? null),
      coverageState: lockPanel?.coverageState ?? "unavailable",
      confidence: lockPanel?.confidence ?? "none",
      reasonCodes: lockPanel?.reasonCodes ?? ["governanceLockUnavailable"],
    },
    governanceRewardsClaimedUsd: valueState({
      value: fixed(rewardsUsd),
      valueUsd: fixed(rewardsUsd),
      coverageState: repository.allRewardRows.length > 0 ? coverageState : "unavailable",
      confidence: repository.allRewardRows.length > 0 ? confidence : "none",
      reasonCodes: repository.allRewardRows.length > 0 ? reasonCodes : ["governanceRewardsUnavailable"],
    }),
    estimatedGovernanceReturn: explicitReturn
      ? valueState({
          value: explicitReturn,
          coverageState: repository.metricSnapshot?.coverageState ?? "partial",
          confidence: repository.metricSnapshot?.confidence ?? "medium",
          reasonCodes: [],
        })
      : emptyValue(["explicitReturnUnavailable"]),
    overallCoverage: {
      coverageState,
      confidence,
      reasonCodes,
    },
  };
}

function buildRewardBreakdown(rows: GovernanceRewardRow[]): GovernanceResponse["rewardBreakdown"] {
  const totals = new Map<GovernanceRewardRow["rewardType"], { value: number; coverageState: GovernanceCoverageState }>();
  for (const row of rows) {
    if (!row.affectsTotals) continue;
    const value = asNumber(row.valueUsdAtClaim) ?? 0;
    const existing = totals.get(row.rewardType) ?? { value: 0, coverageState: row.coverageState };
    totals.set(row.rewardType, {
      value: existing.value + value,
      coverageState: worstCoverage([existing.coverageState, row.coverageState]),
    });
  }
  const totalValue = sumUsd([...totals.values()].map((entry) => entry.value));
  return {
    totalValueUsd: totalValue > 0 ? fixed(totalValue) : null,
    coverageState: worstCoverage([...totals.values()].map((entry) => entry.coverageState)),
    segments: [...totals.entries()]
      .map(([rewardType, entry]) => ({
        rewardType,
        valueUsd: fixed(entry.value),
        percent: totalValue > 0 ? fixed((entry.value / totalValue) * 100, 2) : null,
        coverageState: entry.coverageState,
      }))
      .sort((left, right) => (Number(right.valueUsd ?? 0)) - (Number(left.valueUsd ?? 0))),
  };
}

function emptySelectedDetail(): GovernanceSelectedDetail {
  return {
    selectionKind: "empty",
    selectionId: null,
    actionSummary: {
      labelKey: "governance:detail.empty",
      contextLabel: null,
    },
    transaction: {
      txHash: null,
      occurredAt: null,
      externalTxUrl: null,
    },
    protocolSurface: "unknown",
    tokenMovements: [],
    valueEffect: {
      valueUsd: null,
      coverageState: "unavailable",
    },
    epochContext: null,
    poolContext: null,
    classificationEvidence: {
      basis: [],
      reasonCodes: ["noGovernanceSelection"],
      missingEvidenceReasonCodes: [],
    },
    linkedContexts: [],
    coverageNotes: {
      coverageState: "unavailable",
      confidence: "none",
      affectsTotals: false,
      reasonCodes: ["noGovernanceSelection"],
    },
    sourceEvidenceRefs: [],
  };
}

function dedupeStrings(values: string[]) {
  return Array.from(new Set(values.filter((value) => value.trim().length > 0)));
}

function dedupeRecords(values: Array<Record<string, unknown>>) {
  const seen = new Set<string>();
  return values.filter((value) => {
    const key = JSON.stringify(value);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function resolveEventMetadataContext(row: GovernanceRepositoryEventRow) {
  const metadata = row.metadata;
  const classification = asRecord(metadata.governanceClassification);
  const epochId = asString(metadata.epochId) ?? asString(metadata.governanceEpochId) ?? asString(classification.epochId);
  const poolId = asString(metadata.poolId) ?? asString(metadata.resolvedPoolId) ?? asString(classification.poolId);
  const poolLabel = asString(metadata.poolLabel) ?? asString(classification.poolLabel);
  const tokenMovements = asObjectArray(metadata.tokenMovements)
    .concat(asObjectArray(metadata.assetMovements))
    .concat(asObjectArray(metadata.movements));
  const valueUsd = asString(metadata.valueUsd) ??
    asString(metadata.amountUsd) ??
    asString(metadata.attributedValueUsd) ??
    asString(classification.valueUsd);
  const sourceEvidenceRefs = dedupeRecords([
    ...row.evidenceRefs,
    ...asObjectArray(metadata.sourceEvidenceRefs),
    ...asObjectArray(metadata.evidenceRefs),
  ]);
  const evidenceBasis = dedupeStrings([
    ...asStringArray(classification.evidenceBasis),
    ...asStringArray(metadata.evidenceBasis),
  ]);
  const reasonCodes = dedupeStrings([
    ...row.reasonCodes,
    ...asStringArray(classification.reasonCodes),
    ...asStringArray(metadata.reasonCodes),
  ]);

  return {
    epochId,
    poolId,
    poolLabel,
    tokenMovements,
    valueUsd,
    sourceEvidenceRefs,
    evidenceBasis,
    reasonCodes,
  };
}

function selectedDetailFromReward(row: GovernanceRewardRow, chainId: number): GovernanceSelectedDetail {
  const linkedContexts: GovernanceSelectedDetail["linkedContexts"] = [];
  if (row.rewardEventId) {
    const params = new URLSearchParams({ source: "governance", selected: row.rewardEventId });
    linkedContexts.push({
      kind: "reward",
      entityId: row.rewardEventId,
      route: `/rewards?${params.toString()}`,
    });
  }
  if (row.pool) {
    linkedContexts.push({
      kind: "pool",
      entityId: row.pool.poolId,
      route: `/pools/${row.pool.poolId}?chainId=${chainId}`,
    });
  }
  if (row.governanceEventId) {
    const params = new URLSearchParams({
      chainId: String(chainId),
      governanceEventId: row.governanceEventId,
      surface: "governance",
    });
    linkedContexts.push({
      kind: "activity",
      entityId: row.governanceEventId,
      route: `/activity?${params.toString()}`,
    });
  } else if (row.txHash) {
    const params = new URLSearchParams({ chainId: String(chainId), search: row.txHash, surface: "governance" });
    linkedContexts.push({
      kind: "activity",
      entityId: row.txHash,
      route: `/activity?${params.toString()}`,
    });
  }
  const rewardReasonCodes = dedupeStrings([
    ...row.poolAssociation.reasonCodes,
    ...(row.doubleCountingNoteKey ? [row.doubleCountingNoteKey] : []),
  ]);

  return {
    ...emptySelectedDetail(),
    selectionKind: "reward",
    selectionId: row.governanceRewardId,
    actionSummary: {
      labelKey: `governance:rewards.${row.rewardType}`,
      contextLabel: row.context.label,
    },
    transaction: {
      txHash: row.txHash,
      occurredAt: row.claimedAt,
      externalTxUrl: row.txHash ? getExplorerTxUrl(chainId, row.txHash) : null,
    },
    protocolSurface: row.rewardType === "bribe" ? "briber" : row.rewardType === "fee" ? "fee_distributor" : "reward_distributor",
    tokenMovements: [
      {
        tokenSymbol: row.token.symbol,
        tokenAddress: row.token.address,
        amount: row.amount,
        amountUsd: row.valueUsdAtClaim,
        direction: "in",
      },
    ],
    valueEffect: {
      valueUsd: row.valueUsdAtClaim,
      coverageState: row.coverageState,
    },
    epochContext: row.epochId ? { epochId: row.epochId, label: `Epoch ${row.epochId}` } : null,
    poolContext: row.pool,
    classificationEvidence: {
      basis: ["persistedGovernanceRewardRow", "rewardEventIdentity", row.poolAssociation.rule],
      reasonCodes: rewardReasonCodes,
      missingEvidenceReasonCodes: row.poolAssociation.status === "explicit" ? [] : row.poolAssociation.reasonCodes,
    },
    linkedContexts,
    coverageNotes: {
      coverageState: row.coverageState,
      confidence: row.confidence,
      affectsTotals: row.affectsTotals,
      reasonCodes: rewardReasonCodes,
    },
    sourceEvidenceRefs: row.sourceEvidenceRefs,
  };
}

function selectedDetailFromEvent(row: GovernanceRepositoryEventRow, chainId: number): GovernanceSelectedDetail {
  const context = resolveEventMetadataContext(row);
  const linkedContexts: GovernanceSelectedDetail["linkedContexts"] = [];
  const activityParams = new URLSearchParams({
    chainId: String(chainId),
    governanceEventId: row.governanceEventId,
    surface: "governance",
  });
  linkedContexts.push({
    kind: "activity",
    entityId: row.governanceEventId,
    route: `/activity?${activityParams.toString()}`,
  });
  if (context.poolId) {
    linkedContexts.push({
      kind: "pool",
      entityId: context.poolId,
      route: `/pools/${context.poolId}?chainId=${chainId}`,
    });
  }

  return {
    ...emptySelectedDetail(),
    selectionKind: "event",
    selectionId: row.governanceEventId,
    actionSummary: {
      labelKey: `governance:events.${row.eventType}`,
      contextLabel: row.protocolSurface,
    },
    transaction: {
      txHash: row.txHash,
      occurredAt: row.occurredAt,
      externalTxUrl: getExplorerTxUrl(chainId, row.txHash),
    },
    protocolSurface: row.protocolSurface,
    tokenMovements: context.tokenMovements,
    valueEffect: {
      valueUsd: context.valueUsd,
      coverageState: row.coverageState,
    },
    epochContext: context.epochId ? {
      epochId: context.epochId,
      label: `Epoch ${context.epochId}`,
      coverageState: row.coverageState,
    } : null,
    poolContext: context.poolId ? {
      poolId: context.poolId,
      label: context.poolLabel ?? context.poolId,
      coverageState: row.coverageState,
    } : null,
    classificationEvidence: {
      basis: context.evidenceBasis.length > 0 ? context.evidenceBasis : ["persistedGovernanceEvent"],
      reasonCodes: context.reasonCodes,
      missingEvidenceReasonCodes: row.coverageState === "full" ? [] : context.reasonCodes,
    },
    linkedContexts,
    coverageNotes: {
      coverageState: row.coverageState,
      confidence: row.confidence,
      affectsTotals: row.coverageState !== "excluded" && row.coverageState !== "unsupported",
      reasonCodes: row.reasonCodes,
    },
    sourceEvidenceRefs: context.sourceEvidenceRefs,
  };
}

function selectedDetailFromEpoch(row: GovernanceEpochSummary, chainId: number): GovernanceSelectedDetail {
  const rewardValues = [row.feesUsd, row.bribesUsd, row.rebasesUsd]
    .map(asNumber)
    .filter((value): value is number => value !== null);
  const valueUsd = rewardValues.length > 0 ? fixed(sumUsd(rewardValues.map((value) => value))) : null;
  const linkedContexts = row.votedPools.map((pool) => ({
    kind: "pool" as const,
    entityId: pool.poolId,
    route: `/pools/${pool.poolId}?chainId=${chainId}`,
  }));
  const reasonCodes = row.coverageState === "full" ? [] : ["partialEpochContext"];

  return {
    ...emptySelectedDetail(),
    selectionKind: "epoch",
    selectionId: row.epochId,
    actionSummary: {
      labelKey: "governance:detail.epochSummary",
      contextLabel: row.epochLabel,
    },
    protocolSurface: "voter",
    valueEffect: {
      valueUsd,
      coverageState: row.coverageState,
    },
    epochContext: {
      epochId: row.epochId,
      label: row.epochLabel,
      epochStartAt: row.epochStartAt,
      epochEndAt: row.epochEndAt,
      voteMode: row.voteMode,
      resetState: row.resetState,
      rewardState: row.rewardState,
      votedPools: row.votedPools,
    },
    poolContext: row.votedPools.length === 1 ? {
      poolId: row.votedPools[0]!.poolId,
      label: row.votedPools[0]!.label,
      weightPercent: row.votedPools[0]!.weightPercent,
    } : null,
    classificationEvidence: {
      basis: row.liveBallot
        ? ["liveLockBallot", ...(row.liveBallot.storedCard ? ["persistedGovernanceEpochSummary"] : [])]
        : ["persistedGovernanceEpochSummary"],
      reasonCodes,
      missingEvidenceReasonCodes: reasonCodes,
    },
    linkedContexts,
    coverageNotes: {
      coverageState: row.coverageState,
      confidence: row.confidence,
      affectsTotals: false,
      reasonCodes,
    },
    sourceEvidenceRefs: [],
  };
}

function selectedDetailFromLock(row: GovernanceLockPanel): GovernanceSelectedDetail {
  const reasonCodes = dedupeStrings([
    ...row.reasonCodes,
    // A lock read from the chain explains its own gaps with the live read's reasons.
    ...(!row.reasonCodes.some((code) => code.startsWith("live_")) && (row.lockedAeroAmount === null || row.veAeroExposure === null)
      ? ["missingGovernanceCurrentState"] : []),
  ]);

  return {
    ...emptySelectedDetail(),
    selectionKind: "lock",
    selectionId: governanceLockIdentity(row),
    actionSummary: {
      labelKey: "governance:detail.lockSummary",
      contextLabel: row.lockId,
    },
    transaction: {
      txHash: null,
      occurredAt: row.createdAt,
      externalTxUrl: null,
    },
    protocolSurface: "voting_escrow",
    valueEffect: {
      valueUsd: row.lockedAeroValueUsd,
      coverageState: row.coverageState,
    },
    epochContext: {
      lockId: row.lockId,
      lockKind: row.lockKind,
      status: row.status,
      createdAt: row.createdAt,
      expiresAt: row.expiresAt,
      managedTokenId: row.managedTokenId,
      lockedAeroAmount: row.lockedAeroAmount,
      veAeroExposure: row.veAeroExposure,
      lifecycleEventCount: row.lifecycle.length,
      recentLifecycle: row.lifecycle.slice(-8),
    },
    classificationEvidence: {
      basis: ["persistedGovernanceLockRow", "explicitLockTokenId"],
      reasonCodes,
      missingEvidenceReasonCodes: row.coverageState === "full" ? [] : reasonCodes,
    },
    coverageNotes: {
      coverageState: row.coverageState,
      confidence: row.confidence,
      affectsTotals: false,
      reasonCodes,
    },
    sourceEvidenceRefs: [],
  };
}

function buildSelectedDetail(input: {
  request: GovernanceRequest;
  repository: GovernanceRepositoryResult;
}) {
  const explicitSnapshot = input.repository.metricSnapshot?.selectedDetail;
  if (explicitSnapshot) return explicitSnapshot;
  const target: GovernanceSelectedDetailTarget | null = input.repository.selectedDetailTarget;
  if (target?.kind === "lock") return selectedDetailFromLock(target.lock);
  if (target?.kind === "reward") return selectedDetailFromReward(target.reward, input.request.chainId);
  if (target?.kind === "event") return selectedDetailFromEvent(target.event, input.request.chainId);
  if (target?.kind === "epoch") {
    // The same slice of the epoch its card shows for the selected lock.
    const [epoch] = scopeEpochsToLock([target.epoch], input.request.lock).epochs;
    return epoch ? selectedDetailFromEpoch(epoch, input.request.chainId) : emptySelectedDetail();
  }
  return emptySelectedDetail();
}

export function buildLockedGovernanceResponse(input: GovernanceRequest, analysis: GovernanceAnalysisState): GovernanceResponse {
  return {
    screenKind: "locked",
    walletAddress: input.walletAddress,
    chainId: input.chainId,
    analysis,
    filters: {
      ...input,
      activeChips: createGovernanceActiveChips(input),
    },
    summary: buildEmptyGovernanceSummary(["analysisNotReady"]),
    locks: {
      rows: [],
      primaryLockId: null,
      primaryLock: null,
    },
    epochTimeline: { epochs: [] },
    rewardBreakdown: buildRewardBreakdown([]),
    rewards: {
      rows: [],
      pagination: {
        page: input.page,
        pageSize: input.pageSize,
        totalRows: 0,
        totalPages: 0,
      },
    },
    selectedDetail: emptySelectedDetail(),
    availableFilters: {
      rewardTypes: [],
      tokens: [],
      epochs: [],
      protocolSurfaces: [],
    },
  };
}

/** What the register shows per lock, from the claims and events that name it. */
function withRegisterFacts(panel: GovernanceLockPanel, rewards: GovernanceRewardRow[]): GovernanceLockPanel {
  const claims = rewards.filter((reward) => panel.lockExposureId !== null && reward.lockExposureId === panel.lockExposureId);
  const valued = claims.flatMap((reward) => reward.valueUsdAtClaim === null ? [] : [reward.valueUsdAtClaim]);
  const activity = [...panel.lifecycle.map((item) => item.occurredAt), ...claims.flatMap((reward) => reward.claimedAt ? [reward.claimedAt] : [])].sort();
  return {
    ...panel,
    lastActivityAt: activity.at(-1) ?? null,
    rewardsClaimedCount: claims.length,
    rewardsClaimedUsd: claims.length > 0 && valued.length === claims.length ? sumDecimals(valued) : null,
    remainingDays: remainingDays(panel.expiresAt),
  };
}

/** Applied again after the live read, which replaces the lock rows. */
export function withLockRegister(response: GovernanceResponse, rewards: GovernanceRewardRow[]): GovernanceResponse {
  const rows = response.locks.rows.map((panel) => withRegisterFacts(panel, rewards));
  const primary = response.locks.primaryLock;
  return {
    ...response,
    locks: { ...response.locks, rows, primaryLock: primary ? withRegisterFacts(primary, rewards) : primary },
    summary: response.summary ? { ...response.summary, locks: countLocks(rows) } : response.summary,
  };
}

function countLocks(rows: GovernanceLockPanel[]) {
  const past = rows.filter((row) => row.status === "withdrawn" || row.status === "expired").length;
  return {
    active: rows.filter((row) => row.status === "active").length,
    managed: rows.filter((row) => row.managedTokenId !== null || row.lockKind === "managed_or_relay" || row.lockKind === "deposited_managed").length,
    past,
  };
}

export function buildReadyGovernanceResponse(input: {
  request: GovernanceRequest;
  repository: GovernanceRepositoryResult;
  analysis: GovernanceAnalysisState;
}): GovernanceResponse {
  const primaryLock = resolvePrimaryGovernanceLockPanel({
    rows: input.repository.lockPanels,
    primaryLockId: input.repository.primaryLockId,
  });
  const hasGovernanceData = Boolean(
    input.repository.lockPanels.length > 0 ||
    input.repository.epochs.length > 0 ||
    input.repository.allRewardRows.length > 0 ||
    input.repository.events.length > 0,
  );
  const lockPanels = input.repository.lockPanels.map((panel) => withRegisterFacts(panel, input.repository.allRewardRows));
  return {
    screenKind: hasGovernanceData ? "ready" : "empty",
    walletAddress: input.request.walletAddress,
    chainId: input.request.chainId,
    analysis: input.analysis,
    filters: {
      ...input.request,
      activeChips: createGovernanceActiveChips(input.request),
    },
    summary: { ...buildSummary(input.repository), locks: countLocks(input.repository.lockPanels) },
    locks: {
      rows: lockPanels,
      primaryLockId: input.repository.primaryLockId,
      primaryLock: primaryLock ? withRegisterFacts(primaryLock, input.repository.allRewardRows) : primaryLock,
    },
    epochTimeline: scopeEpochsToLock(input.repository.epochs, input.request.lock),
    rewardBreakdown: buildRewardBreakdown(input.repository.allRewardRows
      .filter((row) => !input.request.lock || row.lockExposureId === input.request.lock)),
    rewards: {
      rows: input.repository.rewardRows.map((row) => ({ ...row, money: toMoneyValue({ amount: row.amount, usd: row.valueUsdAtClaim }) })),
      pagination: {
        page: input.request.page,
        pageSize: input.request.pageSize,
        totalRows: input.repository.totalRewardRows,
        totalPages: Math.ceil(input.repository.totalRewardRows / input.request.pageSize),
      },
    },
    selectedDetail: buildSelectedDetail(input),
    availableFilters: input.repository.availableFilters,
  };
}

export async function getGovernanceDataView(input: GovernanceRequest): Promise<GovernanceResponse> {
  const { run, freshness, slices } = await readGovernanceAnalysisContext(input);
  const failedSlices = slices.filter((slice) => slice.status === "failed").length;
  const lastSuccessfulRunAt = freshness?.lastAnalyzedAt ?? run?.completedAt ?? null;
  const projectedStatus = projectAnalysisStatus({
    latestRunStatus: run?.status ?? null,
    lastSuccessfulRunAt,
    coverageReasons: run?.coverageReasonsJson ?? [],
    failedSliceCount: failedSlices,
  });
  const analysis: GovernanceAnalysisState = {
    status: projectedStatus.status,
    runId: run?.id ?? freshness?.lastSuccessfulRunId ?? null,
    completedAt: lastSuccessfulRunAt?.toISOString() ?? null,
    isStale: projectedStatus.status === "stale",
  };

  const readable = readableAnalysisStatus({ status: projectedStatus.status, lastSuccessfulRunAt });

  if (readable !== "ready" && readable !== "stale") {
    return buildLockedGovernanceResponse(input, analysis);
  }

  const repository = await findGovernanceDataView(input);
  const accounted = buildReadyGovernanceResponse({ request: input, repository, analysis: { ...analysis, status: readable, isStale: readable === "stale" } });
  const snapshot = await getLiveSnapshot(input).catch(() => null);
  const read = applyLiveEpochVotes(applyLiveGovernance(accounted, snapshot), snapshot, {
    gaugePools: await votedGaugePools(snapshot, input.chainId),
    lock: input.lock,
  });
  const live = withLiveEpochDetail(withLiveLockDetail(withLockRegister(read, repository.allRewardRows), input), input);
  return withGovernanceReturn(live, repository, input).catch(() => live);
}

/**
 * The selected epoch as its card shows it after the live ballot: a card the overlay added or
 * changed is not among the stored rows the detail was first resolved from.
 */
export function withLiveEpochDetail(
  response: GovernanceResponse,
  request: Pick<GovernanceRequest, "selectedKind" | "selectedGovernanceId">,
): GovernanceResponse {
  if (request.selectedKind !== "epoch" || !request.selectedGovernanceId) return response;
  const epoch = response.epochTimeline.epochs.find((item) => item.epochId === request.selectedGovernanceId);
  return epoch ? { ...response, selectedDetail: selectedDetailFromEpoch(epoch, response.chainId) } : response;
}

/**
 * The pool each gauge was registered for, from the stored Aero catalog (a database read),
 * only when a live ballot names gauges. Unreadable leaves every gauge without a pool.
 */
async function votedGaugePools(result: LiveSnapshotResult | null, chainId: number): Promise<ReadonlyMap<string, string>> {
  const snapshot = result && result.status !== "unavailable" ? result.snapshot : null;
  const named = snapshot?.locks.some((lock) => lock.votes?.kind === "chain_allocations" && (lock.votes.gauges?.length ?? 0) > 0);
  if (!named) return new Map();
  return aeroCatalogDbStore.readCatalog(chainId).then((catalog) => catalog.gauges).catch(() => new Map());
}

/** Whether the lock's own history adds up to what it holds now. */
function historyExplains(lock: GovernanceLockPanel, chainId: number, address: string, amount: number) {
  const migratedAt = lock.lifecycle.findIndex((item) => item.eventType === "lock_migrated");
  // A migrated successor repeats its predecessor's events: its own history starts at the migration.
  const own = migratedAt > 0 ? { ...lock, lifecycle: lock.lifecycle.slice(migratedAt) } : lock;
  const explained = lockQuantityHistory([{ kind: "lock", lockPanel: own }], chainId).changes
    .filter((change) => change.tokenAddress === address)
    .reduce((sum, change) => sum + change.amount, 0);
  return Math.abs(explained - amount) < 1e-6;
}

/**
 * What each held lock holds now, for the return's average. A lock whose own history does
 * not say when it began (such as one only the live read knows) has no usable amount:
 * the start of another lock of the same token cannot stand in for it. Nor has one whose
 * live balance changed since the analysis.
 */
export function heldLockAmounts(rows: GovernanceLockPanel[], chainId: number, accounted: GovernanceLockPanel[] = []) {
  // An open lock of the analysis that no current row carries (by id, or by its whole
  // history inside a Relay stake) left since then: its token has no capital basis.
  const missing = accounted.filter((lock) => lock.status !== "withdrawn" && !rows.some((row) =>
    row.lockExposureId === lock.lockExposureId
    || ((lock.lifecycle?.length ?? 0) > 0 && lock.lifecycle.every((item) => row.lifecycle?.some((other) => other.eventId === item.eventId)))));
  const unknown = missing.map((lock) => ({ address: lockTokenAddress(chainId, lock.lockExposureId), amount: null as number | null }));
  return unknown.concat(rows.filter((row) => row.status !== "withdrawn").map((row) => {
    const address = lockTokenAddress(chainId, row.lockExposureId);
    const started = address ? lockQuantityHistory([{ kind: "lock", lockPanel: row }], chainId).heldFrom.has(address) : false;
    const amount = asNumber(row.lockedAeroAmount);
    return { address, amount: started && amount !== null && historyExplains(row, chainId, address!, amount) ? amount : null };
  }));
}

/** Return of the locks from stored reward values and price history; no provider is called. */
async function withGovernanceReturn(
  response: GovernanceResponse,
  repository: GovernanceRepositoryResult,
  input: GovernanceRequest,
): Promise<GovernanceResponse> {
  const now = new Date();
  const history = lockQuantityHistory(
    repository.lockPanels.map((lockPanel) => ({ kind: "lock", lockPanel })),
    input.chainId,
  );
  const held = heldLockAmounts(response.locks.rows, input.chainId, repository.lockPanels);
  const addresses = [...new Set([
    ...history.changes.map((change) => change.tokenAddress),
    ...held.flatMap((row) => row.address ?? []),
  ])];
  if (addresses.length === 0) return response;

  const start = Math.min(...[...history.heldFrom.values()].map((date) => date.getTime()), now.getTime());
  const dayRows: string[] = [];
  for (let day = Math.floor(start / 86_400_000); day <= Math.floor(now.getTime() / 86_400_000); day += 1) {
    dayRows.push(new Date(day * 86_400_000).toISOString().slice(0, 10));
  }
  const { priceSeriesByToken } = buildDailyPriceSeriesByToken({
    dayRows,
    priceRows: await readPrices({ chainId: input.chainId, tokenAddresses: addresses, endAt: now }),
    capturedAt: now,
  });
  const result = governanceReturn({
    rewards: repository.allRewardRows,
    tokens: addresses.map((address) => {
      const rows = held.filter((row) => row.address === address);
      return {
        lockedNow: rows.some((row) => row.amount === null) ? null : sumUsd(rows.map((row) => row.amount!)),
        changes: history.changes.filter((change) => change.tokenAddress === address),
        heldFrom: history.heldFrom.get(address),
        priceByDay: priceSeriesByToken.get(address) ?? new Map(),
      };
    }),
    now,
  });

  return {
    ...response,
    summary: {
      ...response.summary,
      estimatedGovernanceReturn: result.annualizedPct === null
        ? emptyValue(result.reasonCodes)
        : {
            ...valueState({ value: String(result.annualizedPct), coverageState: "partial", confidence: "medium", reasonCodes: [] }),
            periodPct: result.periodPct,
            periodDays: result.days,
            excludedUnpricedBribes: result.excludedUnpricedBribes,
          },
    },
  };
}

/**
 * A selected lock shows the same current figures as its panel. A lock that only the live read
 * knows is not resolved from stored rows, so the requested one is looked up here first.
 */
export function withLiveLockDetail(
  response: GovernanceResponse,
  request: Pick<GovernanceRequest, "selectedKind" | "selectedGovernanceId">,
): GovernanceResponse {
  const requestedId = request.selectedKind === "lock" || !request.selectedKind ? request.selectedGovernanceId : null;
  const requested = requestedId
    ? response.locks.rows.find((row) => governanceLockIdentity(row) === requestedId || row.lockId === requestedId)
    : undefined;
  if (!requested && response.selectedDetail.selectionKind !== "lock") return response;
  const panel = requested
    ?? response.locks.rows.find((row) => governanceLockIdentity(row) === response.selectedDetail.selectionId);
  return panel ? { ...response, selectedDetail: selectedDetailFromLock(panel) } : response;
}
