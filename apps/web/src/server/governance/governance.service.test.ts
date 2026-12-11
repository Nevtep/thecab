import { filterGovernanceRewards, scopeEpochsToLock } from "@/server/governance/governance.repository";
import assert from "node:assert/strict";
import test from "node:test";

import {
  buildEmptyGovernanceSummary,
  buildLockedGovernanceResponse,
  buildReadyGovernanceResponse,
  heldLockAmounts,
  createGovernanceActiveChips,
  withLiveEpochDetail,
  withLiveLockDetail,
  withLockRegister,
} from "@/server/governance/governance.service";
import type {
  GovernanceAnalysisState,
  GovernanceEpochSummary,
  GovernanceLockPanel,
  GovernanceRequest,
  GovernanceResponse,
  GovernanceRewardRow,
} from "@/server/governance/governance.types";
import type {
  GovernanceRepositoryEventRow,
  GovernanceRepositoryResult,
} from "@/server/governance/governance.repository";

const walletAddress = "0x1111111111111111111111111111111111111111";
const rewardId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

function request(overrides: Partial<GovernanceRequest> = {}): GovernanceRequest {
  return {
    walletAddress,
    chainId: 8453,
    search: "",
    datePreset: "all",
    eventType: "all",
    rewardType: "all",
    protocolSurface: "all",
    epochId: null,
    poolId: null,
    tokenAddress: null,
    coverage: null,
    confidence: null,
    selectedKind: null,
    selectedGovernanceId: null,
    sort: { key: "occurredAt", direction: "desc" },
    page: 1,
    pageSize: 10,
    ...overrides,
  };
}

const readyAnalysis: GovernanceAnalysisState = {
  status: "ready",
  runId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
  completedAt: "2026-05-30T00:00:00.000Z",
  isStale: false,
};

const lockPanel: GovernanceLockPanel = {
  lockExposureId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
  lockId: "170",
  lockKind: "direct",
  status: "active",
  createdAt: "2026-05-01T00:00:00.000Z",
  expiresAt: "2027-05-01T00:00:00.000Z",
  managedTokenId: null,
  lockedAeroAmount: "2203.245",
  lockedAeroValueUsd: "48264.31",
  veAeroExposure: "1845.771",
  coverageState: "full",
  confidence: "high",
  reasonCodes: [],
  lifecycle: [],
};

const epoch170: GovernanceEpochSummary = {
  epochId: "170",
  epochLabel: "Epoch 170",
  epochStartAt: "2026-05-20T00:00:00.000Z",
  epochEndAt: "2026-05-27T00:00:00.000Z",
  votedPools: [{ poolId: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee", label: "USDC / cbBTC", weightPercent: "100" }],
  voteMode: "manual",
  resetState: "not_reset",
  rewardState: "claimed",
  feesUsd: "250.00",
  bribesUsd: "1250.00",
  rebasesUsd: null,
  coverageState: "full",
  confidence: "high",
};

function reward(overrides: Partial<GovernanceRewardRow> = {}): GovernanceRewardRow {
  return {
    governanceRewardId: rewardId,
    rewardEventId: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
    governanceEventId: null,
    txHash: "0xdddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd",
    claimedAt: "2026-05-26T22:37:00.000Z",
    rewardType: "bribe",
    token: {
      address: "0x940181a94a35a4569e4529a3cdfb74e38fd98631",
      symbol: "AERO",
      iconUrl: null,
    },
    amount: "1250",
    valueUsdAtClaim: "1250.00",
    epochId: "170",
    pool: {
      poolId: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee",
      label: "USDC / cbBTC",
    },
    coverageState: "full",
    confidence: "high",
    affectsTotals: true,
    poolAssociation: {
      status: "explicit",
      rule: "persisted_explicit_pool_association",
      reasonCodes: ["explicitPoolAssociationPersisted"],
    },
    doubleCountingNoteKey: "governance:notes.explicitPoolContributionNoDoubleCount",
    context: {
      kind: "epoch",
      label: "Epoch 170",
    },
    sourceEvidenceRefs: [{ provider: "aerodrome", entity: "bribe-claim", id: "170" }],
    ...overrides,
  };
}

function event(overrides: Partial<GovernanceRepositoryEventRow> = {}): GovernanceRepositoryEventRow {
  return {
    governanceEventId: "11111111-1111-4111-8111-111111111111",
    txHash: "0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee",
    logIndex: 1,
    eventType: "vote_cast",
    occurredAt: "2026-05-26T20:00:00.000Z",
    protocolSurface: "voter",
    coverageState: "partial",
    confidence: "medium",
    reasonCodes: ["missingVoteWeight"],
    evidenceRefs: [{ provider: "etherscan", kind: "logs" }],
    metadata: {
      epochId: "170",
      poolId: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee",
      poolLabel: "USDC / cbBTC",
      tokenMovements: [{ tokenSymbol: "AERO", amount: "0", direction: "none" }],
      valueUsd: "0.00",
      governanceClassification: {
        evidenceBasis: ["decodedVoterCall"],
        reasonCodes: ["missingVoteWeight"],
      },
      sourceEvidenceRefs: [{ provider: "moralis", kind: "tx" }],
    },
    ...overrides,
  };
}

function repository(overrides: Partial<GovernanceRepositoryResult> = {}): GovernanceRepositoryResult {
  const primaryReward = reward();
  return {
    allRewardRows: [primaryReward],
    rewardRows: [primaryReward],
    totalRewardRows: 1,
    lockPanels: [lockPanel],
    primaryLockId: lockPanel.lockExposureId,
    epochs: [epoch170],
    events: [],
    selectedDetailTarget: { kind: "reward", reward: primaryReward },
    metricSnapshot: null,
    availableFilters: { rewardTypes: ["bribe"], tokens: [], epochs: [], protocolSurfaces: [] },
    ...overrides,
  };
}

test("buildEmptyGovernanceSummary keeps mandatory KPI slots present", () => {
  const summary = buildEmptyGovernanceSummary();

  assert.equal(summary.lockedAero.coverageState, "unavailable");
  assert.equal(summary.veAeroExposure.coverageState, "unavailable");
  assert.equal(summary.lockExpiry.remainingDays, null);
  assert.equal(summary.governanceRewardsClaimedUsd.value, null);
  assert.equal(summary.estimatedGovernanceReturn.reasonCodes[0], "explicitReturnUnavailable");
});

test("createGovernanceActiveChips reports active product filters", () => {
  const chips = createGovernanceActiveChips(request({
    datePreset: "30d",
    eventType: "vote_cast",
    rewardType: "bribe",
    protocolSurface: "voter",
    coverage: "partial",
    confidence: "low",
    selectedKind: "reward",
    selectedGovernanceId: rewardId,
  }));

  assert.deepEqual(chips.map((chip) => chip.id), ["datePreset", "eventType", "rewardType", "protocolSurface", "coverage", "confidence", "selectedGovernanceId"]);
});

test("buildLockedGovernanceResponse preserves filters without fabricating data", () => {
  const response = buildLockedGovernanceResponse(request({ rewardType: "bribe" }), {
    status: "queued",
    runId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
    completedAt: null,
    isStale: false,
  });

  assert.equal(response.screenKind, "locked");
  assert.equal(response.summary.lockedAero.value, null);
  assert.equal(response.rewards.pagination.totalRows, 0);
  assert.deepEqual(response.filters.activeChips.map((chip) => chip.id), ["rewardType"]);
});

test("buildReadyGovernanceResponse assembles first-screen surfaces from repository data", () => {
  const response = buildReadyGovernanceResponse({
    request: request({ selectedKind: "reward", selectedGovernanceId: rewardId }),
    analysis: readyAnalysis,
    repository: repository({
      allRewardRows: [reward(), reward({ governanceRewardId: "ffffffff-ffff-4fff-8fff-ffffffffffff", rewardType: "fee", valueUsdAtClaim: "250.00" })],
      rewardRows: [reward()],
      totalRewardRows: 2,
      availableFilters: { rewardTypes: ["bribe", "fee"], tokens: [], epochs: [], protocolSurfaces: [] },
    }),
  });

  assert.equal(response.screenKind, "ready");
  assert.equal(response.summary.lockedAero.value, "2203.245");
  assert.equal(response.summary.governanceRewardsClaimedUsd.valueUsd, "1500.00");
  assert.equal(response.locks.rows.length, 1);
  assert.equal(response.locks.primaryLockId, lockPanel.lockExposureId);
  assert.equal(response.locks.primaryLock?.lockId, "170");
  assert.equal(response.epochTimeline.epochs.length, 1);
  assert.equal(response.rewardBreakdown.segments.length, 2);
  assert.equal(response.selectedDetail.selectionKind, "reward");
  assert.equal(response.rewards.pagination.totalPages, 1);
});

test("buildReadyGovernanceResponse highlights the direct lock and totals every held lock", () => {
  const protocolGrantLock: GovernanceLockPanel = {
    ...lockPanel,
    lockExposureId: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
    lockId: "90",
    lockKind: "protocol_grant",
    lockedAeroAmount: "12",
    lockedAeroValueUsd: "24.00",
    veAeroExposure: "10",
    reasonCodes: ["protocolGrantLock"],
  };

  const response = buildReadyGovernanceResponse({
    request: request(),
    analysis: readyAnalysis,
    repository: repository({
      lockPanels: [protocolGrantLock, lockPanel],
      primaryLockId: lockPanel.lockExposureId,
    }),
  });

  assert.equal(response.locks.primaryLock?.lockId, "170");
  assert.equal(response.summary.lockedAero.value, "2215.245");
  assert.deepEqual(response.locks.rows.map((row) => row.lockKind), ["protocol_grant", "direct"]);
});

test("buildReadyGovernanceResponse reconciles rewardEventId selection and unassociated reward totals", () => {
  const rewardEventId = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
  const unassociated = reward({
    governanceRewardId: "ffffffff-ffff-4fff-8fff-ffffffffffff",
    rewardEventId,
    pool: null,
    coverageState: "partial",
    poolAssociation: {
      status: "unassociated",
      rule: "explicit_pool_evidence_required",
      reasonCodes: ["explicitPoolAssociationUnavailable"],
    },
    doubleCountingNoteKey: "governance:notes.unassociatedRewardNoPoolContribution",
    valueUsdAtClaim: "25.00",
  });
  const response = buildReadyGovernanceResponse({
    request: request({ selectedKind: "reward", selectedGovernanceId: rewardEventId }),
    analysis: readyAnalysis,
    repository: repository({
      allRewardRows: [unassociated],
      rewardRows: [unassociated],
      totalRewardRows: 1,
      epochs: [],
      events: [],
      selectedDetailTarget: { kind: "reward", reward: unassociated },
      availableFilters: { rewardTypes: ["bribe"], tokens: [], epochs: [], protocolSurfaces: [] },
    }),
  });

  assert.equal(response.summary.governanceRewardsClaimedUsd.valueUsd, "25.00");
  assert.equal(response.selectedDetail.selectionId, unassociated.governanceRewardId);
  assert.equal(response.selectedDetail.poolContext, null);
  assert.equal(response.selectedDetail.coverageNotes.affectsTotals, true);
  assert.ok(response.selectedDetail.coverageNotes.reasonCodes.includes("explicitPoolAssociationUnavailable"));
  assert.ok(response.selectedDetail.linkedContexts.some((link) => link.kind === "reward" && link.entityId === rewardEventId));
});

test("buildReadyGovernanceResponse exposes selected reward detail evidence and linked contexts", () => {
  const selected = reward({
    governanceEventId: "11111111-1111-4111-8111-111111111111",
    sourceEvidenceRefs: [
      { provider: "etherscan", kind: "logs", id: "claim" },
      { provider: "etherscan", kind: "logs", id: "claim" },
    ],
  });
  const response = buildReadyGovernanceResponse({
    request: request({ selectedKind: "reward", selectedGovernanceId: selected.governanceRewardId }),
    analysis: readyAnalysis,
    repository: repository({
      allRewardRows: [selected],
      rewardRows: [selected],
      selectedDetailTarget: { kind: "reward", reward: selected },
    }),
  });

  assert.equal(response.selectedDetail.selectionKind, "reward");
  assert.equal(response.selectedDetail.transaction.txHash, selected.txHash);
  assert.deepEqual(response.selectedDetail.tokenMovements[0], {
    tokenSymbol: "AERO",
    tokenAddress: "0x940181a94a35a4569e4529a3cdfb74e38fd98631",
    amount: "1250",
    amountUsd: "1250.00",
    direction: "in",
  });
  assert.equal(response.selectedDetail.valueEffect.valueUsd, "1250.00");
  assert.equal((response.selectedDetail.epochContext as { epochId: string }).epochId, "170");
  assert.equal((response.selectedDetail.poolContext as { poolId: string }).poolId, "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee");
  assert.ok(response.selectedDetail.classificationEvidence.basis.includes("rewardEventIdentity"));
  assert.ok(response.selectedDetail.linkedContexts.some((link) => link.kind === "activity" && link.route.includes("governanceEventId=11111111-1111-4111-8111-111111111111")));
  assert.equal(response.selectedDetail.sourceEvidenceRefs.length, 2);
});

test("buildReadyGovernanceResponse keeps partial and unsupported governance events inspectable", () => {
  const unsupported = event({
    eventType: "unsupported_governance",
    protocolSurface: "unknown",
    coverageState: "unsupported",
    confidence: "low",
    reasonCodes: ["unsupportedGovernanceSurface"],
    metadata: {
      governanceClassification: {
        evidenceBasis: ["governanceKeyword"],
        reasonCodes: ["unsupportedGovernanceSurface"],
      },
      sourceEvidenceRefs: [{ provider: "basescan", kind: "tx" }],
    },
  });
  const response = buildReadyGovernanceResponse({
    request: request({ selectedKind: "event", selectedGovernanceId: unsupported.governanceEventId }),
    analysis: readyAnalysis,
    repository: repository({
      allRewardRows: [],
      rewardRows: [],
      totalRewardRows: 0,
      events: [unsupported],
      selectedDetailTarget: { kind: "event", event: unsupported },
    }),
  });

  assert.equal(response.selectedDetail.selectionKind, "event");
  assert.equal(response.selectedDetail.coverageNotes.coverageState, "unsupported");
  assert.equal(response.selectedDetail.coverageNotes.affectsTotals, false);
  assert.deepEqual(response.selectedDetail.classificationEvidence.missingEvidenceReasonCodes, ["unsupportedGovernanceSurface"]);
  assert.ok(response.selectedDetail.linkedContexts.some((link) => link.kind === "activity"));
  assert.ok(response.selectedDetail.sourceEvidenceRefs.some((source) => source.provider === "basescan" && source.kind === "tx"));
});

test("buildReadyGovernanceResponse can select compact epoch details separately from lock and event details", () => {
  const response = buildReadyGovernanceResponse({
    request: request({ selectedKind: "epoch", selectedGovernanceId: "170" }),
    analysis: readyAnalysis,
    repository: repository({
      selectedDetailTarget: { kind: "epoch", epoch: epoch170 },
    }),
  });

  assert.equal(response.selectedDetail.selectionKind, "epoch");
  assert.equal(response.selectedDetail.protocolSurface, "voter");
  assert.equal(response.selectedDetail.valueEffect.valueUsd, "1500.00");
  assert.equal((response.selectedDetail.epochContext as { rewardState: string }).rewardState, "claimed");
  assert.ok(response.selectedDetail.linkedContexts.some((link) => link.kind === "pool" && link.entityId === "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee"));
});

test("buildReadyGovernanceResponse can select lock details without fabricating current balances", () => {
  const partialLock: GovernanceLockPanel = {
    ...lockPanel,
    lockExposureId: "8453:0xebf418fe2512e7e6bd9b87a8f0f294acdc67e6b4:110971",
    lockId: "110971",
    lockedAeroAmount: null,
    lockedAeroValueUsd: null,
    veAeroExposure: null,
    reasonCodes: ["missingGovernanceCurrentState"],
  };
  const response = buildReadyGovernanceResponse({
    request: request({ selectedKind: "lock", selectedGovernanceId: partialLock.lockExposureId }),
    analysis: readyAnalysis,
    repository: repository({
      lockPanels: [partialLock],
      primaryLockId: partialLock.lockExposureId,
      selectedDetailTarget: { kind: "lock", lock: partialLock },
    }),
  });

  assert.equal(response.selectedDetail.selectionKind, "lock");
  assert.equal(response.selectedDetail.selectionId, partialLock.lockExposureId);
  assert.equal(response.selectedDetail.valueEffect.valueUsd, null);
  assert.ok(response.selectedDetail.coverageNotes.reasonCodes.includes("missingGovernanceCurrentState"));
  assert.equal((response.selectedDetail.epochContext as { lockId: string }).lockId, "110971");
});

test("buildReadyGovernanceResponse preserves explicit selected detail when filters hide table rows", () => {
  const selected = reward({ governanceRewardId: "ffffffff-ffff-4fff-8fff-ffffffffffff", rewardType: "fee" });
  const response = buildReadyGovernanceResponse({
    request: request({ rewardType: "bribe", selectedKind: "reward", selectedGovernanceId: selected.governanceRewardId, page: 2, pageSize: 10 }),
    analysis: readyAnalysis,
    repository: repository({
      allRewardRows: [selected],
      rewardRows: [],
      totalRewardRows: 0,
      selectedDetailTarget: { kind: "reward", reward: selected },
    }),
  });

  assert.equal(response.screenKind, "ready");
  assert.equal(response.rewards.pagination.totalRows, 0);
  assert.equal(response.rewards.pagination.page, 2);
  assert.equal(response.selectedDetail.selectionId, selected.governanceRewardId);
  assert.ok(response.filters.activeChips.some((chip) => chip.id === "selectedGovernanceId"));
});

test("buildReadyGovernanceResponse falls back to empty selected detail when filters produce no visible target", () => {
  const response = buildReadyGovernanceResponse({
    request: request({ search: "no-match" }),
    analysis: readyAnalysis,
    repository: repository({
      rewardRows: [],
      totalRewardRows: 0,
      events: [],
      selectedDetailTarget: null,
    }),
  });

  assert.equal(response.selectedDetail.selectionKind, "empty");
  assert.equal(response.rewards.pagination.totalRows, 0);
  assert.ok(response.filters.activeChips.some((chip) => chip.id === "search"));
});

test("a lock that only the live read knows can be selected", () => {
  const liveLock: GovernanceLockPanel = { ...lockPanel, lockId: "999", lockExposureId: "8453:0xlive:999" };
  const response = buildReadyGovernanceResponse({
    request: request({ selectedKind: "lock", selectedGovernanceId: liveLock.lockExposureId }),
    analysis: readyAnalysis,
    repository: repository({
      lockPanels: [lockPanel],
      primaryLockId: lockPanel.lockExposureId,
      selectedDetailTarget: { kind: "lock", lock: lockPanel },
    }),
  });
  const overlaid = { ...response, locks: { ...response.locks, rows: [...response.locks.rows, liveLock] } };

  for (const selectedKind of ["lock", null] as const) {
    const selected = withLiveLockDetail(overlaid, request({ selectedKind, selectedGovernanceId: liveLock.lockExposureId }));
    assert.equal(selected.selectedDetail.selectionId, liveLock.lockExposureId);
  }
});

test("a lock read live is not reported as missing from the stored data", () => {
  const panel = { lockExposureId: "lock:1", lockId: "1", lockedAeroAmount: "5", lockedAeroValueUsd: "2", veAeroExposure: null, coverageState: "partial", confidence: "high", reasonCodes: ["live_current_value"], lifecycle: [] };
  const response = { locks: { rows: [panel] }, selectedDetail: { selectionKind: "lock", selectionId: "lock:1" } } as never;

  const out = withLiveLockDetail(response, { selectedKind: "lock", selectedGovernanceId: "lock:1" });

  assert.deepEqual(out.selectedDetail.coverageNotes.reasonCodes, ["live_current_value"]);
});

test("selecting a lock keeps only the rewards evidenced for it", () => {
  const key = "8453:0xescrow:7";
  const rows = [reward({ governanceRewardId: "a", lockExposureId: key }), reward({ governanceRewardId: "b", lockExposureId: "8453:0xescrow:8" }), reward({ governanceRewardId: "c", lockExposureId: null })];

  assert.deepEqual(filterGovernanceRewards(rows, request({ lock: key })).map((row) => row.governanceRewardId), ["a"]);
  assert.equal(filterGovernanceRewards(rows, request({ lock: null })).length, 3);
});

test("the lock register reports last activity and claimed rewards from the evidence of each lock", () => {
  const key = "8453:0xescrow:7";
  const panel: GovernanceLockPanel = {
    ...lockPanel,
    lockExposureId: key,
    lifecycle: [
      { eventId: "a", eventType: "lock_created", occurredAt: "2026-01-01T00:00:00.000Z", amountDelta: null, durationDeltaDays: null, coverageState: "full", confidence: "high" },
      { eventId: "b", eventType: "vote_cast", occurredAt: "2026-03-01T00:00:00.000Z", amountDelta: null, durationDeltaDays: null, coverageState: "full", confidence: "high" },
    ],
  };
  const rewards = [
    reward({ governanceRewardId: "a", lockExposureId: key, valueUsdAtClaim: "0.1", claimedAt: "2026-04-01T00:00:00.000Z" }),
    reward({ governanceRewardId: "b", lockExposureId: key, valueUsdAtClaim: "0.2" , claimedAt: "2026-02-01T00:00:00.000Z" }),
    reward({ governanceRewardId: "c", lockExposureId: null, valueUsdAtClaim: "9" }),
  ];

  const response = buildReadyGovernanceResponse({
    request: request(),
    repository: repository({ lockPanels: [panel, { ...lockPanel, lockExposureId: "8453:0xescrow:8", lifecycle: [] }], allRewardRows: rewards }),
    analysis: { status: "ready", runId: null, completedAt: null, isStale: false },
  });

  assert.deepEqual(
    response.locks.rows.map((row) => [row.lastActivityAt, row.rewardsClaimedCount, row.rewardsClaimedUsd]),
    [["2026-04-01T00:00:00.000Z", 2, "0.3"], [null, 0, null]],
  );
});

test("a claim without a value leaves the lock total unavailable instead of partial", () => {
  const key = "8453:0xescrow:7";
  const response = buildReadyGovernanceResponse({
    request: request(),
    repository: repository({
      lockPanels: [{ ...lockPanel, lockExposureId: key }],
      allRewardRows: [reward({ lockExposureId: key }), reward({ governanceRewardId: "b", lockExposureId: key, valueUsdAtClaim: null })],
    }),
    analysis: { status: "ready", runId: null, completedAt: null, isStale: false },
  });

  assert.equal(response.locks.rows[0]?.rewardsClaimedCount, 2);
  assert.equal(response.locks.rows[0]?.rewardsClaimedUsd, null);
});

test("selecting a lock shows its own epochs", () => {
  const key = "8453:0xescrow:7";
  const slice = { votedPools: [], voteMode: "manual" as const, resetState: "not_reset" as const, rewardState: "none" as const, feesUsd: null, bribesUsd: null, rebasesUsd: null, coverageState: "full" as const, confidence: "high" as const };
  const epochs: GovernanceEpochSummary[] = [
    { ...epoch170, epochId: "1", byLock: { [key]: slice } },
    { ...epoch170, epochId: "2", byLock: { "8453:0xescrow:8": slice } },
  ];

  assert.deepEqual(scopeEpochsToLock(epochs, key).epochs.map((epoch) => [epoch.epochId, epoch.voteMode, "byLock" in epoch]), [["1", "manual", false]]);
  assert.deepEqual(scopeEpochsToLock(epochs, null).epochs.map((epoch) => epoch.epochId), ["1", "2"]);
  assert.equal(scopeEpochsToLock([epoch170], key).scopedToLock, false);
});

test("lock rows replaced by the live read keep their register facts", () => {
  const key = "8453:0xescrow:7";
  const live = { ...lockPanel, lockExposureId: key, lifecycle: [] };
  const response = withLockRegister(
    { locks: { rows: [live], primaryLockId: key, primaryLock: live } } as unknown as GovernanceResponse,
    [reward({ lockExposureId: key, valueUsdAtClaim: "2", claimedAt: "2026-04-01T00:00:00.000Z" })],
  );

  assert.deepEqual([response.locks.rows[0]?.rewardsClaimedUsd, response.locks.primaryLock?.lastActivityAt], ["2", "2026-04-01T00:00:00.000Z"]);
});

test("the reward breakdown follows the selected lock", () => {
  const key = "8453:0xescrow:7";
  const rewards = [reward({ governanceRewardId: "a", lockExposureId: key, valueUsdAtClaim: "2" }), reward({ governanceRewardId: "b", lockExposureId: "other", valueUsdAtClaim: "9" })];
  const response = buildReadyGovernanceResponse({
    request: request({ lock: key }),
    repository: repository({ allRewardRows: rewards }),
    analysis: { status: "ready", runId: null, completedAt: null, isStale: false },
  });

  assert.equal(Number(response.rewardBreakdown.totalValueUsd), 2);
  assert.equal(Number(response.summary.governanceRewardsClaimedUsd.valueUsd), 11);
});

test("stored figures add every active lock and count the register", () => {
  const panel = (id: string, status: GovernanceLockPanel["status"], amount: string | null) => ({ ...lockPanel, lockExposureId: id, lockId: id, status, lockedAeroAmount: amount, veAeroExposure: amount, lockedAeroValueUsd: amount, managedTokenId: null, lockKind: "direct" as const });
  const summaryOf = (panels: GovernanceLockPanel[]) => buildReadyGovernanceResponse({
    request: request(),
    repository: repository({ lockPanels: panels, primaryLockId: "a" }),
    analysis: { status: "ready", runId: null, completedAt: null, isStale: false },
  }).summary;

  const summary = summaryOf([panel("a", "active", "0.1"), panel("b", "active", "0.2"), panel("c", "withdrawn", "5")]);
  assert.deepEqual([summary.lockedAero.value, summary.veAeroExposure.value, summary.locks], ["0.3", "0.3", { active: 2, managed: 0, past: 1 }]);
  assert.equal(summaryOf([panel("a", "active", "1"), panel("b", "active", null)]).lockedAero.value, null);
});

test("a held lock without its own history leaves the governance return without a basis", () => {
  const escrow = "0xebf418fe2512e7e6bd9b87a8f0f294acdc67e6b4";
  const lock = (tokenId: string, lifecycle: GovernanceLockPanel["lifecycle"]) =>
    ({ ...lockPanel, lockExposureId: `8453:${escrow}:${tokenId}`, lockId: tokenId, lockedAeroAmount: "5", lifecycle });
  const created = { eventId: "e1", eventType: "lock_created" as const, occurredAt: "2026-01-01T00:00:00.000Z", amountDelta: "5", durationDeltaDays: null, coverageState: "full" as const, confidence: "high" as const };

  assert.deepEqual(heldLockAmounts([lock("1", [created]), lock("2", [])], 8453).map((row) => row.amount), [5, null]);
});

test("the detail of an epoch describes the same lock as its card", () => {
  const slice = { ...epoch170, votedPools: [], feesUsd: "1.00", bribesUsd: "2.00", rebasesUsd: null };
  const wallet = { ...epoch170, byLock: { a: slice } };
  const response = buildReadyGovernanceResponse({
    request: request({ lock: "a" }),
    repository: repository({ epochs: [wallet], selectedDetailTarget: { kind: "epoch", epoch: wallet } }),
    analysis: readyAnalysis,
  });
  const whole = buildReadyGovernanceResponse({
    request: request(),
    repository: repository({ epochs: [wallet], selectedDetailTarget: { kind: "epoch", epoch: wallet } }),
    analysis: readyAnalysis,
  });

  assert.notDeepEqual(response.selectedDetail, whole.selectedDetail);
  assert.equal(JSON.stringify(response.selectedDetail).includes("USDC / cbBTC"), false);
});

test("a live lock balance its history does not explain gives the return no basis", () => {
  const escrow = "0xebf418fe2512e7e6bd9b87a8f0f294acdc67e6b4";
  const created = { eventId: "e1", eventType: "lock_created" as const, occurredAt: "2026-01-01T00:00:00.000Z", amountDelta: "5", durationDeltaDays: null, coverageState: "full" as const, confidence: "high" as const };
  const lock = { ...lockPanel, lockExposureId: `8453:${escrow}:1`, lockId: "1", lockedAeroAmount: "8", lifecycle: [created] };

  assert.deepEqual(heldLockAmounts([lock], 8453).map((row) => row.amount), [null]);
});

test("an accounted open lock the live read no longer holds leaves the return without a basis", () => {
  const escrow = "0xebf418fe2512e7e6bd9b87a8f0f294acdc67e6b4";
  const created = { eventId: "gone", eventType: "lock_created" as const, occurredAt: "2026-01-01T00:00:00.000Z", amountDelta: "5", durationDeltaDays: null, coverageState: "full" as const, confidence: "high" as const };
  const gone = { ...lockPanel, lockExposureId: `8453:${escrow}:2`, lockId: "2", status: "active" as const, lifecycle: [created] };
  const absorbing = { ...gone, lockExposureId: `8453:${escrow}:9`, lockId: "9", lockedAeroAmount: "5" };

  assert.deepEqual(heldLockAmounts([], 8453, [gone]).map((row) => row.amount), [null]);
  assert.deepEqual(heldLockAmounts([], 8453, [{ ...gone, status: "withdrawn" }]), []);
  assert.deepEqual(heldLockAmounts([absorbing], 8453, [gone]).map((row) => row.amount), [5]);
});

test("a selected epoch shows the card the live ballot left, and says its votes were read live", () => {
  const card = {
    epochId: "observed:2026-12-10", epochLabel: "Observed week 2026-12-10", epochStartAt: "2026-12-10T00:00:00.000Z", epochEndAt: null,
    votedPools: [{ poolId: "8453:0xpool", label: "Pool", weightPercent: "100" }], voteMode: "relay", resetState: "unknown", rewardState: "unknown",
    feesUsd: null, bribesUsd: null, rebasesUsd: null, coverageState: "partial", confidence: "high",
    liveBallot: { asOf: "2026-12-10T15:00:00.000Z", storedCard: false },
  };
  // Resolved before the overlay, the new card was not there and another detail stood in.
  const response = { chainId: 8453, epochTimeline: { epochs: [card] }, selectedDetail: { selectionKind: "lock", selectionId: "lock:1" } } as never;

  const out = withLiveEpochDetail(response, { selectedKind: "epoch", selectedGovernanceId: "observed:2026-12-10" });

  assert.equal(out.selectedDetail.selectionId, "observed:2026-12-10");
  assert.deepEqual(out.selectedDetail.epochContext?.votedPools, card.votedPools);
  assert.deepEqual(out.selectedDetail.classificationEvidence.basis, ["liveLockBallot"]);
  assert.equal(withLiveEpochDetail(response, { selectedKind: "lock", selectedGovernanceId: "lock:1" }), response);
});
