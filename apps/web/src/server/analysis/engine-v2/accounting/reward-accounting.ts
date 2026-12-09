import { listProtocolContracts } from "@/server/protocols/registry";
import type { EngineV2DomainEventLike, EngineV2EntityLinkLike } from "./chronological-accounting";
import type { EngineV2DepositProjection } from "./deposit-accounting";
import type { EngineV2StrategyProjection } from "./strategy-accounting";
import {
  AMBIGUOUS_TOKEN_ID_REASON,
  UNKNOWN_DEPOSIT_FOR_MANAGER_REASON,
  eventPositionManager,
  isAeroEvent,
  knownPositionManager,
  parseNftDepositId,
} from "./deposit-identity";
import { ownLinks } from "./migration-links";

export type EngineV2RewardProjection = {
  rewardId: string;
  sourceDomainEventId?: string | null;
  itemIndex?: number | null;
  rewardType: string;
  tokenAddress: string | null;
  amountRaw: string | null;
  amountUsd: string | null;
  lockTokenId?: string | null;
  sourceContract?: string | null;
  ownerStatus: "manual_deposit" | "strategy" | "governance" | "unresolved" | "excluded";
  linkedEntityId: string | null;
  poolId: string | null;
  affectsTotals: boolean;
  poolContribution: "contributes" | "none" | "unresolved" | "excluded";
  coverageStatus: string;
  confidence: string;
  reasonCodes: string[];
  txHash: string;
  occurredAt: Date;
  /** A listed reward item without a historical price: its USD value is unknown, not zero. */
  priceUnavailable?: true;
};

export const MISSING_PRICE_REASON = "missing_historical_price";
export const BASIC_DEPOSIT_NOT_OPEN_REASON = "basic_deposit_not_open";

/** The deposit that holds a reward today: evidenced migrations carry rewards forward. */
export function owningDeposit(
  depositsById: Map<string, EngineV2DepositProjection>,
  depositId: string,
) {
  let deposit = depositsById.get(depositId) ?? null;
  const seen = new Set<string>();
  while (deposit?.migratedToDepositId && !seen.has(deposit.depositId)) {
    seen.add(deposit.depositId);
    deposit = depositsById.get(deposit.migratedToDepositId) ?? deposit;
  }
  return deposit;
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function asString(value: unknown) {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function asBoolean(value: unknown) {
  return typeof value === "boolean" ? value : null;
}

function asInteger(value: unknown) {
  if (typeof value === "number" && Number.isInteger(value)) return value;
  if (typeof value !== "string" || value.length === 0) return null;
  const parsed = Number.parseInt(value, 10);
  return Number.isInteger(parsed) ? parsed : null;
}

function movementRecords(value: unknown) {
  return Array.isArray(value)
    ? value.filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === "object" && !Array.isArray(item))
    : [];
}

function linksForEvent(links: EngineV2EntityLinkLike[], event: EngineV2DomainEventLike) {
  if (!event.id) return [];
  return links.filter((link) => link.domainEventId === event.id);
}

function isRewardEvent(event: EngineV2DomainEventLike) {
  const source = `${event.eventType} ${event.eventFamily}`.toLowerCase();
  return source.includes("reward") || source.includes("claim") || source.includes("rebase") || source.includes("fee") || source.includes("bribe");
}

function normalizeRewardType(input: {
  value: string | null;
  ownerStatus: EngineV2RewardProjection["ownerStatus"];
  eventFamily: string;
}) {
  const { value, ownerStatus, eventFamily } = input;
  if (!value) return null;
  if (value === "unknown") return null;
  if ((value === "manual_reward" || value === "manual_reward_claim") && ownerStatus === "manual_deposit") {
    return "reward_claim";
  }
  if (value === "governance_fee" && eventFamily !== "governance" && ownerStatus !== "governance") {
    return "fee_claim";
  }
  return value;
}

function activeDepositAtEventTime(deposit: EngineV2DepositProjection, occurredAt: Date) {
  const openedAt = deposit.openedAt?.getTime() ?? Number.NEGATIVE_INFINITY;
  const closedAt = deposit.closedAt?.getTime() ?? Number.POSITIVE_INFINITY;
  const eventTime = occurredAt.getTime();
  return openedAt <= eventTime && eventTime <= closedAt;
}

function resolveBasicDepositAtEventTime(input: {
  depositsByPoolId: Map<string, EngineV2DepositProjection[]>;
  poolId: string | null;
  occurredAt: Date;
}) {
  if (!input.poolId) {
    return {
      depositId: null,
      deposit: null,
      ambiguityReasonCode: null,
      activeMatchCount: 0,
    };
  }

  const poolDeposits = input.depositsByPoolId.get(input.poolId) ?? [];
  const activeDeposits = poolDeposits.filter((deposit) => activeDepositAtEventTime(deposit, input.occurredAt));
  if (activeDeposits.length === 1) {
    return {
      depositId: activeDeposits[0]?.depositId ?? null,
      deposit: activeDeposits[0] ?? null,
      ambiguityReasonCode: null,
      activeMatchCount: activeDeposits.length,
    };
  }
  if (activeDeposits.length > 1) {
    return {
      depositId: null,
      deposit: null,
      ambiguityReasonCode: "ambiguous_active_basic_deposit",
      activeMatchCount: activeDeposits.length,
    };
  }

  const eventTime = input.occurredAt.getTime();
  const closedCandidates = poolDeposits.filter((deposit) => {
    const closedAt = deposit.closedAt?.getTime();
    return typeof closedAt === "number" && Number.isFinite(closedAt) && closedAt < eventTime;
  });
  if (closedCandidates.length === 0) {
    return {
      depositId: null,
      deposit: null,
      ambiguityReasonCode: null,
      activeMatchCount: 0,
    };
  }

  const latestClosedAt = Math.max(...closedCandidates.map((deposit) => deposit.closedAt?.getTime() ?? Number.NEGATIVE_INFINITY));
  const latestClosedCandidates = closedCandidates.filter((deposit) => (deposit.closedAt?.getTime() ?? Number.NEGATIVE_INFINITY) === latestClosedAt);
  if (latestClosedCandidates.length !== 1) {
    return {
      depositId: null,
      deposit: null,
      ambiguityReasonCode: "ambiguous_closed_basic_deposit",
      activeMatchCount: 0,
    };
  }

  const candidate = latestClosedCandidates[0] ?? null;
  const reopenedBeforeClaim = poolDeposits.some((deposit) => {
    if (!candidate || deposit.depositId === candidate.depositId) return false;
    const openedAt = deposit.openedAt?.getTime();
    return typeof openedAt === "number"
      && Number.isFinite(openedAt)
      && openedAt > latestClosedAt
      && openedAt < eventTime;
  });
  if (reopenedBeforeClaim) {
    return {
      depositId: null,
      deposit: null,
      ambiguityReasonCode: "reopened_basic_deposit_before_claim",
      activeMatchCount: 0,
    };
  }

  return {
    depositId: candidate?.depositId ?? null,
    deposit: candidate,
    ambiguityReasonCode: null,
    activeMatchCount: 0,
  };
}

function readRewardItems(input: {
  event: EngineV2DomainEventLike;
  metadata: Record<string, unknown>;
  evidence: Record<string, unknown>;
  baseRewardId: string;
}) {
  // An event that lists its own reward items (one per token) is split by them.
  const listed = movementRecords(input.metadata.rewardItems);
  if (listed.length > 0) {
    return listed.map((item, index) => ({
      rewardId: listed.length === 1 ? input.baseRewardId : `${input.baseRewardId}:${index}`,
      itemIndex: index,
      tokenAddress: asString(item.tokenAddress),
      amountRaw: asString(item.amountRaw),
      amountUsd: asString(item.amountUsd) ?? asString(item.valueUsdAtEvent),
      priceUnavailable: !(asString(item.amountUsd) ?? asString(item.valueUsdAtEvent)),
    }));
  }

  if (input.event.eventType !== "manual_pool_fee_claim") {
    return [{
      rewardId: input.baseRewardId,
      itemIndex: asInteger(input.metadata.itemIndex),
      tokenAddress: asString(input.metadata.tokenAddress),
      amountRaw: asString(input.metadata.amountRaw),
      amountUsd: asString(input.metadata.amountUsd) ?? asString(input.metadata.valueUsd) ?? asString(input.metadata.valueUsdAtEvent),
    }];
  }

  const inboundErc20Movements = movementRecords(input.evidence.movements).filter((movement) => (
    asString(movement.assetType) === "erc20"
    && asString(movement.direction) === "in"
    && Boolean(asString(movement.tokenAddress))
    && Boolean(asString(movement.amountRaw))
  ));
  if (inboundErc20Movements.length === 0) {
    return [{
      rewardId: input.baseRewardId,
      itemIndex: asInteger(input.metadata.itemIndex),
      tokenAddress: asString(input.metadata.tokenAddress),
      amountRaw: asString(input.metadata.amountRaw),
      amountUsd: asString(input.metadata.amountUsd) ?? asString(input.metadata.valueUsd) ?? asString(input.metadata.valueUsdAtEvent),
    }];
  }

  return inboundErc20Movements.map((movement, index) => ({
    rewardId: inboundErc20Movements.length === 1 ? input.baseRewardId : `${input.baseRewardId}:${index}`,
    itemIndex: inboundErc20Movements.length === 1 ? asInteger(input.metadata.itemIndex) : index,
    tokenAddress: asString(movement.tokenAddress) ?? asString(input.metadata.tokenAddress),
    amountRaw: asString(movement.amountRaw) ?? asString(input.metadata.amountRaw),
    amountUsd: asString(movement.valueUsdAtEvent)
      ?? (inboundErc20Movements.length === 1
        ? asString(input.metadata.amountUsd) ?? asString(input.metadata.valueUsd) ?? asString(input.metadata.valueUsdAtEvent)
        : null),
  }));
}

/**
 * Totals count a reward without a historical price as zero, so its coverage must
 * say so. Listed items are always flagged; the other shapes only on Aero events,
 * so that Aerodrome history is computed as before.
 */
function rewardItemsForEvent(input: Parameters<typeof readRewardItems>[0]) {
  const items = readRewardItems(input);
  if (!isAeroEvent(input.metadata)) return items;
  return items.map((item) => (
    item.tokenAddress && item.amountRaw && !item.amountUsd ? { ...item, priceUnavailable: true } : item
  ));
}

function resolveDepositByTokenId(input: {
  deposits: EngineV2DepositProjection[];
  event: EngineV2DomainEventLike;
  links: EngineV2EntityLinkLike[];
  tokenId: string;
}) {
  const { chainId } = input.event;
  const matches = input.deposits.filter((deposit) => (
    deposit.tokenId === input.tokenId
    && (parseNftDepositId(deposit.depositId)?.chainId ?? chainId) === chainId
  ));
  if (matches.length === 0) return { depositId: null, reasonCode: null };

  const positionManager = eventPositionManager({ event: input.event, links: input.links, tokenId: input.tokenId });
  if (!positionManager) {
    return matches.length === 1
      ? { depositId: matches[0]!.depositId, reasonCode: null }
      : { depositId: null, reasonCode: AMBIGUOUS_TOKEN_ID_REASON };
  }

  const managerOf = (deposit: EngineV2DepositProjection) => (
    knownPositionManager(chainId, parseNftDepositId(deposit.depositId)?.positionManagerAddress)
  );
  const owned = matches.find((deposit) => managerOf(deposit) === positionManager)
    ?? (matches.length === 1 && !managerOf(matches[0]!) ? matches[0] : undefined);
  return owned
    ? { depositId: owned.depositId, reasonCode: null }
    : { depositId: null, reasonCode: UNKNOWN_DEPOSIT_FOR_MANAGER_REASON };
}

/** Deposits the wallet staked, keyed by `chainId:gauge:tokenId`. */
function stakedDepositsByGaugeToken(events: EngineV2DomainEventLike[]) {
  const staked = new Map<string, Set<string>>();
  for (const event of events) {
    if (event.eventType !== "manual_gauge_stake") continue;
    const metadata = asRecord(event.metadataJson);
    const gauge = asString(metadata.gaugeAddress)?.toLowerCase();
    const tokenId = asString(metadata.tokenId);
    const depositId = asString(metadata.depositId);
    if (!gauge || !tokenId || !depositId) continue;
    const key = `${event.chainId}:${gauge}:${tokenId}`;
    staked.set(key, (staked.get(key) ?? new Set()).add(depositId));
  }
  return staked;
}

const AERO_TOKENS = new Set(listProtocolContracts({ chainId: 8453, role: "aero_token" }).map((entry) => entry.address.toLowerCase()));

/** Unstaking a position also pays its pending emissions: the AERO received in that transaction. */
function unstakeEmissions(event: EngineV2DomainEventLike, claimedTxHashes: Set<string>) {
  if (event.eventType !== "manual_gauge_unstake" || claimedTxHashes.has(event.txHash)) return [];
  return movementRecords(asRecord(event.evidenceJson).movements).filter((movement) => (
    movement.assetType === "erc20" && movement.direction === "in"
    && AERO_TOKENS.has(asString(movement.tokenAddress)?.toLowerCase() ?? "")
  ));
}

/**
 * Leaving a strategy also pays its pending emissions. A pool holds two tokens, so AERO
 * is certainly not principal only when two other tokens came back in the same exit.
 */
export function strategyExitEmissions(event: Pick<EngineV2DomainEventLike, "eventType" | "evidenceJson">) {
  if (event.eventType !== "strategy_withdraw") return [];
  const inbound = movementRecords(asRecord(event.evidenceJson).movements)
    .filter((movement) => movement.assetType === "erc20" && movement.direction === "in");
  const isAero = (movement: Record<string, unknown>) => AERO_TOKENS.has(asString(movement.tokenAddress)?.toLowerCase() ?? "");
  const otherTokens = new Set(inbound.filter((movement) => !isAero(movement)).map((movement) => asString(movement.tokenAddress)?.toLowerCase()));
  return otherTokens.size >= 2 ? inbound.filter(isAero) : [];
}

export function accountRewards(input: {
  events: EngineV2DomainEventLike[];
  links?: EngineV2EntityLinkLike[];
  deposits?: EngineV2DepositProjection[];
  strategies?: EngineV2StrategyProjection[];
  gaugePoolIdByGaugeAddress?: Map<string, string>;
}) {
  const links = ownLinks(input.links ?? []);
  const depositsById = new Map((input.deposits ?? []).map((deposit) => [deposit.depositId, deposit] as const));
  const depositsByPoolId = new Map<string, EngineV2DepositProjection[]>();
  for (const deposit of input.deposits ?? []) {
    if (!deposit.poolId) continue;
    const bucket = depositsByPoolId.get(deposit.poolId) ?? [];
    bucket.push(deposit);
    depositsByPoolId.set(deposit.poolId, bucket);
  }
  const poolIdByStrategyId = new Map((input.strategies ?? []).map((strategy) => [strategy.strategyExposureId, strategy.poolId] as const));
  const stakedDeposits = stakedDepositsByGaugeToken(input.events);
  // The episode that deposit accounting booked each event into.
  const depositIdByEventId = new Map((input.deposits ?? []).flatMap((deposit) => deposit.lifecycle
    .flatMap((entry) => (entry.eventId ? [[entry.eventId, deposit.depositId] as const] : []))));
  const seen = new Set<string>();
  const rewards: EngineV2RewardProjection[] = [];
  const claimedTxHashes = new Set(input.events.filter((event) => event.eventType === "manual_gauge_reward_claim").map((event) => event.txHash));

  const strategyClaimedTxHashes = new Set(input.events.filter((event) => event.eventType === "strategy_reward_claim").map((event) => event.txHash));

  for (const event of input.events) {
    const emissions = unstakeEmissions(event, claimedTxHashes);
    const exitEmissions = strategyClaimedTxHashes.has(event.txHash) ? [] : strategyExitEmissions(event);
    if (!isRewardEvent(event) && emissions.length === 0 && exitEmissions.length === 0) continue;
    // The identity of an unstake is the position it was booked into, not what it names.
    const unstakedDepositId = emissions.length > 0 && event.id ? depositIdByEventId.get(event.id) ?? null : null;
    const metadata = emissions.length > 0
      ? { rewardItems: emissions, toAddress: asRecord(event.metadataJson).toAddress, depositId: unstakedDepositId, poolId: depositsById.get(unstakedDepositId ?? "")?.poolId }
      : exitEmissions.length > 0
        ? { ...asRecord(event.metadataJson), rewardItems: exitEmissions, rewardType: "strategy_reward", sourceContract: asRecord(event.metadataJson).wrapperAddress }
        : asRecord(event.metadataJson);
    const evidence = asRecord(event.evidenceJson);
    const eventLinks = emissions.length > 0 ? [] : linksForEvent(links, event);
    const depositLink = eventLinks.find((link) => link.entityType === "deposit");
    const strategyLink = eventLinks.find((link) => link.entityType === "strategy" || link.entityType === "strategy_exposure");
    const governanceLink = eventLinks.find((link) => link.entityType === "governance_lock" || link.entityType === "governance_epoch");
    const poolLink = eventLinks.find((link) => link.entityType === "pool");
    const baseRewardId = asString(metadata.rewardId) ?? `${event.id ?? event.txHash}:${asString(metadata.itemIndex) ?? "0"}`;

    const isExcluded = event.coverageStatus === "excluded";
    const metadataStrategyExposureId = asString(metadata.strategyExposureId);
    const metadataDepositId = asString(metadata.depositId);
    const metadataTokenId = asString(metadata.tokenId) ?? asString(asRecord(event.evidenceJson).tokenId);
    const gaugeAddress = asString(metadata.claimContract)?.toLowerCase()
      ?? asString(metadata.sourceContract)?.toLowerCase()
      ?? asString(metadata.toAddress)?.toLowerCase()
      ?? null;
    const gaugePoolId = gaugeAddress ? input.gaugePoolIdByGaugeAddress?.get(gaugeAddress) ?? null : null;
    const poolContractPoolId = event.eventType === "manual_pool_fee_claim" && gaugeAddress
      ? `${event.chainId}:${gaugeAddress}`
      : null;
    const explicitPoolId = poolLink?.entityId ?? asString(metadata.poolId) ?? poolContractPoolId ?? gaugePoolId ?? null;
    // Aero claims are owned only by explicit identity.
    const aeroEvent = isAeroEvent(metadata);
    // A basic pool identity names every episode of that pool: the owner is the one open at the claim.
    const aeroBasic = aeroEvent && asString(metadata.depositKind) === "basic_amm" && !metadataTokenId;
    const basicEpisodeId = aeroBasic && event.id ? depositIdByEventId.get(event.id) ?? null : null;
    const explicitDepositId = aeroBasic ? basicEpisodeId : depositLink?.entityId ?? metadataDepositId;
    const tokenResolution = !explicitDepositId && metadataTokenId
      ? resolveDepositByTokenId({ deposits: input.deposits ?? [], event, links, tokenId: metadataTokenId })
      : { depositId: null, reasonCode: null };
    // For a CL claim: the position the wallet itself staked in the claimed gauge.
    const claimTokenIds = Array.isArray(metadata.claimTokenIds) ? metadata.claimTokenIds.map(String) : [];
    const stakedCandidates = aeroEvent && claimTokenIds.length === 1 && gaugeAddress
      ? [...stakedDeposits.get(`${event.chainId}:${gaugeAddress}:${claimTokenIds[0]}`) ?? []]
      : [];
    const stakedDepositId = stakedCandidates.length === 1 ? stakedCandidates[0]! : null;
    const missingStakeEvidence = aeroEvent && event.eventType === "manual_gauge_reward_claim"
      && !aeroBasic && !explicitDepositId && !tokenResolution.depositId && !stakedDepositId;
    // A tokenId that cannot be resolved must not be re-attributed by pool and time.
    const basicDepositResolution = !aeroEvent && !tokenResolution.reasonCode && (
      event.eventType === "manual_gauge_reward_claim" || event.eventType === "manual_pool_fee_claim"
    )
      ? resolveBasicDepositAtEventTime({
        depositsByPoolId,
        poolId: explicitPoolId,
        occurredAt: event.occurredAt,
      })
      : { depositId: null, deposit: null, ambiguityReasonCode: null, activeMatchCount: 0 };
    const resolvedDepositId = explicitDepositId
      ?? tokenResolution.depositId
      ?? stakedDepositId
      ?? basicDepositResolution.depositId;
    const resolvedDeposit = resolvedDepositId
      ? depositsById.get(resolvedDepositId) ?? basicDepositResolution.deposit ?? null
      : basicDepositResolution.deposit ?? null;
    // Pool totals follow the deposit that owns the reward, so after a migration it counts in the new pool.
    const owner = resolvedDepositId && !strategyLink && !metadataStrategyExposureId
      ? owningDeposit(depositsById, resolvedDepositId)
      : null;
    // A strategy claim names its strategy, not its pool.
    const strategyPoolId = poolIdByStrategyId.get(strategyLink?.entityId ?? metadataStrategyExposureId ?? "") ?? null;
    const resolvedPoolId = owner && owner.depositId !== resolvedDepositId
      ? owner.poolId
      : explicitPoolId ?? resolvedDeposit?.poolId ?? strategyPoolId;
    const ownerStatus = isExcluded ? "excluded" :
      strategyLink ? "strategy" :
      metadataStrategyExposureId ? "strategy" :
      resolvedDepositId ? "manual_deposit" :
      governanceLink || event.eventFamily === "governance" ? "governance" :
      "unresolved";
    const rewardType = normalizeRewardType({
      value: asString(metadata.rewardType),
      ownerStatus,
      eventFamily: event.eventFamily,
    }) ?? (
      event.eventType.includes("bribe") ? "governance_bribe" :
      event.eventType.includes("fee")
        ? (event.eventFamily === "governance" || ownerStatus === "governance" ? "governance_fee" : "fee_claim")
        :
      event.eventType.includes("rebase") ? "rebase" :
      event.eventFamily === "strategy" ? "strategy_reward" :
      ownerStatus === "manual_deposit" ? "reward_claim" :
      "unknown"
    );
    const affectsTotals = asBoolean(metadata.affectsTotals) ?? (!isExcluded && ownerStatus !== "unresolved");
    const poolContribution = isExcluded ? "excluded" :
      resolvedPoolId ? "contributes" :
      rewardType === "rebase" ? "none" :
      "unresolved";
    const reasonCodes = [...new Set([
      ...event.reasonCodes,
      ...(tokenResolution.reasonCode ? [tokenResolution.reasonCode] : []),
      ...(basicDepositResolution.ambiguityReasonCode ? [basicDepositResolution.ambiguityReasonCode] : []),
      ...(ownerStatus === "unresolved" ? ["missing_explicit_owner"] : []),
      ...(missingStakeEvidence ? ["missing_gauge_position_evidence"] : []),
      ...(aeroBasic && !basicEpisodeId && !strategyLink ? [BASIC_DEPOSIT_NOT_OPEN_REASON] : []),
      ...(poolContribution === "unresolved" && event.eventFamily === "governance" ? ["missing_distributor_pool_link"] : []),
    ])];

    for (const rewardItem of rewardItemsForEvent({
      event,
      metadata,
      evidence,
      baseRewardId,
    })) {
      if (seen.has(rewardItem.rewardId)) continue;
      seen.add(rewardItem.rewardId);

      rewards.push({
        rewardId: rewardItem.rewardId,
        sourceDomainEventId: event.id ?? null,
        itemIndex: rewardItem.itemIndex,
        rewardType,
        tokenAddress: rewardItem.tokenAddress,
        amountRaw: rewardItem.amountRaw,
        amountUsd: rewardItem.amountUsd,
        lockTokenId: asString(metadata.lockTokenId),
        sourceContract: asString(metadata.sourceContract) ?? asString(metadata.distributorAddress) ?? asString(metadata.claimContract),
        ownerStatus,
        linkedEntityId: strategyLink?.entityId ?? metadataStrategyExposureId ?? resolvedDepositId ?? governanceLink?.entityId ?? null,
        poolId: resolvedPoolId,
        affectsTotals,
        poolContribution,
        coverageStatus: isExcluded ? "excluded"
          : "priceUnavailable" in rewardItem && rewardItem.priceUnavailable && event.coverageStatus === "full" ? "partial"
          : event.coverageStatus,
        confidence: event.confidence,
        reasonCodes: "priceUnavailable" in rewardItem && rewardItem.priceUnavailable
          ? [...new Set([...reasonCodes, MISSING_PRICE_REASON])]
          : reasonCodes,
        ...("priceUnavailable" in rewardItem && rewardItem.priceUnavailable ? { priceUnavailable: true as const } : {}),
        txHash: event.txHash,
        occurredAt: event.occurredAt,
      });
    }
  }

  return rewards;
}
