import type { GovernanceLockPanel, GovernanceResponse } from "@/server/governance/governance.types";

function dedupe<TValue>(values: TValue[]) {
  return Array.from(new Set(values));
}

function stableRecordKey(value: Record<string, unknown>) {
  return JSON.stringify(Object.keys(value).sort().reduce<Record<string, unknown>>((acc, key) => {
    acc[key] = value[key];
    return acc;
  }, {}));
}

function dedupeRecords<TValue extends Record<string, unknown>>(values: TValue[]) {
  const seen = new Set<string>();
  return values.filter((value) => {
    const key = stableRecordKey(value);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function dedupeLinkedContexts<TValue extends { kind: string; entityId: string; route: string }>(values: TValue[]) {
  const seen = new Set<string>();
  return values.filter((value) => {
    const key = `${value.kind}:${value.entityId}:${value.route}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function normalizeReasonCodes<TValue extends { reasonCodes: string[] }>(value: TValue): TValue {
  return {
    ...value,
    reasonCodes: dedupe(value.reasonCodes),
  };
}

function normalizeLockPanel<TValue extends GovernanceLockPanel | null>(lockPanel: TValue): TValue {
  if (!lockPanel) return lockPanel;
  return {
    ...lockPanel,
    reasonCodes: dedupe(lockPanel.reasonCodes),
    lifecycle: [...lockPanel.lifecycle].sort((left, right) => left.occurredAt.localeCompare(right.occurredAt)),
  } as TValue;
}

export function mapGovernanceResponseToViewModel(response: GovernanceResponse): GovernanceResponse {
  const lockRows = response.locks.rows.map((lock) => normalizeLockPanel(lock));
  const primaryLock = lockRows.find((lock) => (lock.lockExposureId ?? lock.lockId) === response.locks.primaryLockId)
    ?? normalizeLockPanel(response.locks.primaryLock);
  return {
    ...response,
    walletAddress: response.walletAddress.toLowerCase(),
    summary: {
      ...response.summary,
      lockedAero: normalizeReasonCodes(response.summary.lockedAero),
      veAeroExposure: normalizeReasonCodes(response.summary.veAeroExposure),
      lockExpiry: normalizeReasonCodes(response.summary.lockExpiry),
      governanceRewardsClaimedUsd: normalizeReasonCodes(response.summary.governanceRewardsClaimedUsd),
      estimatedGovernanceReturn: normalizeReasonCodes(response.summary.estimatedGovernanceReturn),
      overallCoverage: normalizeReasonCodes(response.summary.overallCoverage),
    },
    locks: {
      rows: lockRows,
      primaryLockId: response.locks.primaryLockId,
      primaryLock,
    },
    epochTimeline: {
      ...response.epochTimeline,
      epochs: [...response.epochTimeline.epochs].sort((left, right) =>
        (left.epochStartAt ?? left.epochId).localeCompare(right.epochStartAt ?? right.epochId),
      ),
    },
    rewardBreakdown: {
      ...response.rewardBreakdown,
      segments: [...response.rewardBreakdown.segments].sort((left, right) => Number(right.valueUsd ?? 0) - Number(left.valueUsd ?? 0)),
    },
    rewards: {
      ...response.rewards,
      rows: [...response.rewards.rows].sort((left, right) =>
        (right.claimedAt ?? "").localeCompare(left.claimedAt ?? ""),
      ),
    },
    selectedDetail: {
      ...response.selectedDetail,
      classificationEvidence: {
        ...response.selectedDetail.classificationEvidence,
        basis: dedupe(response.selectedDetail.classificationEvidence.basis),
        reasonCodes: dedupe(response.selectedDetail.classificationEvidence.reasonCodes),
        missingEvidenceReasonCodes: dedupe(response.selectedDetail.classificationEvidence.missingEvidenceReasonCodes),
      },
      coverageNotes: {
        ...response.selectedDetail.coverageNotes,
        reasonCodes: dedupe(response.selectedDetail.coverageNotes.reasonCodes),
      },
      linkedContexts: dedupeLinkedContexts(response.selectedDetail.linkedContexts),
      sourceEvidenceRefs: dedupeRecords(response.selectedDetail.sourceEvidenceRefs),
    },
  };
}
