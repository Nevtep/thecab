import type { MoneyValue } from "@/server/money/money-value";
import type {
  GOVERNANCE_CONFIDENCE_STATES,
  GOVERNANCE_COVERAGE_STATES,
  GOVERNANCE_ERROR_CODES,
  GOVERNANCE_EVENT_TYPES,
  GOVERNANCE_PROTOCOL_SURFACES,
  GOVERNANCE_REWARD_TYPES,
  GOVERNANCE_SORT_KEYS,
} from "@/server/governance/governance.contract";

export type GovernanceEventType = Exclude<typeof GOVERNANCE_EVENT_TYPES[number], "all">;
export type GovernanceRewardType = Exclude<typeof GOVERNANCE_REWARD_TYPES[number], "all">;
export type GovernanceProtocolSurface = Exclude<typeof GOVERNANCE_PROTOCOL_SURFACES[number], "all">;
export type GovernanceCoverageState = typeof GOVERNANCE_COVERAGE_STATES[number];
export type GovernanceConfidence = typeof GOVERNANCE_CONFIDENCE_STATES[number];
export type GovernanceSortKey = typeof GOVERNANCE_SORT_KEYS[number];
export type GovernanceErrorCode = typeof GOVERNANCE_ERROR_CODES[number];
export type GovernanceLockKind = "direct" | "deposited_managed" | "managed_or_relay" | "protocol_grant" | "unknown";

export type GovernanceAnalysisState = {
  status: "not_analyzed" | "queued" | "running" | "ready" | "failed" | "stale";
  runId: string | null;
  completedAt: string | null;
  isStale: boolean;
};

export type GovernanceValueState = {
  value: string | null;
  valueUsd?: string | null;
  coverageState: GovernanceCoverageState;
  confidence: GovernanceConfidence;
  reasonCodes: string[];
  /** When a figure read from the chain was taken. */
  asOf?: string | null;
  /** Return over the days the figure was measured on, before annualizing. */
  periodPct?: number | null;
  periodDays?: number | null;
  delegated?: boolean;
  excludedUnpricedBribes?: number;
};

export type GovernanceSummary = {
  lockedAero: GovernanceValueState;
  veAeroExposure: GovernanceValueState;
  lockExpiry: {
    /** Every current lock is permanent: there is no date to show. */
    permanent?: boolean;
    expiresAt: string | null;
    remainingDays: number | null;
    coverageState: GovernanceCoverageState;
    confidence: GovernanceConfidence;
    reasonCodes: string[];
  };
  governanceRewardsClaimedUsd: GovernanceValueState;
  estimatedGovernanceReturn: GovernanceValueState;
  /** Locks in the register; absent before the register is read. */
  locks?: { active: number; managed: number; past: number };
  overallCoverage: {
    coverageState: GovernanceCoverageState;
    confidence: GovernanceConfidence;
    reasonCodes: string[];
  };
};

export type GovernanceLockPanel = {
  lockExposureId: string | null;
  lockId: string | null;
  lockKind: GovernanceLockKind;
  status: "active" | "expired" | "withdrawn" | "partial" | "unknown";
  createdAt: string | null;
  expiresAt: string | null;
  managedTokenId: string | null;
  /** Its voting power is exercised by a Relay, so the wallet has none to show. */
  delegated?: boolean;
  /** Aero sAERO stake: the lock `delegates(tokenId)` names, read live; null when unreadable. */
  delegateTokenId?: string | null;
  permanent?: boolean;
  lockedAeroAmount: string | null;
  lockedAeroValueUsd: string | null;
  veAeroExposure: string | null;
  coverageState: GovernanceCoverageState;
  confidence: GovernanceConfidence;
  reasonCodes: string[];
  lifecycle: GovernanceLockLifecycleItem[];
  /** Relays this lock was deposited into: its history continues in that Relay stake. */
  relayAddresses?: string[];
  /** Latest lifecycle event or claim evidenced for this lock. */
  lastActivityAt?: string | null;
  rewardsClaimedCount?: number;
  /** Null without claims, or when any claim of the lock has no value. */
  rewardsClaimedUsd?: string | null;
  remainingDays?: number | null;
};

export type GovernanceLockLifecycleItem = {
  eventId: string;
  eventType: GovernanceEventType;
  occurredAt: string;
  amountDelta: string | null;
  durationDeltaDays: number | null;
  txHash?: string | null;
  coverageState: GovernanceCoverageState;
  confidence: GovernanceConfidence;
};

export type GovernanceEpochSummary = {
  epochId: string;
  epochLabel: string;
  epochStartAt: string | null;
  epochEndAt: string | null;
  votedPools: Array<{
    poolId: string;
    label: string;
    weightPercent: string | null;
  }>;
  voteMode: "manual" | "relay" | "mixed" | "unknown";
  resetState: "not_reset" | "reset" | "unknown";
  rewardState: "claimed" | "pending" | "none" | "partial" | "unknown";
  feesUsd: string | null;
  bribesUsd: string | null;
  rebasesUsd: string | null;
  coverageState: GovernanceCoverageState;
  confidence: GovernanceConfidence;
  /** What each lock did in this epoch; absent in analyses stored before it existed. */
  byLock?: Record<string, GovernanceEpochLockSlice>;
  /** Set when the voted pools are the current ballot read live; `storedCard` says the analysis had the week too. */
  liveBallot?: { asOf: string; storedCard: boolean };
};

export type GovernanceEpochLockSlice = Pick<
  GovernanceEpochSummary,
  "votedPools" | "voteMode" | "resetState" | "rewardState" | "feesUsd" | "bribesUsd" | "rebasesUsd" | "coverageState" | "confidence"
>;

export type GovernanceRewardRow = {
  governanceRewardId: string;
  rewardEventId: string | null;
  governanceEventId: string | null;
  txHash: string | null;
  claimedAt: string | null;
  /** Lock the claim names in its own evidence; null when it names none. */
  lockExposureId?: string | null;
  rewardType: GovernanceRewardType;
  token: {
    address: string | null;
    symbol: string;
    iconUrl: string | null;
  };
  amount: string | null;
  valueUsdAtClaim: string | null;
  money?: MoneyValue;
  epochId: string | null;
  pool: {
    poolId: string;
    label: string;
  } | null;
  coverageState: GovernanceCoverageState;
  confidence: GovernanceConfidence;
  affectsTotals: boolean;
  poolAssociation: {
    status: "explicit" | "unassociated";
    rule: string;
    reasonCodes: string[];
  };
  doubleCountingNoteKey: string | null;
  context: {
    kind: "epoch" | "pool" | "reward" | "unknown";
    label: string;
  };
  sourceEvidenceRefs: Array<Record<string, unknown>>;
};

export type GovernanceSelectedDetail = {
  selectionKind: "lock" | "event" | "reward" | "epoch" | "metric" | "empty";
  selectionId: string | null;
  actionSummary: {
    labelKey: string;
    contextLabel: string | null;
  };
  transaction: {
    txHash: string | null;
    occurredAt: string | null;
    externalTxUrl: string | null;
  };
  protocolSurface: GovernanceProtocolSurface | "unknown";
  tokenMovements: Array<Record<string, unknown>>;
  valueEffect: {
    valueUsd: string | null;
    coverageState: GovernanceCoverageState;
  };
  epochContext: Record<string, unknown> | null;
  poolContext: Record<string, unknown> | null;
  classificationEvidence: {
    basis: string[];
    reasonCodes: string[];
    missingEvidenceReasonCodes: string[];
  };
  linkedContexts: Array<{
    kind: "activity" | "reward" | "pool";
    entityId: string;
    route: string;
  }>;
  coverageNotes: {
    coverageState: GovernanceCoverageState;
    confidence: GovernanceConfidence;
    affectsTotals: boolean;
    reasonCodes: string[];
  };
  sourceEvidenceRefs: Array<Record<string, unknown>>;
};

export type GovernanceResponse = {
  screenKind: "locked" | "empty" | "ready";
  walletAddress: string;
  chainId: number;
  analysis: GovernanceAnalysisState;
  filters: GovernanceFilters;
  summary: GovernanceSummary;
  locks: {
    rows: GovernanceLockPanel[];
    primaryLockId: string | null;
    primaryLock: GovernanceLockPanel | null;
  };
  epochTimeline: {
    epochs: GovernanceEpochSummary[];
    /** False when the selected lock cannot be told apart in the stored epochs. */
    scopedToLock?: boolean;
  };
  rewardBreakdown: {
    totalValueUsd: string | null;
    coverageState: GovernanceCoverageState;
    segments: Array<{
      rewardType: GovernanceRewardType;
      valueUsd: string | null;
      percent: string | null;
      coverageState: GovernanceCoverageState;
    }>;
  };
  rewards: {
    rows: GovernanceRewardRow[];
    pagination: {
      page: number;
      pageSize: number;
      totalRows: number;
      totalPages: number;
    };
  };
  selectedDetail: GovernanceSelectedDetail;
  availableFilters: Record<string, unknown>;
};

export type GovernanceFilters = {
  search: string;
  datePreset: "7d" | "30d" | "90d" | "1y" | "all" | "custom";
  eventType: typeof GOVERNANCE_EVENT_TYPES[number];
  rewardType: typeof GOVERNANCE_REWARD_TYPES[number];
  protocolSurface: typeof GOVERNANCE_PROTOCOL_SURFACES[number];
  epochId: string | null;
  poolId: string | null;
  tokenAddress: string | null;
  coverage: GovernanceCoverageState | null;
  confidence: GovernanceConfidence | null;
  selectedKind: "lock" | "event" | "reward" | "epoch" | "metric" | null;
  selectedGovernanceId: string | null;
  /** Lock whose rewards are listed; null lists every lock's. */
  lock?: string | null;
  sort: {
    key: GovernanceSortKey;
    direction: "asc" | "desc";
  };
  page: number;
  pageSize: 10 | 25 | 50;
  activeChips: Array<{
    id: string;
    labelKey: string;
    value: string;
    removeTarget: string;
  }>;
};

export type GovernanceRequest = Omit<GovernanceFilters, "activeChips"> & {
  walletAddress: string;
  chainId: number;
};
