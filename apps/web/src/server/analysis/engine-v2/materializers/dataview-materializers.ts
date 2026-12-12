import { addDecimal, sumDecimals } from "@/server/analysis/engine-v2/accounting/money";
import { getSupportedChain, NATIVE_TOKEN_ADDRESS } from "@/chains/chains";
import type { WalletBalanceReconciliation } from "@/server/analysis/engine-v2/accounting/wallet-balance-reconciliation";
import type { WalletBalanceComparison } from "@/server/analysis/engine-v2/accounting/wallet-balances";
import { poolProtocolFamily } from "@/server/protocols/aero/poolProtocol";
import { CURRENT_VALUE_UNKNOWN_REASON } from "../accounting/deposit-accounting";
import { formatUnits } from "viem";
import { eventEffect } from "@/server/analysis/engine-v2/accounting/event-effects";
import { depositDecomposition, exitPrices, hasWithdrawal, holdValueUsd, type DepositReturnLifecycle } from "@/server/deposits/depositReturn";
import type { EngineV2AccountingOutput } from "@/server/analysis/engine-v2/accounting";
import { poolShareTransfers, shareContentsKey } from "@/server/analysis/resolve-transferred-share-contents";
import { matchLockByEscrow, votingEscrowFromLockKey } from "@/server/analysis/engine-v2/accounting/governance-lock-identity";
import { deriveGovernanceLockKind, resolvePrimaryGovernanceLockPanel, selectPrimaryGovernanceLockId } from "@/server/governance/governance-locks";
import type { GovernanceLockPanel } from "@/server/governance/governance.types";
import { formatRawTokenAmount } from "@/server/tokens/token-amounts";
import { aeroTokenAddresses, aeroTokenVersions, BREAK_EVEN_REASONS, type AeroBreakEvenInputs } from "@/server/deposits/aeroBreakEven";
import { buildPositionBreakEvenInputs } from "@/server/deposits/positionBreakEven";
import { depositEarnedAeroFates, earnedAeroArrivals, EARNED_AERO_REASONS, type DepositEarnedAeroFate } from "@/server/analysis/engine-v2/accounting/earned-aero";
import { strategyBaskets, type StrategyImpermanentLossInputs, type StrategyWrapperWithdraw } from "@/server/strategies/strategyImpermanentLoss";

import { materializeActivityRows, type EngineV2ReadModelRowInput } from "./activity-materializer";
import type { EngineV2MaterializationContext, EngineV2MaterializationPoolState } from "./load-materialization-context";

function row(input: Omit<EngineV2ReadModelRowInput, "walletAddress" | "chainId"> & {
  chainId: number;
  walletAddress: string;
}): EngineV2ReadModelRowInput {
  return {
    ...input,
    walletAddress: input.walletAddress.toLowerCase(),
  };
}

/** Adds money without binary floating-point drift; the result is a number only once. */
function addUsd(...values: number[]) {
  return Number(sumDecimals(values));
}

function toNumber(value: string | null | undefined) {
  if (!value) return 0;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function toNullableNumber(value: string | null | undefined) {
  if (!value) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function toIso(value: Date | null | undefined) {
  return value ? value.toISOString() : null;
}

function coverageStatus(value: string) {
  return value === "full" || value === "share_level" || value === "partial" ? value : "unknown";
}

function confidence(value: string) {
  return value === "high" || value === "medium" || value === "low" ? value : "unknown";
}

function confidenceDots(value: string) {
  return value === "high" ? 5 : value === "medium" ? 3 : value === "low" ? 2 : 0;
}

function externalTxUrl(chainId: number, txHash: string | null) {
  const explorer = getSupportedChain(chainId)?.explorerBaseUrl;
  return txHash && explorer ? `${explorer}/tx/${txHash}` : null;
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function asString(value: unknown) {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

function asObjectArray(value: unknown) {
  return Array.isArray(value)
    ? value.filter((entry): entry is Record<string, unknown> => Boolean(entry) && typeof entry === "object" && !Array.isArray(entry))
    : [];
}

function asGovernanceLockPanel(value: unknown): GovernanceLockPanel | null {
  return value && typeof value === "object" && !Array.isArray(value) ? value as GovernanceLockPanel : null;
}

function asInteger(value: unknown) {
  if (typeof value === "number" && Number.isInteger(value)) return value;
  if (typeof value === "string" && value.trim().length > 0) {
    const parsed = Number(value);
    return Number.isInteger(parsed) ? parsed : null;
  }
  return null;
}

function asBoolean(value: unknown) {
  return typeof value === "boolean" ? value : null;
}

function asNullableFiniteNumber(value: unknown) {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim().length > 0) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function addIntegerStrings(left: string, right: string) {
  try {
    return (BigInt(left) + BigInt(right)).toString();
  } catch {
    const sum = Number(left) + Number(right);
    return Number.isFinite(sum) ? Math.trunc(sum).toString() : left;
  }
}

function addNullableDecimalStrings(left: string | null, right: string | null) {
  if (left === null) return right;
  if (right === null) return left;
  return addDecimal(left, right);
}

function movementRecords(value: unknown) {
  return Array.isArray(value)
    ? value.filter((entry): entry is Record<string, unknown> => Boolean(entry) && typeof entry === "object" && !Array.isArray(entry))
    : [];
}

function normalizeAddress(value: string | null | undefined) {
  return value ? value.toLowerCase() : null;
}

const UNRESOLVED_POOL_LABEL = "Unresolved pool";

function poolAddressFromPoolId(poolId: string | null | undefined) {
  if (!poolId) return null;
  const poolAddress = poolId.split(":").at(-1) ?? null;
  return normalizeAddress(poolAddress);
}

function defaultMaterializationContext(): EngineV2MaterializationContext {
  return {
    poolStateByPoolId: new Map(),
    tokenMetadataByAddress: new Map(),
    governanceLockByLockKey: new Map(),
    governanceLockByTokenId: new Map(),
    strategyStateByExposureId: new Map(),
    strategyStateByWrapperAddress: new Map(),
  };
}

function getPoolState(context: EngineV2MaterializationContext, poolId: string | null | undefined) {
  if (!poolId) return null;
  return context.poolStateByPoolId.get(poolId) ?? null;
}

function getTokenMetadata(
  context: EngineV2MaterializationContext,
  tokenAddress: string | null | undefined,
  chainId?: number,
) {
  const normalized = normalizeAddress(tokenAddress);
  if (normalized === NATIVE_TOKEN_ADDRESS) {
    const chain = chainId === undefined ? undefined : getSupportedChain(chainId);
    return { tokenAddress: normalized, symbol: chain?.nativeSymbol ?? null, decimals: 18 };
  }
  return normalized ? context.tokenMetadataByAddress.get(normalized) ?? null : null;
}

function getStrategyState(
  context: EngineV2MaterializationContext,
  strategy: EngineV2AccountingOutput["strategies"][number],
) {
  const normalizedWrapperAddress = normalizeAddress(strategy.wrapperAddress);
  return context.strategyStateByExposureId.get(strategy.strategyExposureId)
    ?? (normalizedWrapperAddress ? context.strategyStateByWrapperAddress.get(normalizedWrapperAddress) ?? null : null);
}

function poolKindFromState(input: {
  depositTokenId: string | null | undefined;
  poolState: EngineV2MaterializationPoolState | null;
}) {
  if (input.depositTokenId) return "cl";
  if (input.poolState?.tickSpacing !== null && input.poolState?.tickSpacing !== undefined) return "cl";
  if (input.poolState?.poolType === "stable") return "basic_stable";
  if (input.poolState?.poolType === "volatile") return "basic_volatile";
  return "unknown";
}

function poolLabelSuffix(poolState: EngineV2MaterializationPoolState | null) {
  const suffix = poolState?.feeTierBps ?? poolState?.tickSpacing;
  if (suffix !== null && suffix !== undefined) return String(suffix);
  if (poolState?.poolType === "stable") return "Stable";
  if (poolState?.poolType === "volatile") return "Volatile";
  return null;
}

function poolLabelFromState(input: {
  poolId: string | null | undefined;
  poolState: EngineV2MaterializationPoolState | null;
  context: EngineV2MaterializationContext;
}) {
  if (!input.poolId) return UNRESOLVED_POOL_LABEL;
  const token0Symbol = getTokenMetadata(input.context, input.poolState?.token0Address)?.symbol ?? null;
  const token1Symbol = getTokenMetadata(input.context, input.poolState?.token1Address)?.symbol ?? null;
  if (!token0Symbol || !token1Symbol) return UNRESOLVED_POOL_LABEL;
  const suffix = poolLabelSuffix(input.poolState);
  return suffix ? `${token0Symbol} / ${token1Symbol} ${suffix}` : `${token0Symbol} / ${token1Symbol}`;
}

function visiblePoolLabel(poolId: string | null | undefined, context: EngineV2MaterializationContext) {
  return poolLabelFromState({
    poolId,
    poolState: getPoolState(context, poolId),
    context,
  });
}

function positionLabelFromDeposit(input: {
  depositId: string;
  tokenId: string | null | undefined;
  poolLabel: string;
  poolKind: string;
}) {
  if (!input.tokenId) return input.poolLabel !== UNRESOLVED_POOL_LABEL ? input.poolLabel : input.depositId;
  const suffix = input.poolKind === "cl" ? " · CL" : "";
  return `${input.poolLabel}${suffix} #${input.tokenId}`;
}

function formatFeeTierLabel(tickSpacing: number | null | undefined) {
  return typeof tickSpacing === "number" && Number.isFinite(tickSpacing)
    ? String(tickSpacing)
    : null;
}

function normalizeDepositLifecycleEventType(value: string, migrationSide?: "source" | "destination") {
  if (value === "lp_migrated") return migrationSide === "source" ? "close" : "transfer_in";
  if (value.includes("transfer_in")) return "transfer_in";
  // A collect whose principal and fees could not be told apart.
  if (value === "manual_position_collect") return "collect_fees";
  if (value.includes("unstake")) return "unstake";
  if (value.includes("stake")) return "stake";
  if (value.includes("fee")) return "collect_fees";
  if (value.includes("reward") || value.includes("claim")) return "claim_reward";
  if (value.includes("decrease")) return "decrease_liquidity";
  if (value.includes("withdraw")) return "withdraw";
  if (value.includes("burn")) return "burn";
  if (value.includes("close")) return "close";
  if (value.includes("increase")) return "increase_liquidity";
  if (value.includes("mint") || value.includes("open") || value.includes("deposit") || value.includes("create")) return "mint_position";
  return "mint_position";
}

function normalizeStrategyLifecycleEventType(value: string) {
  if (value.includes("baseline_transfer_in") || value.includes("transfer_in")) return "strategy_baseline_transfer_in";
  if (value.includes("fee_dilution")) return "strategy_fee_dilution";
  if (value.includes("rebalance")) return "strategy_internal_rebalance";
  if (value.includes("share_redeem") || value.includes("redeem")) return "strategy_share_redeem";
  if (value.includes("withdraw")) return "strategy_withdraw";
  if (value.includes("unstake")) return "strategy_unstake";
  if (value.includes("reward") || value.includes("claim")) return "strategy_claim";
  if (value.includes("stake")) return "strategy_stake";
  if (value.includes("share_receive")) return "strategy_share_receive";
  if (value.includes("close")) return "strategy_close";
  if (value.includes("deposit")) return "strategy_deposit";
  return "strategy_internal_rebalance";
}

function formatTokenAmount(amountRaw: string | null, decimals: number | null, assetType?: string | null) {
  return formatRawTokenAmount({ amountRaw, tokenDecimals: decimals, assetType });
}

/**
 * Quantities a position already held when it reached the wallet's books (a
 * migration, shares received by transfer). They are not movements of the wallet.
 * Anything unreadable is left out, so the entry stays unknown.
 */
function heldTokenDeltas(quantities: unknown, context: EngineV2MaterializationContext) {
  const deltas = movementRecords(quantities).flatMap((quantity) => {
    const tokenAddress = normalizeAddress(asString(quantity.tokenAddress));
    const amountRaw = asString(quantity.amountRaw);
    if (!tokenAddress || !amountRaw) return [];
    const decimals = getTokenMetadata(context, tokenAddress)?.decimals ?? null;
    return [{ tokenAddress, amountFormatted: formatTokenAmount(amountRaw, decimals, "erc20") }];
  });
  return deltas.length > 0 ? { heldTokenDeltas: deltas } : {};
}

function buildDepositLifecycleTokenDeltas(input: {
  eventId: string | null;
  sourceEventsById: Map<string, EngineV2AccountingOutput["events"][number]>;
  context: EngineV2MaterializationContext;
}) {
  if (!input.eventId) return [];
  const sourceEvent = input.sourceEventsById.get(input.eventId);
  if (!sourceEvent) return [];
  return movementRecords(asRecord(sourceEvent.evidenceJson).movements)
    .filter((movement) => movement.assetType === "erc20")
    .flatMap((movement) => {
      const direction = asString(movement.direction);
      if (direction !== "in" && direction !== "out") return [];
      const tokenAddress = normalizeAddress(asString(movement.tokenAddress));
      const metadata = getTokenMetadata(input.context, tokenAddress);
      const amountRaw = asString(movement.amountRaw) ?? "0";
      const assetType = asString(movement.assetType) ?? "erc20";
      return [{
        tokenAddress,
        symbol: metadata?.symbol ?? null,
        direction,
        amountRaw,
        tokenDecimals: metadata?.decimals ?? null,
        assetType,
        amountFormatted: formatTokenAmount(amountRaw, metadata?.decimals ?? null, assetType),
        usdValue: toNullableNumber(asString(movement.valueUsdAtEvent)),
        priceSource: asString(movement.valueUsdAtEvent) ? "event" : null,
      }];
    });
}

function resolveDepositRangeMetadata(input: {
  deposit: EngineV2AccountingOutput["deposits"][number];
  sourceEventsById: Map<string, EngineV2AccountingOutput["events"][number]>;
  context: EngineV2MaterializationContext;
}) {
  const metadataCandidates = [...input.deposit.lifecycle]
    .map((item) => item.eventId)
    .filter((eventId): eventId is string => typeof eventId === "string" && eventId.length > 0)
    .map((eventId) => {
      const sourceEvent = input.sourceEventsById.get(eventId);
      return sourceEvent ? asRecord(sourceEvent.metadataJson) : null;
    })
    .filter((metadata): metadata is Record<string, unknown> => Boolean(metadata))
    .reverse();

  const tickLower = metadataCandidates
    .map((metadata) => asInteger(metadata.rangeLowerTick) ?? asInteger(metadata.tickLower))
    .find((value): value is number => value !== null) ?? null;
  const tickUpper = metadataCandidates
    .map((metadata) => asInteger(metadata.rangeUpperTick) ?? asInteger(metadata.tickUpper))
    .find((value): value is number => value !== null) ?? null;
  const rangeLowerPrice = metadataCandidates
    .map((metadata) => asNullableFiniteNumber(metadata.rangeLowerPrice))
    .find((value): value is number => value !== null) ?? null;
  const rangeUpperPrice = metadataCandidates
    .map((metadata) => asNullableFiniteNumber(metadata.rangeUpperPrice))
    .find((value): value is number => value !== null) ?? null;
  const isInRange = metadataCandidates
    .map((metadata) => asBoolean(metadata.isInRange))
    .find((value): value is boolean => value !== null) ?? null;
  const rangeQuoteTokenSymbol = metadataCandidates
    .map((metadata) => asString(metadata.rangeQuoteTokenSymbol))
    .find((value): value is string => Boolean(value))
    ?? getTokenMetadata(input.context, getPoolState(input.context, input.deposit.poolId)?.token1Address)?.symbol
    ?? null;
  const rangeDisplayFractionDigits = metadataCandidates
    .map((metadata) => asInteger(metadata.rangeDisplayFractionDigits))
    .find((value): value is number => value !== null) ?? null;

  return {
    tickLower,
    tickUpper,
    rangeLowerPrice,
    rangeUpperPrice,
    isInRange,
    rangeQuoteTokenSymbol,
    rangeDisplayFractionDigits,
  };
}

function buildStrategyLifecycleTokenDeltas(input: {
  eventId: string | null;
  sourceEventsById: Map<string, EngineV2AccountingOutput["events"][number]>;
  context: EngineV2MaterializationContext;
}) {
  if (!input.eventId) return [];
  const sourceEvent = input.sourceEventsById.get(input.eventId);
  if (!sourceEvent) return [];
  return movementRecords(asRecord(sourceEvent.evidenceJson).movements)
    .filter((movement) => movement.assetType === "erc20")
    .flatMap((movement) => {
      const direction = asString(movement.direction);
      if (direction !== "in" && direction !== "out") return [];
      const tokenAddress = normalizeAddress(asString(movement.tokenAddress));
      const metadata = getTokenMetadata(input.context, tokenAddress);
      const amountRaw = asString(movement.amountRaw) ?? "0";
      const assetType = asString(movement.assetType) ?? "erc20";
      return [{
        tokenAddress,
        symbol: metadata?.symbol ?? null,
        direction,
        amountRaw,
        tokenDecimals: metadata?.decimals ?? null,
        assetType,
        amountFormatted: formatTokenAmount(amountRaw, metadata?.decimals ?? null, assetType),
        usdValue: toNullableNumber(asString(movement.valueUsdAtEvent)),
        priceSource: asString(movement.valueUsdAtEvent) ? "alchemyHistorical" : null,
      }];
    });
}

function buildStrategyHistory(input: {
  lifecycle: Array<{ eventType: string; occurredAt: Date; valueUsd: string | null }>;
  rewards: Array<{ occurredAt: Date; amountUsd: string | null }>;
  fallbackEstimatedValueUsd: number | null;
}) {
  const ordered = [...input.lifecycle].sort((left, right) => left.occurredAt.getTime() - right.occurredAt.getTime());
  const history = new Map<string, { dayUtc: string; estimatedValueUsd: number | null; cumulativeRewardsUsd: number }>();
  let cumulativeRewardsUsd = 0;
  const rewardsByDay = input.rewards.reduce<Map<string, number>>((acc, reward) => {
    const dayUtc = reward.occurredAt.toISOString().slice(0, 10);
    acc.set(dayUtc, Number(sumDecimals([acc.get(dayUtc), reward.amountUsd])));
    return acc;
  }, new Map());

  for (const event of ordered) {
    const dayUtc = event.occurredAt.toISOString().slice(0, 10);
    const entry = history.get(dayUtc) ?? {
      dayUtc,
      estimatedValueUsd: null,
      cumulativeRewardsUsd,
    };
    if (!(event.eventType.includes("reward") || event.eventType.includes("claim")) && event.valueUsd) {
      entry.estimatedValueUsd = toNullableNumber(event.valueUsd);
    }
    if (rewardsByDay.has(dayUtc)) {
      cumulativeRewardsUsd = addUsd(cumulativeRewardsUsd, rewardsByDay.get(dayUtc) ?? 0);
      rewardsByDay.delete(dayUtc);
    }
    entry.cumulativeRewardsUsd = cumulativeRewardsUsd;
    history.set(dayUtc, entry);
  }

  for (const [dayUtc, rewardUsd] of Array.from(rewardsByDay.entries()).sort(([left], [right]) => left.localeCompare(right))) {
    cumulativeRewardsUsd = addUsd(cumulativeRewardsUsd, rewardUsd);
    history.set(dayUtc, history.get(dayUtc) ?? {
      dayUtc,
      estimatedValueUsd: null,
      cumulativeRewardsUsd,
    });
    history.get(dayUtc)!.cumulativeRewardsUsd = cumulativeRewardsUsd;
  }

  const values = Array.from(history.values()).sort((left, right) => left.dayUtc.localeCompare(right.dayUtc));
  if (values.length > 0 && values.at(-1)?.estimatedValueUsd === null && input.fallbackEstimatedValueUsd !== null) {
    values[values.length - 1] = {
      ...values[values.length - 1]!,
      estimatedValueUsd: input.fallbackEstimatedValueUsd,
    };
  }
  return values;
}

function resolvedPoolLabel(poolId: string | null | undefined, context: EngineV2MaterializationContext) {
  if (!poolId) return null;
  const label = visiblePoolLabel(poolId, context);
  return label === UNRESOLVED_POOL_LABEL ? null : label;
}

/**
 * Pools of each lock's latest vote in an epoch (a new vote or a reset replaces the lock's allocation,
 * even when its pools are unknown; a poke keeps it).
 * Shares are per lock, so they are dropped when several locks voted.
 */
export function latestVotedPools(
  events: Array<{ eventType: string; occurredAt: Date; metadataJson?: unknown }>,
  chainId: number,
  context: EngineV2MaterializationContext,
) {
  const byLock = new Map<string, Array<{ poolId: string; label: string | null; weightPercent: string | null }>>();
  for (const event of [...events].sort((left, right) => left.occurredAt.getTime() - right.occurredAt.getTime())) {
    if (event.eventType !== "governance_vote" && event.eventType !== "governance_reset") continue;
    const metadata = asRecord(event.metadataJson);
    const pools = Array.isArray(metadata.votedPools) ? metadata.votedPools : [];
    byLock.set(`${asString(metadata.votingEscrowAddress)}:${asString(metadata.lockTokenId)}`, pools.flatMap((item) => {
      const record = asRecord(item);
      const poolAddress = asString(record.poolAddress);
      if (!poolAddress) return [];
      const poolId = `${chainId}:${poolAddress.toLowerCase()}`;
      return [{ poolId, label: resolvedPoolLabel(poolId, context) ?? shortId(poolAddress, "Pool"), weightPercent: asString(record.weightPercent) }];
    }));
    // A vote recorded with one pool id and no decoded ballot.
    const poolId = asString(metadata.poolId);
    const key = `${asString(metadata.votingEscrowAddress)}:${asString(metadata.lockTokenId)}`;
    if (event.eventType === "governance_vote" && poolId && byLock.get(key)?.length === 0) {
      byLock.set(key, [{
        poolId,
        label: asString(metadata.poolLabel) ?? resolvedPoolLabel(poolId, context) ?? shortId(poolId, "Pool"),
        weightPercent: asString(metadata.weightPercent),
      }]);
    }
  }
  // A lock with an unknown ballot still voted, so shares only hold when it is the only lock.
  const onlyLock = byLock.size === 1;
  return [...new Map([...byLock.values()].flat().map((vote) => [vote.poolId, {
    poolId: vote.poolId,
    label: vote.label ?? vote.poolId,
    weightPercent: onlyLock ? vote.weightPercent : null,
  }])).values()];
}

/** Lock an event names with its escrow and token id; null when it names none. */
function governanceLockExposureId(chainId: number, metadata: Record<string, unknown>) {
  const escrow = asString(metadata.votingEscrowAddress);
  const tokenId = asString(metadata.lockTokenId);
  return escrow && tokenId ? `${chainId}:${escrow.toLowerCase()}:${tokenId}` : null;
}

function getGovernanceLockContext(input: {
  context: EngineV2MaterializationContext;
  lockKey?: string | null;
  tokenId?: string | null;
  votingEscrowAddress?: string | null;
}) {
  if (input.lockKey) {
    const match = input.context.governanceLockByLockKey.get(input.lockKey);
    if (match) return match;
  }
  if (input.tokenId) {
    const match = input.context.governanceLockByTokenId.get(input.tokenId);
    const escrow = input.votingEscrowAddress ?? votingEscrowFromLockKey(input.lockKey);
    if (match) return matchLockByEscrow([match], escrow).lock;
  }
  return null;
}

function governanceExplicitValue(records: Array<Record<string, unknown>>, keys: string[]) {
  for (const record of records) {
    for (const key of keys) {
      const value = asString(record[key]);
      if (value) return value;
    }
  }
  return null;
}

function governanceDurationDeltaDays(input: {
  currentLockEnd: Date | null;
  previousLockEnd: Date | null;
  occurredAt: Date;
}) {
  if (!input.currentLockEnd) return null;
  const baseline = input.previousLockEnd ?? input.occurredAt;
  const deltaMs = input.currentLockEnd.getTime() - baseline.getTime();
  return deltaMs === 0 ? 0 : Math.round(deltaMs / (24 * 60 * 60 * 1000));
}

function buildGovernanceEventTokenMovements(input: {
  eventId: string | null;
  sourceEventsById: Map<string, EngineV2AccountingOutput["events"][number]>;
  context: EngineV2MaterializationContext;
}) {
  if (!input.eventId) return [];
  const sourceEvent = input.sourceEventsById.get(input.eventId);
  if (!sourceEvent) return [];
  return movementRecords(asRecord(sourceEvent.evidenceJson).movements)
    .filter((movement) => asString(movement.assetType) === "erc20")
    .map((movement) => {
      const tokenAddress = normalizeAddress(asString(movement.tokenAddress));
      const metadata = getTokenMetadata(input.context, tokenAddress);
      const amountRaw = asString(movement.amountRaw);
      const assetType = asString(movement.assetType) ?? "erc20";
      return {
        tokenAddress,
        tokenSymbol: metadata?.symbol ?? null,
        direction: asString(movement.direction) ?? "unknown",
        amountRaw,
        tokenDecimals: metadata?.decimals ?? null,
        assetType,
        amountFormatted: formatTokenAmount(amountRaw, metadata?.decimals ?? null, assetType),
        valueUsd: toNullableNumber(asString(movement.valueUsdAtEvent)),
      };
    });
}

function strategyCurrentEstimatedValueUsd(
  strategy: EngineV2AccountingOutput["strategies"][number],
  context: EngineV2MaterializationContext,
) {
  const persistedStrategyState = getStrategyState(context, strategy);
  if (persistedStrategyState) {
    return persistedStrategyState.currentEstimatedValueUsd;
  }

  // What was paid or last moved is not what the shares are worth now.
  return null;
}

function hasPositiveRawAmount(value: string | null | undefined) {
  if (!value) return false;
  try {
    return BigInt(value) > 0n;
  } catch {
    const parsed = Number(value);
    return Number.isFinite(parsed) && parsed > 0;
  }
}

function isOpenManualDeposit(deposit: EngineV2AccountingOutput["deposits"][number]) {
  return deposit.status !== "closed";
}

// Only held shares make an exposure active: a stored value can be older than the redemption.
function isActiveStrategyExposure(strategy: EngineV2AccountingOutput["strategies"][number]) {
  return hasPositiveRawAmount(strategy.currentSharesRaw);
}

function poolPositionInRange(input: {
  manualDeposits: Array<{ isInRange: boolean | null }>;
  automatedStrategies: Array<{ isInRange?: boolean | null }>;
}) {
  const states = [
    ...input.manualDeposits.map((item) => item.isInRange),
    ...input.automatedStrategies.map((item) => item.isInRange ?? null),
  ].filter((value): value is boolean => typeof value === "boolean");

  if (states.some((value) => value === false)) return false;
  if (states.some((value) => value === true)) return true;
  return null;
}

function derivePoolStatus(input: {
  hasCurrentExposure: boolean;
  isInRange: boolean | null;
}): "active" | "inactive" | "closed" | "unknown" {
  if (!input.hasCurrentExposure) return "closed";
  if (input.isInRange === false) return "inactive";
  return "active";
}

function hasPoolProjectionEvidence(input: {
  poolId: string;
  accounting: EngineV2AccountingOutput;
  context: EngineV2MaterializationContext;
}) {
  return input.accounting.deposits.some((deposit) => deposit.poolId === input.poolId)
    || input.accounting.strategies.some((strategy) => strategy.poolId === input.poolId)
    || input.accounting.rewards.some((reward) => resolveRewardPoolContext({
      reward,
      accounting: input.accounting,
      context: input.context,
    }).poolId === input.poolId);
}

const MILLISECONDS_PER_DAY = 24 * 60 * 60 * 1000;

function investedDaysBetween(start: Date | null, end: Date | null) {
  if (!start || !end) return null;
  return Math.max(Math.ceil((end.getTime() - start.getTime()) / MILLISECONDS_PER_DAY), 1);
}

export const SHARE_COST_UNKNOWN_REASON = "strategy_share_cost_unknown";
export const SHARE_COST_ESTIMATED_REASON = "strategy_share_cost_estimated";
export const POOL_RETURN_ESTIMATED_REASON = "pool_return_estimated";
/** Shorter periods say nothing once annualized. */
const MINIMUM_ANNUALIZED_DAYS = 7;
const SHARE_TRANSFERS = new Set(["strategy_share_transfer_in", "strategy_share_redeem_transfer"]);

type CapitalPosition = {
  lifecycle: Array<{ eventId?: string | null; eventType: string; occurredAt: Date; valueUsd: string | null; basisDeltaUsd?: string }>;
};

/**
 * Shares that arrived by plain transfer take as cost what they held that day. It is an
 * estimate, and only when every transfer is an arrival with a value: shares that left
 * by transfer, or an unpriced arrival, leave the cost unknown.
 */
function strategyShareCost(
  strategy: EngineV2AccountingOutput["strategies"][number],
  context: EngineV2MaterializationContext,
) {
  const transfers = strategy.lifecycle.filter((event) => SHARE_TRANSFERS.has(event.eventType));
  const arrivals = new Map(transfers.flatMap((event) => {
    if (event.eventType !== "strategy_share_transfer_in" || !event.eventId) return [];
    const value = context.shareArrivalValueUsdByKey?.get(
      shareContentsKey(event.eventId, strategy.wrapperAddress?.toLowerCase() ?? "", event.eventType),
    );
    return value === undefined ? [] : [[event.eventId, toNumber(value)] as const];
  }));
  const estimated = transfers.length > 0
    && transfers.every((event) => event.eventType === "strategy_share_transfer_in" && event.eventId && arrivals.has(event.eventId));
  return {
    unknown: transfers.length > 0 && !estimated,
    estimated,
    arrivals: estimated ? arrivals : new Map<string, number>(),
  };
}

/**
 * Net capital multiplied by the days it stayed in one position, following every
 * addition and removal. Null when a capital movement has no value.
 */
function positionCapitalDays(
  position: CapitalPosition,
  end: Date,
  arrivals: Map<string, number> = new Map(),
  funded: Array<[number, number]> = [],
) {
  let capital = 0;
  let days = 0;
  let since: Date | null = null;
  const advance = (to: Date) => {
    if (since) days += capital * (Math.max(to.getTime() - since.getTime(), 0) / MILLISECONDS_PER_DAY);
    if (since && capital > 0) funded.push([since.getTime(), to.getTime()]);
    since = to;
  };
  // Shares moved by plain transfer carry capital only where their arrival value is estimated.
  if (position.lifecycle.some((event) => SHARE_TRANSFERS.has(event.eventType) && !(event.eventId && arrivals.has(event.eventId)))) return null;
  for (const event of [...position.lifecycle].sort((left, right) => left.occurredAt.getTime() - right.occurredAt.getTime())) {
    const arrival = event.eventId ? arrivals.get(event.eventId) : undefined;
    const effect = arrival === undefined ? eventEffect(event.eventType) : "capital_in";
    const moved = arrival !== undefined
      ? String(arrival)
      : event.basisDeltaUsd ?? (effect === "capital_in" || effect === "capital_out" ? event.valueUsd : undefined);
    if (moved === undefined) continue;
    if (moved === null) return null;
    advance(event.occurredAt);
    capital = Math.max(capital + (effect === "capital_out" ? -toNumber(moved) : toNumber(moved)), 0);
  }
  if (!since) return null;
  advance(end);
  return days;
}

/**
 * A closed exposure holds nothing after its last capital movement: an exit below cost
 * leaves a book remainder, and later reward claims move no capital.
 */
function lastCapitalMovementAt(position: CapitalPosition) {
  const times = position.lifecycle
    .filter((event) => {
      const effect = eventEffect(event.eventType);
      return effect === "capital_in" || effect === "capital_out" || event.basisDeltaUsd !== undefined || SHARE_TRANSFERS.has(event.eventType);
    })
    .map((event) => event.occurredAt.getTime());
  return times.length > 0 ? new Date(Math.max(...times)) : null;
}

/**
 * Whether the position's capital is seen coming in before it moves any other way.
 * Liquidity staked or withdrawn first was funded outside the analysed history.
 */
function startsWithEntry(position: CapitalPosition, arrivals: Map<string, number> = new Map()) {
  const first = [...position.lifecycle]
    .sort((left, right) => left.occurredAt.getTime() - right.occurredAt.getTime())
    .find((event) => {
      const effect = eventEffect(event.eventType);
      return effect === "capital_in" || effect === "capital_out" || effect === "custody_change"
        || event.basisDeltaUsd !== undefined || SHARE_TRANSFERS.has(event.eventType);
    });
  if (!first) return false;
  return eventEffect(first.eventType) === "capital_in" || first.basisDeltaUsd !== undefined
    || Boolean(first.eventId && arrivals.has(first.eventId));
}

/** Days covered by at least one interval: gaps do not count and overlaps count once. */
function coveredDays(intervals: Array<[number, number]>) {
  let total = 0;
  let coveredUntil = -Infinity;
  for (const [from, to] of [...intervals].sort((left, right) => left[0] - right[0])) {
    total += Math.max(to - Math.max(from, coveredUntil), 0);
    coveredUntil = Math.max(coveredUntil, to);
  }
  return total / MILLISECONDS_PER_DAY;
}

/**
 * Capital multiplied by the days it stayed in the pool. Capital that rolls from
 * one position into the next counts once per unit of time. Returns null when a
 * position's capital or opening date is unknown, because its rewards would then
 * be divided by the other positions' capital only.
 */
/** A capital movement with no value leaves the cost of the position incomplete. */
function hasUnvaluedCapital(position: CapitalPosition) {
  return position.lifecycle.some((event) => {
    const effect = eventEffect(event.eventType);
    return (effect === "capital_in" || effect === "capital_out") && event.valueUsd === null;
  });
}

/** The entry value stands in only while nothing says it no longer applies. */
function persistedDepositValueUsd(deposit: EngineV2AccountingOutput["deposits"][number]) {
  return deposit.reasonCodes.includes(CURRENT_VALUE_UNKNOWN_REASON) || deposit.reasonCodes.includes("transferred_to_external_wallet")
    ? null
    : deposit.currentOrCloseValueUsd ?? deposit.openedValueUsd;
}

/**
 * Pool shares that arrived by plain transfer take as cost what they held that day (user
 * rule, an estimate). Shares that left by transfer, or an unpriced arrival, leave it unknown.
 */
function withTransferredPoolShares(
  deposits: EngineV2AccountingOutput["deposits"],
  accounting: EngineV2AccountingOutput,
  context: EngineV2MaterializationContext,
) {
  const transfers = poolShareTransfers(accounting);
  // A transfer no deposit can claim still leaves the capital of its pool unknown.
  let unknown = transfers.some((transfer) => !transfer.depositId && deposits.some((deposit) => deposit.poolId === transfer.poolId));
  let estimated = false;
  const adjusted = deposits.map((deposit) => {
    const arrivals = transfers.filter((transfer) => transfer.depositId === deposit.depositId).flatMap((transfer) => {
      const value = transfer.direction === "in" ? context.shareArrivalValueUsdByKey?.get(transfer.key) : undefined;
      if (value === undefined) {
        unknown = true;
        return [];
      }
      estimated = true;
      return [{ eventId: transfer.eventId, eventType: "pool_share_transfer_in", txHash: transfer.txHash, occurredAt: transfer.occurredAt, valueUsd: null, basisDeltaUsd: value, coverageStatus: "full", reasonCodes: [] }];
    });
    return arrivals.length > 0 ? { ...deposit, lifecycle: [...arrivals, ...deposit.lifecycle] } : deposit;
  });
  return { deposits: adjusted, unknown, estimated: estimated && !unknown };
}

function poolCapitalDays(
  deposits: EngineV2AccountingOutput["deposits"],
  strategies: EngineV2AccountingOutput["strategies"],
  now: Date,
  context: EngineV2MaterializationContext,
) {
  const funded: Array<[number, number]> = [];
  const positions = [
    // A migration source counts until the migration, its successor from there on.
    ...deposits.map((deposit) => positionCapitalDays(deposit, deposit.closedAt ?? now, undefined, funded)),
    ...strategies.map((strategy) => positionCapitalDays(
      strategy,
      isActiveStrategyExposure(strategy) ? now : lastCapitalMovementAt(strategy) ?? now,
      strategyShareCost(strategy, context).arrivals,
      funded,
    )),
  ];
  if (positions.length === 0 || positions.some((days) => days === null)) return null;
  return { capitalDays: positions.reduce<number>((sum, days) => sum + (days ?? 0), 0), fundedDays: coveredDays(funded) };
}

/** On-chain AERO quantities are integers of 18 decimals. */
function aeroUnits(raw: string | null) {
  return raw && /^\d+$/.test(raw) ? formatUnits(BigInt(raw), 18) : raw;
}

function strategyDisplayLabel(input: {
  strategy: EngineV2AccountingOutput["strategies"][number];
  context: EngineV2MaterializationContext;
  poolLabel: string | null;
}) {
  const shareMetadata = getTokenMetadata(input.context, input.strategy.wrapperAddress);
  return (input.poolLabel ? `Mellow ${input.poolLabel}` : null)
    ?? shareMetadata?.symbol
    ?? (input.strategy.wrapperAddress ? `Mellow ${input.strategy.wrapperAddress.slice(0, 6)}` : input.strategy.strategyExposureId);
}

function deriveDepositPoolPositionStatus(deposit: EngineV2AccountingOutput["deposits"][number]) {
  if (deposit.status === "closed") return "closed";
  const latestStatusEvent = [...deposit.lifecycle]
    .reverse()
    .find((event) => event.eventType.includes("stake") || event.eventType.includes("unstake") || event.eventType.includes("withdraw") || event.eventType.includes("close"));
  if (latestStatusEvent?.eventType.includes("stake") && !latestStatusEvent.eventType.includes("unstake")) return "staked";
  return "open";
}

function resolveRewardPoolContext(input: {
  reward: EngineV2AccountingOutput["rewards"][number];
  accounting: EngineV2AccountingOutput;
  context: EngineV2MaterializationContext;
}) {
  const directPoolId = input.reward.poolId;
  if (directPoolId) {
    return {
      poolId: directPoolId,
      poolLabel: visiblePoolLabel(directPoolId, input.context),
      poolContributionStatus: input.reward.poolContribution,
      countingRule: input.reward.ownerStatus === "governance" ? "explicit_pool_evidence" : "owner_resolved_pool",
    };
  }

  if (input.reward.ownerStatus === "manual_deposit" && input.reward.linkedEntityId) {
    const deposit = input.accounting.deposits.find((item) => item.depositId === input.reward.linkedEntityId);
    if (deposit?.poolId) {
      return {
        poolId: deposit.poolId,
        poolLabel: visiblePoolLabel(deposit.poolId, input.context),
        poolContributionStatus: "contributes",
        countingRule: "owner_resolved_pool",
      };
    }
  }

  if (input.reward.ownerStatus === "strategy" && input.reward.linkedEntityId) {
    const strategy = input.accounting.strategies.find((item) => item.strategyExposureId === input.reward.linkedEntityId);
    if (strategy?.poolId) {
      return {
        poolId: strategy.poolId,
        poolLabel: visiblePoolLabel(strategy.poolId, input.context),
        poolContributionStatus: "contributes",
        countingRule: "owner_resolved_pool",
      };
    }
  }

  return {
    poolId: null,
    poolLabel: null,
    poolContributionStatus: input.reward.poolContribution,
    countingRule: input.reward.poolContribution === "contributes" ? "explicit_pool_evidence" : input.reward.poolContribution,
  };
}

function openHoldLifecycle(
  deposit: EngineV2AccountingOutput["deposits"][number],
  sourceEventsById: Parameters<typeof buildDepositLifecycleTokenDeltas>[0]["sourceEventsById"],
  context: EngineV2MaterializationContext,
): DepositReturnLifecycle | null {
  if (deposit.status === "closed") return null;
  const lifecycle = deposit.lifecycle.map((event) => ({
    eventType: normalizeDepositLifecycleEventType(event.eventType, event.migrationSide),
    signedTokenDeltas: buildDepositLifecycleTokenDeltas({ eventId: event.eventId, sourceEventsById, context }),
  }));
  return hasWithdrawal(lifecycle) ? null : lifecycle;
}

/** Open idle balances of a pool, one row per token. A token with an unpriced part has no value. */
function poolResidualTokens(
  residuals: EngineV2AccountingOutput["residualInventory"],
  context: EngineV2MaterializationContext,
) {
  const byToken = new Map<string, { amountRaw: bigint; valueUsd: number | null }>();
  for (const residual of residuals) {
    const current = byToken.get(residual.tokenAddress) ?? { amountRaw: 0n, valueUsd: 0 };
    current.amountRaw += BigInt(residual.amountRaw);
    current.valueUsd = current.valueUsd === null || residual.valueUsdAtEvent === null
      ? null
      : Number(sumDecimals([current.valueUsd, residual.valueUsdAtEvent]));
    byToken.set(residual.tokenAddress, current);
  }
  return [...byToken.entries()].map(([tokenAddress, item]) => {
    const metadata = getTokenMetadata(context, tokenAddress);
    return {
      tokenAddress,
      symbol: metadata?.symbol ?? null,
      amountFormatted: formatTokenAmount(item.amountRaw.toString(), metadata?.decimals ?? null, "erc20"),
      valueUsd: item.valueUsd,
    };
  });
}

function buildPoolHistoryPoints(input: {
  poolId: string;
  accounting: EngineV2AccountingOutput;
  context: EngineV2MaterializationContext;
}) {
  const buckets = new Map<string, {
    dayUtc: string;
    capitalInUsd: number;
    capitalOutUsd: number;
    positionDeltas: Map<string, number>;
    endedPositions: string[];
    rewardValueUsd: number;
    activityCount: number;
    residualDeltaUsd: number;
    residualValueMissing: boolean;
  }>();

  const upsertBucket = (occurredAt: Date) => {
    const dayUtc = occurredAt.toISOString().slice(0, 10);
    const current = buckets.get(dayUtc) ?? {
      dayUtc,
      capitalInUsd: 0,
      capitalOutUsd: 0,
      positionDeltas: new Map<string, number>(),
      endedPositions: [],
      rewardValueUsd: 0,
      activityCount: 0,
      residualDeltaUsd: 0,
      residualValueMissing: false,
    };
    buckets.set(dayUtc, current);
    return current;
  };
  // The reused part of a rebalance is neither capital out nor in. Null: not priced.
  const reused = new Map<string, number | null>();
  const addReused = (eventId: string | null, valueUsd: string | null) => {
    if (!eventId) return;
    const current = reused.get(eventId);
    reused.set(eventId, current === null || valueUsd === null ? null : addUsd(current ?? 0, toNumber(valueUsd)));
  };
  for (const rebalance of input.accounting.rebalances) {
    if (rebalance.poolId !== input.poolId) continue;
    addReused(rebalance.sourceWithdrawalId, rebalance.withdrawnCapitalUsd);
    addReused(rebalance.depositEventId, rebalance.redeployedCapitalUsd);
  }

  // Capital is followed per position, so one exit never takes another position's capital.
  const manualKeys = new Set<string>();
  const strategyKeys = new Set<string>();
  const move = (occurredAt: Date, key: string, delta: number) => {
    const deltas = upsertBucket(occurredAt).positionDeltas;
    deltas.set(key, addUsd(deltas.get(key) ?? 0, delta));
  };
  const record = (
    position: CapitalPosition,
    key: string,
    arrivals: Map<string, number>,
    endedAt: Date | null,
  ) => {
    for (const event of position.lifecycle) {
      const reusedUsd = event.eventId ? reused.get(event.eventId) : undefined;
      const effect = eventEffect(event.eventType);
      const valueUsd = toNumber(event.valueUsd);
      const bucket = upsertBucket(event.occurredAt);
      // A rebalance leg is counted once, by the rebalance itself.
      if (reusedUsd === undefined) bucket.activityCount += 1;
      // Only what did not come from, or go back into, the pool is capital in or out.
      const externalUsd = reusedUsd === null ? 0 : Math.max(0, addUsd(valueUsd, -(reusedUsd ?? 0)));
      // A migration moves the basis between pools without being capital in or out.
      move(event.occurredAt, key, addUsd(
        toNumber(event.basisDeltaUsd),
        (event.eventId ? arrivals.get(event.eventId) : undefined) ?? 0,
      ));
      if (effect === "capital_in") {
        bucket.capitalInUsd = addUsd(bucket.capitalInUsd, externalUsd);
        move(event.occurredAt, key, valueUsd);
      } else if (effect === "capital_out") {
        bucket.capitalOutUsd = addUsd(bucket.capitalOutUsd, externalUsd);
        move(event.occurredAt, key, -valueUsd);
      }
    }
    if (endedAt) upsertBucket(endedAt).endedPositions.push(key);
  };

  for (const deposit of input.accounting.deposits) {
    if (deposit.poolId !== input.poolId) continue;
    const key = `deposit:${deposit.depositId}`;
    manualKeys.add(key);
    record(deposit, key, new Map(), deposit.closedAt ?? null);
  }

  for (const strategy of input.accounting.strategies) {
    if (strategy.poolId !== input.poolId) continue;
    const key = `strategy:${strategy.strategyExposureId}`;
    strategyKeys.add(key);
    // Shares received by transfer bring the capital they were costed at.
    record(
      strategy,
      key,
      strategyShareCost(strategy, input.context).arrivals,
      isActiveStrategyExposure(strategy) ? null : lastCapitalMovementAt(strategy),
    );
  }

  for (const reward of input.accounting.rewards) {
    const rewardPool = resolveRewardPoolContext({ reward, accounting: input.accounting, context: input.context });
    if (rewardPool.poolId !== input.poolId) continue;
    const bucket = upsertBucket(reward.occurredAt);
    bucket.activityCount += 1;
      bucket.rewardValueUsd = addUsd(bucket.rewardValueUsd, toNumber(reward.amountUsd));
  }

  for (const rebalance of input.accounting.rebalances) {
    if (rebalance.poolId !== input.poolId) continue;
    const capitalDeltaUsd = toNumber(rebalance.capitalDeltaUsd);
    const bucket = upsertBucket(rebalance.occurredAt);
    bucket.activityCount += 1;
    if (capitalDeltaUsd >= 0) {
      bucket.capitalInUsd = addUsd(bucket.capitalInUsd, capitalDeltaUsd);
    } else {
      bucket.capitalOutUsd = addUsd(bucket.capitalOutUsd, Math.abs(capitalDeltaUsd));
    }
  }

  for (const change of input.accounting.residualValueChanges ?? []) {
    if (change.poolId !== input.poolId) continue;
    const bucket = upsertBucket(change.occurredAt);
    if (change.valueUsdDelta === null) bucket.residualValueMissing = true;
    else bucket.residualDeltaUsd = addUsd(bucket.residualDeltaUsd, change.valueUsdDelta);
  }

  const days = [...buckets.keys()].sort((left, right) => left.localeCompare(right));
  let runningResidualValueUsd = 0;
  let residualValueMissing = false;
  const capitalByPosition = new Map<string, number>();
  const capitalOf = (keys: Set<string>) => addUsd(...[...keys].map((key) => capitalByPosition.get(key) ?? 0));
  let cumulativeRewardsUsd = 0;

  return days.map((dayUtc) => {
    const bucket = buckets.get(dayUtc)!;
    for (const [key, delta] of bucket.positionDeltas) {
      capitalByPosition.set(key, Math.max(0, addUsd(capitalByPosition.get(key) ?? 0, delta)));
    }
    // A closed position holds nothing, whatever its exit was worth.
    for (const key of bucket.endedPositions) capitalByPosition.set(key, 0);
    const runningManualValueUsd = capitalOf(manualKeys);
    const runningStrategyValueUsd = capitalOf(strategyKeys);
    cumulativeRewardsUsd = addUsd(cumulativeRewardsUsd, bucket.rewardValueUsd);
    const deployedValueUsd = addUsd(runningManualValueUsd, runningStrategyValueUsd);
    // Idle balance of the pool, at the value of the events that moved it.
    runningResidualValueUsd = Math.max(0, addUsd(runningResidualValueUsd, bucket.residualDeltaUsd));
    residualValueMissing ||= bucket.residualValueMissing;

    return {
      dayUtc,
      totalValueUsd: addUsd(deployedValueUsd, runningResidualValueUsd),
      deployedValueUsd,
      residualValueUsd: runningResidualValueUsd,
      manualValueUsd: runningManualValueUsd,
      strategyValueUsd: runningStrategyValueUsd,
      rewardValueUsd: bucket.rewardValueUsd,
      cumulativeRewardsUsd,
      capitalInUsd: bucket.capitalInUsd,
      capitalOutUsd: bucket.capitalOutUsd,
      metadata: {
        valueBasis: "event_flows",
        activityCount: bucket.activityCount,
        ...(residualValueMissing ? { residualValueMissing: true } : {}),
      },
    };
  });
}

function buildPoolTimelineItems(input: {
  poolId: string;
  accounting: EngineV2AccountingOutput;
  context: EngineV2MaterializationContext;
}) {
  const items: Array<{
    eventKey: string;
    eventType: string;
    occurredAt: string;
    confidence: string;
    coverageStatus: string;
    attributedValueUsd: number | null;
    relatedDepositId: string | null;
    relatedStrategyId: string | null;
    metadataJson: Record<string, unknown>;
  }> = [];
  const rewardSourceEventIds = new Set(
    input.accounting.rewards
      .map((reward) => reward.sourceDomainEventId)
      .filter((eventId): eventId is string => typeof eventId === "string" && eventId.length > 0),
  );

  for (const deposit of input.accounting.deposits) {
    if (deposit.poolId !== input.poolId) continue;
    deposit.lifecycle.forEach((event, index) => {
      if (event.eventId && rewardSourceEventIds.has(event.eventId) && (event.eventType.includes("reward") || event.eventType.includes("claim"))) {
        return;
      }
      items.push({
        eventKey: event.eventId ?? `${deposit.depositId}:${index}`,
        eventType: normalizeDepositLifecycleEventType(event.eventType, event.migrationSide),
        occurredAt: event.occurredAt.toISOString(),
        confidence: confidence(deposit.confidence),
        coverageStatus: coverageStatus(event.coverageStatus),
        attributedValueUsd: toNullableNumber(event.valueUsd),
        relatedDepositId: deposit.depositId,
        relatedStrategyId: null,
        metadataJson: {
          source: "deposit",
          tokenId: deposit.tokenId,
          txHash: event.txHash,
        },
      });
    });
  }

  for (const strategy of input.accounting.strategies) {
    if (strategy.poolId !== input.poolId) continue;
    strategy.lifecycle.forEach((event, index) => {
      if (event.eventId && rewardSourceEventIds.has(event.eventId) && (event.eventType.includes("reward") || event.eventType.includes("claim"))) {
        return;
      }
      items.push({
        eventKey: event.eventId ?? `${strategy.strategyExposureId}:${index}`,
        eventType: normalizeStrategyLifecycleEventType(event.eventType),
        occurredAt: event.occurredAt.toISOString(),
        confidence: confidence(strategy.confidence),
        coverageStatus: coverageStatus(strategy.coverageStatus),
        attributedValueUsd: toNullableNumber(event.valueUsd),
        relatedDepositId: null,
        relatedStrategyId: strategy.strategyExposureId,
        metadataJson: {
          source: "strategy",
          strategyId: strategy.strategyId,
          wrapperAddress: strategy.wrapperAddress,
          txHash: event.txHash,
        },
      });
    });
  }

  for (const reward of input.accounting.rewards) {
    const rewardPool = resolveRewardPoolContext({ reward, accounting: input.accounting, context: input.context });
    if (rewardPool.poolId !== input.poolId) continue;
    items.push({
      eventKey: reward.rewardId,
      eventType: reward.rewardType,
      occurredAt: reward.occurredAt.toISOString(),
      confidence: confidence(reward.confidence),
      coverageStatus: reward.coverageStatus === "unsupported" ? "unknown" : coverageStatus(reward.coverageStatus),
      attributedValueUsd: toNullableNumber(reward.amountUsd),
      relatedDepositId: reward.ownerStatus === "manual_deposit" ? reward.linkedEntityId : null,
      relatedStrategyId: reward.ownerStatus === "strategy" ? reward.linkedEntityId : null,
      metadataJson: {
        source: "reward",
        rewardEventId: reward.rewardId,
        rewardType: reward.rewardType,
        governanceReward: reward.ownerStatus === "governance",
        txHash: reward.txHash,
      },
    });
  }

  for (const rebalance of input.accounting.rebalances) {
    if (rebalance.poolId !== input.poolId) continue;
    items.push({
      eventKey: rebalance.rebalanceId,
      eventType: "rebalance_same_pool",
      occurredAt: rebalance.occurredAt.toISOString(),
      confidence: confidence(rebalance.confidence),
      coverageStatus: coverageStatus(rebalance.coverageStatus),
      attributedValueUsd: toNullableNumber(rebalance.redeployedCapitalUsd),
      relatedDepositId: null,
      relatedStrategyId: null,
      metadataJson: {
        source: "rebalance",
        txHash: rebalance.txHash,
        sourceWithdrawalId: rebalance.sourceWithdrawalId,
        withdrawalEventId: rebalance.withdrawalEventId,
        swapEventIds: rebalance.swapEventIds,
        depositEventId: rebalance.depositEventId,
        withdrawnCapitalUsd: rebalance.withdrawnCapitalUsd,
        redeployedCapitalUsd: rebalance.redeployedCapitalUsd,
        capitalDeltaUsd: rebalance.capitalDeltaUsd,
      },
    });
  }

  return items.sort((left, right) => right.occurredAt.localeCompare(left.occurredAt));
}

function shortId(value: string | null | undefined, prefix: string) {
  if (!value) return null;
  return `${prefix}-${value.slice(0, 4)}...${value.slice(-4)}`;
}

function governanceCoverageStatus(value: string) {
  return value === "full"
    || value === "partial"
    || value === "unresolved"
    || value === "unsupported"
    || value === "excluded"
    ? value
    : "unavailable";
}

function governanceConfidence(value: string) {
  return value === "high" || value === "medium" || value === "low" ? value : "none";
}

function governanceEpochLabel(epochId: string) {
  if (epochId.startsWith("observed:")) {
    return `Observed week ${epochId.slice("observed:".length)}`;
  }
  return `Epoch ${epochId}`;
}

function worstGovernanceCoverage(values: string[]) {
  if (values.includes("unresolved")) return "unresolved";
  if (values.includes("partial")) return "partial";
  if (values.includes("unsupported")) return "unsupported";
  if (values.includes("excluded")) return "excluded";
  if (values.includes("full")) return "full";
  return "unavailable";
}

function worstGovernanceConfidence(values: string[]) {
  if (values.includes("none")) return "none";
  if (values.includes("low")) return "low";
  if (values.includes("medium")) return "medium";
  if (values.includes("high")) return "high";
  return "none";
}

function normalizeGovernanceEventType(value: string) {
  if (value === "lock_migrated") return "lock_migrated";
  if (value === "nft_received_by_transfer") return "lock_received";
  if (value === "nft_sent_by_transfer") return "lock_sent";
  if (value === "governance_lock_merge") return "lock_merged";
  if (value === "governance_lock_delegate") return "lock_delegated";
  if (value === "governance_managed_exit") return "relay_exited";
  if (value === "governance_relay_reward_claim") return "governance_reward";
  if (value.includes("reset")) return "vote_reset";
  if (value.includes("vote") || value.includes("poke")) return "vote_cast";
  if (value.includes("deposit_managed") || value.includes("relay_join")) return "relay_joined";
  if (value.includes("relay_exit")) return "relay_exited";
  if (value.includes("withdraw") && value.includes("lock")) return "lock_withdrawn";
  if (value.includes("extend")) return "lock_extended";
  if (value.includes("increase")) return "lock_increased";
  if (value.includes("relock") || value.includes("rebase")) return "rebase_claim";
  if (value.includes("bribe")) return "bribe_claim";
  if (value.includes("fee")) return "fee_claim";
  if (value.includes("create") || value.includes("grant") || value.includes("transfer_in")) return "lock_created";
  return "unsupported_governance";
}

function normalizeGovernanceProtocolSurface(value: string) {
  if (value.includes("vote") || value.includes("poke") || value.includes("deposit_managed") || value.includes("reset")) return "voter";
  if (value.includes("lock") || value.includes("grant") || value.includes("transfer_in") || value.includes("extend")) return "voting_escrow";
  if (value.includes("bribe")) return "briber";
  if (value.includes("fee")) return "fee_distributor";
  if (value.includes("rebase") || value.includes("relock")) return "reward_distributor";
  if (value.includes("relay")) return "relay";
  return "unknown";
}

function normalizeGovernanceRewardType(value: string) {
  if (value.includes("bribe")) return "bribe";
  if (value.includes("fee")) return "fee";
  if (value.includes("rebase")) return "rebase";
  if (value.includes("relay")) return "relay";
  return "unknown";
}

function sumStringNumbers(values: Array<string | null | undefined>) {
  const total = sumDecimals(values);
  return Number(total) > 0 ? total : null;
}

function sumOwnedRewardClaimsUsd(input: {
  accounting: EngineV2AccountingOutput;
  ownerStatus: "manual_deposit" | "strategy";
  linkedEntityId: string;
  /** Collected trading fees are reported apart from emissions. */
  fees?: boolean;
}) {
  return Number(sumDecimals(input.accounting.rewards
    .filter((reward) => reward.ownerStatus === input.ownerStatus
      && reward.linkedEntityId === input.linkedEntityId
      && reward.affectsTotals
      && reward.rewardType.includes("fee") === (input.fees ?? false))
    .map((reward) => reward.amountUsd)));
}

/** A deposit and the ones it continues through evidenced migrations, newest first. */
function depositMigrationChain(accounting: EngineV2AccountingOutput, deposit: EngineV2AccountingOutput["deposits"][number]) {
  const chain = [deposit];
  let fromId = deposit.migratedFromDepositId;
  while (fromId) {
    const previous = accounting.deposits.find((item) => item.depositId === fromId && !chain.includes(item));
    if (!previous) break;
    chain.push(previous);
    fromId = previous.migratedFromDepositId;
  }
  return chain;
}

/**
 * Lifecycle shown on a deposit row. Reward claims travel with the position, so
 * they appear on the newest deposit of a migration chain only.
 */
function depositRowLifecycle(accounting: EngineV2AccountingOutput, deposit: EngineV2AccountingOutput["deposits"][number]) {
  const isClaim = (event: { eventType: string }) => normalizeDepositLifecycleEventType(event.eventType) === "claim_reward";
  if (deposit.migratedToDepositId) return deposit.lifecycle.filter((event) => !isClaim(event));
  const inherited = depositMigrationChain(accounting, deposit).slice(1).flatMap((item) => item.lifecycle.filter(isClaim));
  return [...inherited, ...deposit.lifecycle].sort((left, right) => left.occurredAt.getTime() - right.occurredAt.getTime());
}

/**
 * What the AERO break-even of a deposit needs from history (spec 018): its IL where the engine
 * computes it (a closed deposit with a single exit, at exit prices), the AERO it claimed (legacy
 * and new, 1:1) and its other income. An open deposit's IL is read live at request time.
 */
function depositBreakEvenInputs(input: {
  accounting: EngineV2AccountingOutput;
  deposit: EngineV2AccountingOutput["deposits"][number];
  context: EngineV2MaterializationContext;
  chainId: number;
  evidenced: boolean;
  singleExit: boolean;
  exitLifecycle: DepositReturnLifecycle;
  ilUsd: number | null;
  coverageReasonCodes: string[];
}): AeroBreakEvenInputs {
  const { deposit } = input;
  const ilReasonCodes = deposit.status !== "closed" || input.ilUsd !== null ? []
    : deposit.migratedToDepositId ? [BREAK_EVEN_REASONS.ilMigrated]
    : !input.evidenced ? [BREAK_EVEN_REASONS.ilCoverage, ...input.coverageReasonCodes]
    : !input.singleExit ? [BREAK_EVEN_REASONS.ilMultipleExits]
    : input.exitLifecycle.some((event) => event.eventType === "transfer_in") ? [BREAK_EVEN_REASONS.ilTransferIn]
    : [BREAK_EVEN_REASONS.ilHoldUnpriced];
  // Rewards travel with the position: a migration source has none of its own.
  const chainIds = deposit.migratedToDepositId ? new Set<string>() : new Set(depositMigrationChain(input.accounting, deposit).map((item) => item.depositId));
  const owned = input.accounting.rewards.filter((reward) => reward.ownerStatus === "manual_deposit"
    && reward.affectsTotals && reward.linkedEntityId !== null && chainIds.has(reward.linkedEntityId));
  return {
    ilUsd: input.ilUsd,
    ilReasonCodes,
    ...ownedRewardBreakEvenInputs({ owned, context: input.context, chainId: input.chainId }),
  };
}

/**
 * AERO earned and other income of one owner's rewards (spec 018): AERO in 18-decimal units, legacy AERO
 * unresolved until `LiquidMigrated` (spec 017 FR-009), other income in USD at claim time.
 */
function ownedRewardBreakEvenInputs(input: {
  owned: EngineV2AccountingOutput["rewards"];
  context: EngineV2MaterializationContext;
  chainId: number;
}): Pick<AeroBreakEvenInputs, "aeroClaimed" | "otherIncomeUsd" | "reasonCodes"> {
  const { owned } = input;
  const aero = aeroTokenAddresses(input.chainId);
  const isAero = (reward: (typeof owned)[number]) => Boolean(reward.tokenAddress && aero.has(reward.tokenAddress.toLowerCase()));
  const reasonCodes: string[] = [];

  // AERO quantity in 18-decimal units; a claim of unknown token or amount leaves it unknown.
  let aeroClaimed: number | null = null;
  if (aero.size === 0) reasonCodes.push(BREAK_EVEN_REASONS.aeroTokenNotListed);
  else {
    let total = 0n;
    let known = owned.every((reward) => reward.tokenAddress !== null);
    for (const reward of owned.filter(isAero)) {
      const decimals = getTokenMetadata(input.context, reward.tokenAddress)?.decimals ?? null;
      if (!reward.amountRaw || decimals === null || decimals > 18) { known = false; continue; }
      try {
        total += BigInt(reward.amountRaw) * 10n ** BigInt(18 - decimals);
      } catch {
        known = false;
      }
    }
    // Legacy and new AERO are one token: the conversion keeps the quantity 1:1 (spec 018 decision 4).
    if (known) aeroClaimed = Number(formatUnits(total, 18));
    else reasonCodes.push(BREAK_EVEN_REASONS.aeroQuantity);
  }

  const others = owned.filter((reward) => reward.tokenAddress !== null && !isAero(reward));
  const otherPriced = others.every((reward) => !reward.priceUnavailable && reward.amountUsd !== null);
  if (!otherPriced) reasonCodes.push(BREAK_EVEN_REASONS.otherIncomeUnpriced);

  return {
    aeroClaimed,
    otherIncomeUsd: otherPriced ? Number(sumDecimals(others.map((reward) => reward.amountUsd))) : null,
    reasonCodes,
  };
}

/**
 * What happened to the AERO each deposit claimed, by deposit row (spec 018 FR-015): every sale is
 * assigned to the deposits whose claims it consumed, in the order the books consume them. Null when
 * the books did not follow earned AERO.
 */
function depositEarnedAeroFatesOf(accounting: EngineV2AccountingOutput, chainId: number) {
  if (!accounting.earnedAero) return null;
  const aero = aeroTokenAddresses(chainId);
  const arrivals = earnedAeroArrivals(accounting.rewards, chainId);
  const rowOf = new Map<string, string>();
  for (const deposit of accounting.deposits) {
    if (deposit.migratedToDepositId) continue;
    for (const member of depositMigrationChain(accounting, deposit)) rowOf.set(member.depositId, deposit.depositId);
  }
  const claimOwners = new Map<string, string[]>();
  for (const reward of accounting.rewards) {
    const row = reward.linkedEntityId ? rowOf.get(reward.linkedEntityId) : undefined;
    if (reward.ownerStatus !== "manual_deposit" || !reward.affectsTotals || !reward.sourceDomainEventId || !row
      || !arrivals.has(reward.sourceDomainEventId) || !reward.tokenAddress || !aero.has(reward.tokenAddress.toLowerCase())) continue;
    const owners = claimOwners.get(reward.sourceDomainEventId) ?? [];
    if (!owners.includes(row)) owners.push(row);
    claimOwners.set(reward.sourceDomainEventId, owners);
  }
  return depositEarnedAeroFates({
    earned: accounting.earnedAero,
    claimOwners,
    arrivals: new Map([...arrivals].map(([eventId, tokens]) => [eventId, [...tokens.values()].reduce((total, amount) => total + amount, 0n)])),
  });
}

const NO_EARNED_AERO: DepositEarnedAeroFate = { soldAero: 0, soldProceedsUsd: 0, heldAero: 0, lockedAero: 0, unresolvedAero: 0, reasonCodes: [] };

export function materializeDepositRows(
  accounting: EngineV2AccountingOutput,
  context: EngineV2MaterializationContext = defaultMaterializationContext(),
): EngineV2ReadModelRowInput[] {
  const sourceEventsById = new Map(
    accounting.events
      .filter((event): event is typeof event & { id: string } => typeof event.id === "string" && event.id.length > 0)
      .map((event) => [event.id, event]),
  );

  const earnedFates = depositEarnedAeroFatesOf(accounting, accounting.events[0]?.chainId ?? 0);

  return accounting.deposits.map((deposit) => row({
    chainId: accounting.events[0]?.chainId ?? 0,
    walletAddress: accounting.events[0]?.walletAddress ?? "",
    surface: "deposits",
    rowKey: deposit.depositId,
    sourceDomainEventId: deposit.lifecycle[0]?.eventId ?? null,
    coverageStatus: deposit.coverageStatus,
    confidence: deposit.confidence,
    rowJson: {
      ...(function buildDepositRow() {
        const poolState = getPoolState(context, deposit.poolId);
        const poolKind = poolKindFromState({ depositTokenId: deposit.tokenId, poolState });
        const poolLabel = poolLabelFromState({ poolId: deposit.poolId, poolState, context });
        const rangeMetadata = resolveDepositRangeMetadata({ deposit, sourceEventsById, context });
        const token0Metadata = getTokenMetadata(context, poolState?.token0Address);
        const token1Metadata = getTokenMetadata(context, poolState?.token1Address);
        const openedByTransferIn = deposit.lifecycle.some((event) => normalizeDepositLifecycleEventType(event.eventType) === "transfer_in" && !event.migrationSide);
        const lifecycle = depositRowLifecycle(accounting, deposit);
        const collected = (fees: boolean) => deposit.migratedToDepositId ? 0 : Number(sumDecimals(depositMigrationChain(accounting, deposit)
          .map((item) => sumOwnedRewardClaimsUsd({
            accounting,
            ownerStatus: "manual_deposit",
            linkedEntityId: item.depositId,
            fees,
          }))));
        const emissionsUsd = collected(false);
        const feesUsd = collected(true);
        const resolvedRewardsUsd = addUsd(emissionsUsd, feesUsd);
        const depositSummaryStatus = deposit.status === "closed"
          ? "closed"
          : rangeMetadata.isInRange === false
            ? "open_out_of_range"
            : "open_active";
        const openedValueUsd = toNumber(deposit.openedValueUsd);
        const capitalEnteredUsd = toNumber(deposit.capitalInUsd);
        const capitalWithdrawnUsd = toNumber(deposit.capitalOutUsd);
        const investedDays = investedDaysBetween(deposit.openedAt ?? null, deposit.closedAt ?? new Date());
        // Value change needs every capital movement of the position to be evidenced and priced.
        const costIncomplete = depositMigrationChain(accounting, deposit).some((item) => hasUnvaluedCapital(item));
        const evidenced = deposit.coverageStatus === "full" && capitalEnteredUsd > 0 && !deposit.migratedToDepositId
          && !costIncomplete;
        // The successor inherits the opening date, so the capital-days of its sources come with it.
        const chainDays = evidenced
          ? depositMigrationChain(accounting, deposit).map((item) => positionCapitalDays(item, item.closedAt ?? new Date()))
          : [null];
        const capitalDays = chainDays.some((days) => days === null) ? null : chainDays.reduce<number>((sum, days) => sum + days!, 0);
        const averageCapitalUsd = capitalDays !== null && capitalDays > 0 && investedDays ? capitalDays / investedDays : null;
        const realizedPnlUsd = evidenced && deposit.status === "closed" ? capitalWithdrawnUsd - capitalEnteredUsd : 0;
        const exitLifecycle = lifecycle.map((event) => ({
          eventType: normalizeDepositLifecycleEventType(event.eventType, event.migrationSide),
          signedTokenDeltas: buildDepositLifecycleTokenDeltas({ eventId: event.eventId, sourceEventsById, context }),
        }));
        const decomposition = depositDecomposition({
          rewardsUsd: emissionsUsd,
          feesUsd,
          realizedPnlUsd,
          unrealizedPnlUsd: 0,
          netCapitalUsd: capitalEnteredUsd - capitalWithdrawnUsd,
          // For a closed deposit the exit evidences the prices; the net capital left is the loss or gain itself.
          holdUsd: null,
          unattributedReasonCodes: deposit.reasonCodes,
        });
        // Several withdrawals have several exit prices; one price cannot split their sum.
        const singleExit = exitLifecycle.filter((event) => event.eventType === "withdraw").length === 1;
        const exitHoldUsd = evidenced && singleExit && deposit.status === "closed" ? holdValueUsd(exitLifecycle, exitPrices(exitLifecycle)) : null;
        if (exitHoldUsd !== null) {
          decomposition.assetPriceEffectUsd = exitHoldUsd - capitalEnteredUsd;
          decomposition.rebalanceEffectUsd = capitalWithdrawnUsd - exitHoldUsd;
          decomposition.realizedPnlUsd = 0;
        }
        const aeroBreakEvenInputs = depositBreakEvenInputs({
          accounting,
          deposit,
          context,
          chainId: accounting.events[0]?.chainId ?? 0,
          evidenced,
          singleExit,
          exitLifecycle,
          ilUsd: exitHoldUsd === null ? null : decomposition.rebalanceEffectUsd,
          coverageReasonCodes: costIncomplete ? [...new Set([...deposit.reasonCodes, "position_cost_incomplete"])] : deposit.reasonCodes,
        });
        // A migration source keeps none of the rewards, so it has no AERO to follow.
        const claimedAero = aeroBreakEvenInputs.aeroClaimed;
        const earnedAero = deposit.migratedToDepositId || claimedAero === null ? null
          : earnedFates?.get(deposit.depositId)
            ?? (claimedAero === 0 ? NO_EARNED_AERO
              : earnedFates ? { ...NO_EARNED_AERO, unresolvedAero: claimedAero, reasonCodes: [EARNED_AERO_REASONS.arrivalUntracked] } : null);
        const positionBreakEvenInputs = buildPositionBreakEvenInputs({
          chainId: accounting.events[0]?.chainId ?? 0,
          token0Address: poolState?.token0Address ?? null,
          token1Address: poolState?.token1Address ?? null,
          status: deposit.status === "closed" ? "closed" : "open",
          evidenced,
          migrated: Boolean(deposit.migratedFromDepositId || deposit.migratedToDepositId),
          ilReasonCodes: aeroBreakEvenInputs.ilReasonCodes,
          coverageReasonCodes: costIncomplete ? [...new Set([...deposit.reasonCodes, "position_cost_incomplete"])] : deposit.reasonCodes,
          lifecycle: exitLifecycle,
          capitalEnteredUsd: capitalEnteredUsd,
          exitHoldAvailable: exitHoldUsd !== null,
          earnedAero,
          // Rewards travel with the newest deposit of a chain; every counted claim needs its claim-time value.
          rewardsPriced: deposit.migratedToDepositId ? true : accounting.rewards
            .filter((reward) => reward.ownerStatus === "manual_deposit" && reward.affectsTotals && reward.linkedEntityId !== null
              && depositMigrationChain(accounting, deposit).some((item) => item.depositId === reward.linkedEntityId))
            .every((reward) => !reward.priceUnavailable && reward.amountUsd !== null),
        });
        const totalReturnUsd = decomposition.totalReturnUsd;
        // Return is what the deposit paid; its value change is shown apart.
        const totalReturnPct = evidenced ? resolvedRewardsUsd / capitalEnteredUsd : null;
        const estimatedAnnualizedReturnPct = averageCapitalUsd && investedDays
          ? (resolvedRewardsUsd / averageCapitalUsd) * (365 / investedDays)
          : null;

        return {
      depositId: deposit.depositId,
      poolId: deposit.poolId ?? "",
      poolLabel,
      positionLabel: positionLabelFromDeposit({
        depositId: deposit.depositId,
        tokenId: deposit.tokenId,
        poolLabel,
        poolKind,
      }),
      poolKind,
      feeTierBps: poolState?.feeTierBps ?? null,
      tokenId: deposit.tokenId,
      token0Symbol: token0Metadata?.symbol ?? null,
      token1Symbol: token1Metadata?.symbol ?? null,
      status: depositSummaryStatus,
      openedAt: toIso(deposit.openedAt),
      closedAt: toIso(deposit.closedAt),
      openedByTransferIn,
      openedValueUsd,
      currentValueUsd: toNumber(persistedDepositValueUsd(deposit)),
      capitalEnteredUsd,
      capitalWithdrawnUsd,
      averageCapitalUsd,
      totalRewardsUsd: resolvedRewardsUsd,
      realizedPnlUsd,
      unrealizedPnlUsd: 0,
      totalReturnUsd,
      totalReturnPct,
      estimatedAnnualizedReturnPct,
      investedDays,
      isInRange: rangeMetadata.isInRange,
      rangeLowerPrice: rangeMetadata.rangeLowerPrice,
      rangeUpperPrice: rangeMetadata.rangeUpperPrice,
      // Stored on the row so a live value never rebuilds a return on an unknown cost.
      coverageStatus: coverageStatus(costIncomplete && deposit.coverageStatus === "full" ? "partial" : deposit.coverageStatus),
      confidence: confidence(deposit.confidence),
      coverageReasonCodes: costIncomplete ? [...new Set([...deposit.reasonCodes, "position_cost_incomplete"])] : deposit.reasonCodes,
      coveredStartDayUtc: deposit.openedAt?.toISOString().slice(0, 10) ?? null,
      coveredEndDayUtc: (deposit.closedAt ?? deposit.lifecycle.at(-1)?.occurredAt)?.toISOString().slice(0, 10) ?? null,
      tickLower: rangeMetadata.tickLower,
      tickUpper: rangeMetadata.tickUpper,
      token0Address: poolState?.token0Address ?? null,
      token1Address: poolState?.token1Address ?? null,
      decomposition,
      aeroBreakEvenInputs,
      positionBreakEvenInputs,
      lifecycle: lifecycle.map((event, index) => ({
        id: event.eventId ?? `${deposit.depositId}:${index}`,
        sequenceIndex: index,
        eventType: normalizeDepositLifecycleEventType(event.eventType, event.migrationSide),
        occurredAt: event.occurredAt.toISOString(),
        txHash: event.txHash,
        logIndex: index,
        blockNumber: 0,
        usdValue: toNullableNumber(event.valueUsd),
        signedTokenDeltas: buildDepositLifecycleTokenDeltas({
          eventId: event.eventId,
          sourceEventsById,
          context,
        }),
        ...(event.eventType === "lp_migrated" && event.migrationSide !== "source" && event.eventId
          ? heldTokenDeltas(asRecord(sourceEventsById.get(event.eventId)?.metadataJson).carriedQuantities, context)
          : {}),
        priceSource: event.valueUsd ? "event" : "unavailable",
        confidence: confidence(deposit.confidence),
        inferredActionId: event.eventId,
        coverageReasonCodes: event.reasonCodes,
        metadata: { sourceEventType: event.eventType },
      })),
      mellowStrategyCrossLinkId: null,
        };
      })(),
    },
    evidenceJson: {
      tokenId: deposit.tokenId,
      lifecycleEventIds: deposit.lifecycle.map((item) => item.eventId).filter(Boolean),
      reasonCodes: deposit.reasonCodes,
      poolAddress: poolAddressFromPoolId(deposit.poolId),
    },
  }));
}

/**
 * The persisted `Withdraw` logs of a strategy withdrawal. `amount0` is the pool's token0 and `amount1` its
 * token1; a quantity is a number only when that token's decimals are known.
 */
function wrapperWithdrawsOf(value: unknown[], poolTokens: string[] | null, context: EngineV2MaterializationContext): StrategyWrapperWithdraw[] {
  const quantity = (raw: string | null, token: string | undefined) => {
    const amount = token ? formatTokenAmount(raw, getTokenMetadata(context, normalizeAddress(token))?.decimals ?? null, "erc20") : null;
    return amount === null ? null : Number(amount);
  };
  return value.flatMap((item) => {
    const log = asRecord(item);
    const wrapperAddress = normalizeAddress(asString(log.wrapperAddress));
    const amount0Raw = asString(log.amount0Raw);
    const amount1Raw = asString(log.amount1Raw);
    if (!wrapperAddress || amount0Raw === null || amount1Raw === null) return [];
    return [{
      wrapperAddress,
      recipientIsWallet: log.recipientIsWallet === true,
      amount0Raw,
      amount1Raw,
      amount0: quantity(amount0Raw, poolTokens?.[0]),
      amount1: quantity(amount1Raw, poolTokens?.[1]),
    }];
  });
}

/**
 * What spec 021 needs from a strategy exposure's history: its entry and exit baskets from its own deposit and
 * withdrawal transactions, its IL at the withdrawal's prices, and the AERO and other income it owns through
 * `strategy_exposure_id`. Values change only after a re-analysis.
 */
function strategyImpermanentLossInputs(input: {
  strategy: EngineV2AccountingOutput["strategies"][number];
  owned: EngineV2AccountingOutput["rewards"];
  sourceEventsById: Map<string, EngineV2AccountingOutput["events"][number]>;
  context: EngineV2MaterializationContext;
  chainId: number;
  protocol: string;
  open: boolean;
  coverageReasonCodes: string[];
}): StrategyImpermanentLossInputs {
  const { strategy, context } = input;
  const poolState = getPoolState(context, strategy.poolId);
  const poolTokens = poolState?.token0Address && poolState.token1Address ? [poolState.token0Address, poolState.token1Address] : null;
  const lifecycle = strategy.lifecycle.map((event) => {
    const source = event.eventId ? input.sourceEventsById.get(event.eventId) : undefined;
    const evidence = asRecord(source?.evidenceJson);
    return {
      eventType: event.eventType,
      txHash: event.txHash,
      // Absent on a row analyzed before the wrapper's `Withdraw` amounts were persisted (spec 021 D7).
      ...(Array.isArray(evidence.wrapperWithdraws) ? { wrapperWithdraws: wrapperWithdrawsOf(evidence.wrapperWithdraws, poolTokens, context) } : {}),
      movements: movementRecords(evidence.movements).map((movement) => {
        const tokenAddress = normalizeAddress(asString(movement.tokenAddress));
        const assetType = asString(movement.assetType);
        const amount = formatTokenAmount(asString(movement.amountRaw), getTokenMetadata(context, tokenAddress)?.decimals ?? null, assetType);
        return {
          tokenAddress,
          direction: asString(movement.direction),
          assetType,
          amount: amount === null ? null : Number(amount),
          amountRaw: asString(movement.amountRaw),
          valueUsd: toNullableNumber(asString(movement.valueUsdAtEvent)),
        };
      }),
    };
  });
  const baskets = strategyBaskets({
    protocol: input.protocol,
    open: input.open,
    coverageStatus: strategy.coverageStatus,
    coverageReasonCodes: input.coverageReasonCodes,
    shareTokenAddress: strategy.wrapperAddress,
    poolTokenAddresses: poolTokens,
    lifecycle,
    rewardTokensByTx: new Set(input.owned.flatMap((reward) => reward.tokenAddress
      ? [`${reward.txHash.toLowerCase()}:${reward.tokenAddress.toLowerCase()}`]
      : [])),
    exitRewardTokenAddresses: aeroTokenAddresses(input.chainId),
  });
  const counted = input.owned.filter((reward) => reward.affectsTotals);
  const rewardsPriced = counted.every((reward) => !reward.priceUnavailable && reward.amountUsd !== null);
  return {
    ...baskets,
    ...ownedRewardBreakEvenInputs({ owned: counted, context, chainId: input.chainId }),
    rewardsUsd: rewardsPriced ? Number(sumDecimals(counted.map((reward) => reward.amountUsd))) : null,
    coverageStatus: strategy.coverageStatus,
  };
}

export function materializeStrategyRows(
  accounting: EngineV2AccountingOutput,
  context: EngineV2MaterializationContext = defaultMaterializationContext(),
): EngineV2ReadModelRowInput[] {
  const sourceEventsById = new Map(
    accounting.events
      .filter((event): event is typeof event & { id: string } => typeof event.id === "string" && event.id.length > 0)
      .map((event) => [event.id, event]),
  );

  return accounting.strategies.map((strategy) => row({
    chainId: accounting.events[0]?.chainId ?? 0,
    walletAddress: accounting.events[0]?.walletAddress ?? "",
    surface: "strategies",
    rowKey: strategy.strategyExposureId,
    sourceDomainEventId: strategy.lifecycle[0]?.eventId ?? null,
    coverageStatus: strategy.coverageStatus,
    confidence: strategy.confidence,
    rowJson: {
      ...(function buildStrategyRow() {
        const poolLabel = resolvedPoolLabel(strategy.poolId, context);
        const shareMetadata = getTokenMetadata(context, strategy.wrapperAddress);
        const strategyRewards = accounting.rewards
          .filter((reward) => reward.ownerStatus === "strategy" && reward.linkedEntityId === strategy.strategyExposureId)
          .sort((left, right) => left.occurredAt.getTime() - right.occurredAt.getTime());
        const shareCost = strategyShareCost(strategy, context);
        const depositedValueUsd = Number(sumDecimals([strategy.depositedValueUsd, ...shareCost.arrivals.values()]));
        const withdrawnValueUsd = toNumber(strategy.withdrawnValueUsd);
        // The reward ledger is the only source: an exit pays emissions without a claim event.
        const totalRewardsUsd = Number(sumDecimals(strategyRewards.filter((reward) => reward.affectsTotals).map((reward) => reward.amountUsd)));
        const strategyIsActive = isActiveStrategyExposure(strategy);
        const closeValueUsd = strategyIsActive ? null : withdrawnValueUsd;
        // A closed exposure's value already is what was withdrawn.
        const withdrawnWhileActiveUsd = strategyIsActive ? withdrawnValueUsd : 0;
        const currentEstimatedValueUsd = strategyIsActive
          ? strategyCurrentEstimatedValueUsd(strategy, context)
          : closeValueUsd;
        const displayValueUsd = strategyIsActive ? currentEstimatedValueUsd : closeValueUsd;
        const shareCostUnknown = shareCost.unknown;
        const costReason = shareCost.unknown ? SHARE_COST_UNKNOWN_REASON : shareCost.estimated ? SHARE_COST_ESTIMATED_REASON : null;
        const reasonCodes = costReason ? [...new Set([...strategy.reasonCodes, costReason])] : strategy.reasonCodes;
        // Without the cost of every share, what came out cannot be told apart from profit.
        // Value change only: rewards are reported on their own.
        const totalReturnUsd = !shareCostUnknown && displayValueUsd !== null
          ? displayValueUsd + withdrawnWhileActiveUsd - depositedValueUsd
          : null;
        const totalReturnPct = totalReturnUsd !== null && depositedValueUsd > 0
          ? totalReturnUsd / depositedValueUsd
          : null;
        const firstStrategyActivityAt = strategy.lifecycle
          .map((event) => event.occurredAt)
          .filter((value): value is Date => value instanceof Date && Number.isFinite(value.getTime()))
          .sort((left, right) => left.getTime() - right.getTime())[0] ?? null;
        const lastStrategyActivityAt = strategy.lifecycle
          .map((event) => event.occurredAt)
          .filter((value): value is Date => value instanceof Date && Number.isFinite(value.getTime()))
          .sort((left, right) => right.getTime() - left.getTime())[0] ?? null;
        const investedDays = investedDaysBetween(firstStrategyActivityAt, strategyIsActive ? new Date() : lastStrategyActivityAt);
        const estimatedAnnualizedReturnPct = !shareCostUnknown && depositedValueUsd > 0 && investedDays
          ? (totalRewardsUsd / depositedValueUsd) * (365 / investedDays)
          : null;
        const rewards = strategyRewards.map((reward) => {
          const sourceMetadata = reward.sourceDomainEventId
            ? asRecord(sourceEventsById.get(reward.sourceDomainEventId)?.metadataJson)
            : {};
        const tokenMetadata = getTokenMetadata(context, reward.tokenAddress);
        const tokenDecimals = tokenMetadata?.decimals ?? null;
        const amountFormatted = formatTokenAmount(reward.amountRaw, tokenDecimals, "erc20");
        const resolutionStatus = reward.linkedEntityId && reward.tokenAddress && reward.amountRaw
          ? "resolved"
            : "unresolved";
          return {
            id: reward.rewardId,
            tokenSymbol: tokenMetadata?.symbol
              ?? asString(sourceMetadata.tokenSymbol)
              ?? asString(sourceMetadata.rewardTokenSymbol)
              ?? null,
            tokenAddress: reward.tokenAddress,
            amountRaw: reward.amountRaw,
            tokenDecimals,
            amountFormatted,
            amountUsd: toNullableNumber(reward.amountUsd),
            claimedAt: toIso(reward.occurredAt),
            txHash: reward.txHash,
            resolutionStatus,
            coverageReasonCodes: reward.reasonCodes,
          };
        });
        const strategyLabel = strategyDisplayLabel({ strategy, context, poolLabel });
        const impermanentLossInputs = strategyImpermanentLossInputs({
          strategy,
          owned: strategyRewards,
          sourceEventsById,
          context,
          chainId: accounting.events[0]?.chainId ?? 0,
          protocol: "mellow",
          open: strategyIsActive,
          coverageReasonCodes: reasonCodes,
        });

        return {
      id: strategy.strategyExposureId,
      strategyId: strategy.strategyId ?? strategy.strategyExposureId,
      strategyExposureId: strategy.strategyExposureId,
      strategyLabel,
      protocol: "mellow",
      primaryPoolId: strategy.poolId,
      poolLabel,
      poolMappingStatus: strategy.poolId ? "confirmed" : "unknown",
      status: strategyIsActive ? "active" : "closed",
      currentEstimatedValueUsd,
      closeValueUsd,
      displayValueUsd,
      depositedValueUsd,
      withdrawnValueUsd,
      currentSharesRaw: strategy.currentSharesRaw,
      shareSymbol: shareMetadata?.symbol ?? null,
      totalRewardsUsd,
      realizedPnlUsd: null,
      unrealizedPnlUsd: null,
      totalReturnUsd,
      totalReturnPct,
      estimatedAnnualizedReturnPct,
      investedDays,
      coverageStatus: coverageStatus(strategy.coverageStatus),
      confidence: confidence(strategy.confidence),
      coverageReasonCodes: reasonCodes,
      impermanentLossInputs,
      wrapperAddress: strategy.wrapperAddress,
      stakingRewardsAddress: null,
      externalStrategyPositionReference: null,
      externalStrategyPositionReferenceStatus: "unresolved",
      sharesReceivedRaw: strategy.sharesReceivedRaw,
      sharesRedeemedRaw: strategy.sharesRedeemedRaw,
      resolvedRewardCount: rewards.filter((reward) => reward.resolutionStatus === "resolved").length,
      unresolvedRewardCount: rewards.filter((reward) => reward.resolutionStatus === "unresolved").length,
      history: buildStrategyHistory({
        lifecycle: strategy.lifecycle,
        rewards: strategyRewards,
        fallbackEstimatedValueUsd: currentEstimatedValueUsd,
      }),
      rewards,
      lifecycle: strategy.lifecycle.map((event, index) => ({
        id: event.eventId ?? `${strategy.strategyExposureId}:${index}`,
        sequenceIndex: index,
        eventType: normalizeStrategyLifecycleEventType(event.eventType),
        occurredAt: event.occurredAt.toISOString(),
        txHash: event.txHash,
        logIndex: null,
        blockNumber: null,
        usdValue: (event.eventId && event.eventType === "strategy_share_transfer_in" ? shareCost.arrivals.get(event.eventId) : undefined)
          ?? toNullableNumber(event.valueUsd),
        shareDeltaRaw: event.eventId
          ? asString(asRecord(sourceEventsById.get(event.eventId)?.metadataJson).shareDeltaRaw)
            ?? asString(asRecord(sourceEventsById.get(event.eventId)?.metadataJson).sharesRaw)
          : null,
        tokenDeltas: buildStrategyLifecycleTokenDeltas({
          eventId: event.eventId,
          sourceEventsById,
          context,
        }),
        ...(event.eventId && (event.eventType === "strategy_share_transfer_in" || event.eventType === "strategy_share_redeem_transfer")
          ? heldTokenDeltas(context.shareContentsByEventId?.get(shareContentsKey(event.eventId, strategy.wrapperAddress?.toLowerCase() ?? "", event.eventType)), context)
          : {}),
        priceSource: event.valueUsd ? "alchemyHistorical" : "unavailable",
        confidence: confidence(strategy.confidence),
        coverageStatus: coverageStatus(strategy.coverageStatus),
        coverageReasonCodes: reasonCodes,
        metadata: {
          sourceEventType: event.eventType,
          wrapperAddress: strategy.wrapperAddress,
          poolId: strategy.poolId,
        },
      })),
      coverageNote: {
        status: coverageStatus(strategy.coverageStatus),
        titleKey: `strategies:coverageNote.${coverageStatus(strategy.coverageStatus)}.title`,
        bodyKey: `strategies:coverageNote.${coverageStatus(strategy.coverageStatus)}.body`,
        reasonCodes,
      },
        };
      })(),
    },
    evidenceJson: {
      strategyExposureId: strategy.strategyExposureId,
      lifecycleEventIds: strategy.lifecycle.map((item) => item.eventId).filter(Boolean),
      reasonCodes: strategy.reasonCodes,
    },
  }));
}

export function materializePoolRows(
  accounting: EngineV2AccountingOutput,
  context: EngineV2MaterializationContext = defaultMaterializationContext(),
): EngineV2ReadModelRowInput[] {
  const sourceEventsById = new Map(
    accounting.events
      .filter((event): event is typeof event & { id: string } => typeof event.id === "string" && event.id.length > 0)
      .map((event) => [event.id, event]),
  );

  return accounting.pools
    .filter((pool) => hasPoolProjectionEvidence({ poolId: pool.poolId, accounting, context }))
    .map((pool) => row({
    chainId: accounting.events[0]?.chainId ?? 0,
    walletAddress: accounting.events[0]?.walletAddress ?? "",
    surface: "pools",
    rowKey: pool.poolId,
    sourceDomainEventId: null,
    coverageStatus: pool.coverageStatus,
    confidence: pool.coverageStatus === "full" ? "high" : "medium",
    rowJson: {
      ...(function buildPoolRow() {
        const poolState = getPoolState(context, pool.poolId);
        const token0Metadata = getTokenMetadata(context, poolState?.token0Address);
        const token1Metadata = getTokenMetadata(context, poolState?.token1Address);
        const tokenSymbols = [token0Metadata?.symbol, token1Metadata?.symbol].filter((symbol): symbol is string => Boolean(symbol));
        const label = poolLabelFromState({ poolId: pool.poolId, poolState, context });
        const historyPoints = buildPoolHistoryPoints({ poolId: pool.poolId, accounting, context });
        const timelineItems = buildPoolTimelineItems({ poolId: pool.poolId, accounting, context });
        const linkedDepositEvents = accounting.deposits
          .filter((deposit) => deposit.poolId === pool.poolId)
          .flatMap((deposit) => deposit.lifecycle.map((event) => event.occurredAt));
        const linkedStrategyEvents = accounting.strategies
          .filter((strategy) => strategy.poolId === pool.poolId)
          .flatMap((strategy) => strategy.lifecycle.map((event) => event.occurredAt));
        const linkedRewardEvents = accounting.rewards
          .filter((reward) => resolveRewardPoolContext({ reward, accounting, context }).poolId === pool.poolId)
          .map((reward) => reward.occurredAt);
        const activityDates = [...linkedDepositEvents, ...linkedStrategyEvents, ...linkedRewardEvents]
          .filter((value): value is Date => value instanceof Date && Number.isFinite(value.getTime()))
          .sort((left, right) => left.getTime() - right.getTime());
        const manualDeposits = accounting.deposits
          .filter((deposit) => deposit.poolId === pool.poolId)
          .map((deposit) => {
            const rangeMetadata = resolveDepositRangeMetadata({ deposit, sourceEventsById, context });
            return {
              depositId: deposit.depositId,
              tokenId: deposit.tokenId,
              status: deriveDepositPoolPositionStatus(deposit),
              coverageStatus: coverageStatus(deposit.coverageStatus),
              tickLower: rangeMetadata.tickLower,
              tickUpper: rangeMetadata.tickUpper,
              rangeLowerPrice: rangeMetadata.rangeLowerPrice,
              rangeUpperPrice: rangeMetadata.rangeUpperPrice,
              rangeQuoteTokenSymbol: rangeMetadata.rangeQuoteTokenSymbol ?? token1Metadata?.symbol ?? null,
              rangeDisplayFractionDigits: rangeMetadata.rangeDisplayFractionDigits,
              isInRange: rangeMetadata.isInRange,
              valueUsd: toNullableNumber(persistedDepositValueUsd(deposit)),
              // What was put in, to price "had it been held" at the live read (IL).
              holdLifecycle: openHoldLifecycle(deposit, sourceEventsById, context),
              tokens: tokenSymbols.map((symbol) => ({ symbol, amount: null })),
              annualizedReturnPct: null,
            };
          });
        const currentManualDeposits = manualDeposits.filter((deposit) => deposit.status !== "closed");
        const currentManualValueUsd = Number(sumDecimals(currentManualDeposits.map((deposit) => deposit.valueUsd)));
        const poolStrategies = accounting.strategies.filter((strategy) => strategy.poolId === pool.poolId);
        const activePoolStrategies = poolStrategies.filter((strategy) => isActiveStrategyExposure(strategy));
        const automatedStrategies = activePoolStrategies
          .map((strategy) => {
            const poolLabel = resolvedPoolLabel(strategy.poolId, context);
            return {
              exposureId: strategy.strategyExposureId,
              strategyId: strategy.strategyId ?? strategy.strategyExposureId,
              strategyLabel: strategyDisplayLabel({ strategy, context, poolLabel }),
              coverageStatus: coverageStatus(strategy.coverageStatus),
              valueUsd: strategyCurrentEstimatedValueUsd(strategy, context),
              externalStrategyPositionReference: null,
              externalStrategyPositionReferenceStatus: null,
              tokens: tokenSymbols.map((symbol) => ({ symbol, amount: null })),
              annualizedReturnPct: null,
            };
          });
        const linkedStrategyLabels = automatedStrategies.map((strategy) => strategy.strategyLabel);
        const currentStrategyValueUsd = Number(sumDecimals(automatedStrategies.map((strategy) => strategy.valueUsd)));
        const currentResiduals = accounting.residualInventory.filter((residual) => residual.poolId === pool.poolId);
        const currentResidualValueUsd = Number(sumDecimals(currentResiduals.map((residual) => residual.valueUsdAtEvent)));
        const currentAttributedValueUsd = addUsd(currentManualValueUsd, currentStrategyValueUsd);
        const capitalEnteredUsd = Number(sumDecimals([
          // The same capital Deposits and Strategies report: increases and costed share arrivals included.
          ...accounting.deposits.filter((deposit) => deposit.poolId === pool.poolId).map((deposit) => deposit.capitalInUsd),
          ...poolStrategies.flatMap((strategy) => [strategy.depositedValueUsd, ...strategyShareCost(strategy, context).arrivals.values()]),
        ]));
        const capitalWithdrawnUsd = Number(sumDecimals([
          ...accounting.deposits.filter((deposit) => deposit.poolId === pool.poolId).map((deposit) => deposit.capitalOutUsd),
          ...poolStrategies.map((strategy) => strategy.withdrawnValueUsd),
        ]));
        const capitalInvestedUsd = Math.max(capitalEnteredUsd - capitalWithdrawnUsd, 0);
        const hasCurrentExposure = currentManualDeposits.length > 0 || activePoolStrategies.length > 0;
        const isInRange = poolPositionInRange({ manualDeposits: currentManualDeposits, automatedStrategies: [] });
        const totalRewardsUsd = toNumber(pool.rewardValueUsd);
        const transferredShares = withTransferredPoolShares(
          accounting.deposits.filter((deposit) => deposit.poolId === pool.poolId),
          accounting,
          context,
        );
        const poolCapital = transferredShares.unknown ? null : poolCapitalDays(
          transferredShares.deposits,
          poolStrategies,
          new Date(),
          context,
        );
        const capitalDays = poolCapital?.capitalDays ?? null;
        const fundedDays = poolCapital?.fundedDays ?? 0;
        // Only days with capital count; without capital intervals the duration is unknown.
        const investedDays = fundedDays > 0 ? Math.max(Math.ceil(fundedDays), 1) : null;
        // A pool is only as evidenced as its deposits.
        const depositsEvidenced = accounting.deposits
          .filter((deposit) => deposit.poolId === pool.poolId && !deposit.migratedToDepositId)
          .every((deposit) => deposit.coverageStatus === "full");
        const shareCostsKnown = poolStrategies.every((strategy) => !strategyShareCost(strategy, context).unknown);
        const hasCapitalBasis = pool.coverageStatus === "full" && depositsEvidenced && shareCostsKnown
          && capitalDays !== null && capitalDays > 0;
        // User rule: a closed pool whose only gap, its own or a deposit's, is unresolved evidence is estimated, when
        // every position shows its capital coming in and going out with a value.
        const poolDeposits = transferredShares.deposits;
        const onlyUnresolved = (codes: string[]) => codes.every((code) =>
          code === "missing_explicit_evidence" || code === SHARE_COST_ESTIMATED_REASON);
        const estimatedReturn = !hasCapitalBasis
          && !hasCurrentExposure
          && [...pool.reasonCodes, ...poolDeposits.flatMap((deposit) => deposit.reasonCodes)].length > 0
          && onlyUnresolved(pool.reasonCodes)
          && poolDeposits.every((deposit) => onlyUnresolved(deposit.reasonCodes) && startsWithEntry(deposit))
          && poolStrategies.every((strategy) => startsWithEntry(strategy, strategyShareCost(strategy, context).arrivals))
          && capitalDays !== null && capitalDays > 0;
        const averageCapitalUsd = capitalDays !== null && capitalDays > 0 && fundedDays > 0 ? capitalDays / fundedDays : null;
        // Transferred shares are costed by estimate, whatever the pool coverage says.
        const markedEstimated = estimatedReturn
          || (hasCapitalBasis && (transferredShares.estimated
            || poolStrategies.some((strategy) => strategyShareCost(strategy, context).estimated)));
        const annualizable = fundedDays >= MINIMUM_ANNUALIZED_DAYS && (hasCapitalBasis || estimatedReturn);
        // Plan F3: return over the time-weighted average capital of the period.
        const totalReturnPct = (hasCapitalBasis || estimatedReturn) && averageCapitalUsd
          ? (totalRewardsUsd / averageCapitalUsd) * 100
          : null;
        const annualizedReturnPct = annualizable && capitalDays ? (totalRewardsUsd / capitalDays) * 365 * 100 : null;
        const exposureMix = currentManualValueUsd > 0 && currentStrategyValueUsd > 0
          ? "mixed"
          : currentStrategyValueUsd > 0
            ? "automated"
            : currentManualValueUsd > 0
              ? "manual"
              : currentResidualValueUsd > 0
                ? "residual_only"
                : "unknown";

        return {
      poolId: pool.poolId,
      label,
      poolAddress: poolState?.poolAddress ?? pool.poolId.split(":").at(-1) ?? pool.poolId,
      tokenSymbols,
      feeTierLabel: formatFeeTierLabel(poolState?.tickSpacing),
      poolType: poolState?.tickSpacing !== null && poolState?.tickSpacing !== undefined ? "cl" : poolState?.poolType ?? null,
      protocolFamily: poolProtocolFamily(poolState?.factoryAddress),
      status: derivePoolStatus({ hasCurrentExposure, isInRange }),
      exposureMix,
      currentAttributedValueUsd,
      capitalInvestedUsd,
      capitalEnteredUsd,
      capitalWithdrawnUsd,
      realizedPnlUsd: null,
      unrealizedPnlUsd: null,
      // A closed pool's value change is evidenced here; an open one needs the live read.
      valueChangeUsd: hasCapitalBasis && !hasCurrentExposure ? capitalWithdrawnUsd - capitalEnteredUsd : null,
      valueChangeBasisKnown: hasCapitalBasis,
      totalRewardsUsd,
      investedDays,
      totalReturnPct,
      annualizedReturnPct,
      capitalDaysUsd: hasCapitalBasis && annualizable ? capitalDays : null,
      averageCapitalUsd,
      isInRange,
      coverageStatus: coverageStatus(pool.coverageStatus),
      coverageReasonCodes: markedEstimated ? [...pool.reasonCodes, POOL_RETURN_ESTIMATED_REASON] : pool.reasonCodes,
      latestActivityAt: toIso(activityDates.at(-1) ?? null),
      strategyLabels: linkedStrategyLabels,
      metricsEstimated: true,
      coveredStartDayUtc: activityDates[0]?.toISOString().slice(0, 10) ?? null,
      coveredEndDayUtc: activityDates.at(-1)?.toISOString().slice(0, 10) ?? null,
      currentManualValueUsd,
      currentStrategyValueUsd,
      currentResidualValueUsd,
      residualTokens: poolResidualTokens(currentResiduals, context),
      // Its place in the order each token is spent, so a live balance can spend it for display.
      idleLots: (accounting.idleLots ?? []).filter((lot) => lot.poolId === pool.poolId).map((lot) => {
        const metadata = getTokenMetadata(context, lot.tokenAddress);
        return { ...lot, symbol: metadata?.symbol ?? null, decimals: metadata?.decimals ?? null };
      }),
      history: { points: historyPoints },
      timeline: { items: timelineItems },
      positions: {
        manualDeposits,
        automatedStrategies,
      },
        };
      })(),
    },
    evidenceJson: {
      poolId: pool.poolId,
      reasonCodes: pool.reasonCodes,
      explicitLinksOnly: true,
    },
  }));
}

export function materializeRewardRows(
  accounting: EngineV2AccountingOutput,
  context: EngineV2MaterializationContext = defaultMaterializationContext(),
): EngineV2ReadModelRowInput[] {
  const sourceEventsById = new Map(
    accounting.events
      .filter((event): event is typeof event & { id: string } => typeof event.id === "string" && event.id.length > 0)
      .map((event) => [event.id, event]),
  );

  return accounting.rewards.map((reward) => row({
    chainId: accounting.events[0]?.chainId ?? 0,
    walletAddress: accounting.events[0]?.walletAddress ?? "",
    surface: "rewards",
    rowKey: reward.rewardId,
    sourceDomainEventId: null,
    coverageStatus: reward.coverageStatus,
    confidence: reward.confidence,
    rowJson: {
      ...(function buildRewardRow() {
        const sourceMetadata = reward.sourceDomainEventId
          ? asRecord(sourceEventsById.get(reward.sourceDomainEventId)?.metadataJson)
          : {};
        const tokenMetadata = getTokenMetadata(context, reward.tokenAddress);
        const tokenDecimals = tokenMetadata?.decimals ?? null;
        const tokenAmountFormatted = formatTokenAmount(reward.amountRaw, tokenDecimals, "erc20");
        const rewardPool = resolveRewardPoolContext({ reward, accounting, context });
        const tokenSymbol = tokenMetadata?.symbol
          ?? asString(sourceMetadata.tokenSymbol)
          ?? asString(sourceMetadata.rewardTokenSymbol)
          ?? asString(sourceMetadata.symbol)
          ?? (reward.tokenAddress ? `${reward.tokenAddress.slice(0, 6)}...${reward.tokenAddress.slice(-4)}` : null);
        const poolLabel = asString(sourceMetadata.poolLabel)
          ?? rewardPool.poolLabel;
        const entityLabel = reward.ownerStatus === "manual_deposit"
          ? shortId(reward.linkedEntityId, "Dep")
          : reward.ownerStatus === "strategy"
            ? shortId(reward.linkedEntityId, "Strat")
            : reward.ownerStatus === "governance"
              ? shortId(reward.rewardId, "Gov")
              : null;

        return {
      rewardEventId: reward.rewardId,
      occurredAt: reward.occurredAt.toISOString(),
      token: {
        address: reward.tokenAddress,
        symbol: tokenSymbol,
        iconUrl: asString(sourceMetadata.tokenIconUrl),
        decimals: tokenDecimals,
      },
      tokenAmount: tokenAmountFormatted ?? reward.amountRaw,
      tokenAmountRaw: reward.amountRaw,
      tokenAmountFormatted,
      tokenDecimals,
      usdValueAtClaim: reward.amountUsd,
      owner: {
        status: reward.ownerStatus,
        labelKey: `rewards:sources.${reward.ownerStatus === "manual_deposit" ? "manualDeposit" : reward.ownerStatus}`,
        entityId: reward.linkedEntityId,
        entityLabel,
        route: reward.ownerStatus === "governance" ? `/governance?chainId=${accounting.events[0]?.chainId ?? 0}&kind=reward&selected=${reward.rewardId}` : null,
      },
      sourceSurface: reward.ownerStatus,
      poolContribution: {
        status: rewardPool.poolContributionStatus,
        poolId: rewardPool.poolId,
        poolLabel,
        route: rewardPool.poolId ? `/pools/${rewardPool.poolId}` : null,
        countingRule: rewardPool.countingRule,
      },
      rewardType: reward.rewardType,
      coverageState: reward.coverageStatus === "unsupported" ? "unavailable" : reward.coverageStatus,
      confidence: reward.confidence === "unknown" ? "none" : reward.confidence,
      confidenceDots: confidenceDots(reward.confidence),
      resolutionReasonCodes: reward.reasonCodes,
      txHash: reward.txHash,
      externalTxUrl: externalTxUrl(accounting.events[0]?.chainId ?? 0, reward.txHash),
        };
      })(),
    },
    evidenceJson: {
      rewardId: reward.rewardId,
      affectsTotals: reward.affectsTotals,
      poolContribution: resolveRewardPoolContext({ reward, accounting, context }).poolContributionStatus,
      reasonCodes: reward.reasonCodes,
    },
  }));
}

export function materializeGovernanceRows(
  accounting: EngineV2AccountingOutput,
  context: EngineV2MaterializationContext = defaultMaterializationContext(),
): EngineV2ReadModelRowInput[] {
  const wallet = accounting.events[0]?.walletAddress ?? "";
  const chainId = accounting.events[0]?.chainId ?? 0;
  const sourceEventsById = new Map(
    accounting.events
      .filter((event): event is typeof event & { id: string } => typeof event.id === "string" && event.id.length > 0)
      .map((event) => [event.id, event]),
  );
  const governanceRewards = accounting.rewards.filter((reward) => reward.ownerStatus === "governance");
  const locksWithEscrow = accounting.governance.locks.map((lock) => ({
    lockKey: lock.lockKey,
    tokenId: lock.tokenId,
    votingEscrowAddress: lock.votingEscrowAddress ?? votingEscrowFromLockKey(lock.lockKey),
  }));
  const governanceEventsByLockKey = accounting.governance.events.reduce<Map<string, typeof accounting.governance.events>>((acc, event) => {
    if (!event.tokenId) return acc;
    const candidates = locksWithEscrow.filter((lock) => lock.tokenId === event.tokenId);
    const match = matchLockByEscrow(candidates, event.votingEscrowAddress).lock;
    if (!match) return acc;
    acc.set(match.lockKey, [...(acc.get(match.lockKey) ?? []), event].sort((left, right) => left.occurredAt.getTime() - right.occurredAt.getTime()));
    return acc;
  }, new Map());
  // A migrated lock continues the history of the lock it came from.
  const lockLifecycle = (lock: EngineV2AccountingOutput["governance"]["locks"][number]) => {
    const seen = new Set<string>();
    const events: typeof accounting.governance.events = [];
    let key: string | null = lock.lockKey;
    while (key && !seen.has(key)) {
      seen.add(key);
      events.push(...(governanceEventsByLockKey.get(key) ?? []));
      key = accounting.governance.locks.find((item) => item.lockKey === key)?.migratedFromLockKey ?? null;
    }
    return events.sort((left, right) => left.occurredAt.getTime() - right.occurredAt.getTime());
  };
  const governanceEpochByEventId = new Map<string, typeof accounting.governance.epochs[number]>();
  for (const epoch of accounting.governance.epochs) {
    for (const eventId of epoch.events) {
      governanceEpochByEventId.set(eventId, epoch);
    }
  }

  const lockRows = accounting.governance.locks.map((lock) => {
    const persistedLock = getGovernanceLockContext({
      context,
      lockKey: lock.lockKey,
      tokenId: lock.tokenId,
      votingEscrowAddress: lock.votingEscrowAddress,
    });
    return row({
    chainId,
    walletAddress: wallet,
    surface: "governance",
    rowKey: `lock:${lock.lockKey}`,
    sourceDomainEventId: null,
    coverageStatus: lock.coverageStatus,
    confidence: lock.confidence,
    rowJson: {
      ...(function buildLockRow() {
        const lifecycleEvents = lockLifecycle(lock);
        const lifecycleSources = lifecycleEvents.map((event) => ({
          event,
          sourceMetadata: event.eventId ? asRecord(sourceEventsById.get(event.eventId)?.metadataJson) : {},
        }));
        const createdAt = lifecycleEvents[0]?.occurredAt ?? null;
        const expiresAt = [...lifecycleEvents]
          .reverse()
          .find((event) => event.lockEnd instanceof Date)?.lockEnd ?? null;
        const latestAmount = governanceExplicitValue(
          [persistedLock?.metadataJson ?? {}],
          ["lockedAeroAmount", "currentLockedAeroAmount"],
        ) ?? [...lifecycleEvents]
          .reverse()
          .find((event) => event.amountRaw
            && !event.eventType.includes("claim")
            && !event.eventType.includes("fee")
            && !event.eventType.includes("bribe")
            && !event.eventType.includes("rebase")
            && !event.eventType.includes("vote")
            && !event.eventType.includes("poke")
            // An increase or a merge carries what was added, not what the lock holds.
            && !event.eventType.includes("increase")
            && !event.eventType.includes("sent")
            && !event.eventType.includes("merge"))
          ?.amountRaw ?? null;
        const lockedAeroValueUsd = governanceExplicitValue(
          [
            persistedLock?.metadataJson ?? {},
            ...lifecycleSources.map((item) => item.sourceMetadata).reverse(),
          ],
          ["lockedAeroValueUsd", "currentLockedAeroValueUsd"],
        );
        const veAeroExposure = governanceExplicitValue(
          [
            persistedLock?.metadataJson ?? {},
            ...lifecycleSources.map((item) => item.sourceMetadata).reverse(),
          ],
          ["veAeroExposure", "currentVeAeroExposure"],
        );
        const status = persistedLock?.status === "withdrawn" || lock.status === "withdrawn"
          ? "withdrawn"
          : persistedLock?.status === "deposited_managed" || lock.status === "deposited_managed"
            ? "partial"
            : expiresAt && expiresAt.getTime() < Date.now()
              ? "expired"
              : "active";
        const lockKind = deriveGovernanceLockKind({
          status: persistedLock?.status ?? lock.status,
          originKind: persistedLock?.originKind ?? lock.originKind,
          managedTokenId: lock.managedTokenId,
          provenance: asString(persistedLock?.metadataJson?.provenance),
          explicitKind: asString(persistedLock?.metadataJson?.lockKind),
        });
        const lockReasonCodes = Array.from(new Set([
          ...lock.reasonCodes,
          ...(persistedLock?.reasonCodes ?? []),
          ...(lockedAeroValueUsd === null && veAeroExposure === null && status !== "withdrawn" ? ["missingGovernanceCurrentState"] : []),
        ]));

        const successor = accounting.governance.locks.find((item) => item.migratedFromLockKey === lock.lockKey);
        const relayAddresses = Array.from(new Set(lifecycleSources
          .filter((item) => normalizeGovernanceEventType(item.event.eventType) === "relay_joined")
          .flatMap((item) => asString(item.sourceMetadata.relayAddress)?.toLowerCase() ?? [])));

        return {
      kind: "lock",
      lockPanel: {
        lockExposureId: persistedLock?.lockKey ?? lock.lockKey,
        supersededByLockExposureId: successor?.lockKey ?? null,
        relayAddresses,
        lockId: lock.tokenId,
        lockKind,
        status,
        createdAt: toIso(createdAt),
        expiresAt: toIso(expiresAt),
        managedTokenId: lock.managedTokenId,
        lockedAeroAmount: aeroUnits(latestAmount),
        lockedAeroValueUsd,
        veAeroExposure,
        coverageState: governanceCoverageStatus(lock.coverageStatus),
        confidence: governanceConfidence(lock.confidence),
        reasonCodes: lockReasonCodes,
        lifecycle: lifecycleEvents.map((event, index) => ({
          eventId: event.eventId ?? `${lock.lockKey}:${event.txHash}`,
          eventType: normalizeGovernanceEventType(event.eventType),
          occurredAt: event.occurredAt.toISOString(),
          txHash: event.txHash,
          // Claims are paid in other tokens: only amounts of AERO are a change of the lock.
          amountDelta: /claim|bribe|fee/.test(event.eventType) && !event.eventType.includes("rebase")
            ? null
            : aeroUnits(event.amountRaw),
          durationDeltaDays: governanceDurationDeltaDays({
            currentLockEnd: event.lockEnd,
            // Votes and claims between two lock changes carry no end date.
            previousLockEnd: lifecycleEvents.slice(0, index).findLast((earlier) => earlier.lockEnd)?.lockEnd ?? null,
            occurredAt: event.occurredAt,
          }),
          coverageState: governanceCoverageStatus(event.coverageStatus),
          confidence: governanceConfidence(event.confidence),
        })),
      },
        };
      })(),
    },
    evidenceJson: {
      tokenId: lock.tokenId,
      managedTokenId: lock.managedTokenId,
      reasonCodes: Array.from(new Set([...lock.reasonCodes, ...(persistedLock?.reasonCodes ?? [])])),
    },
  });
  });
  const eventRows = accounting.governance.events.map((event) => row({
    chainId,
    walletAddress: wallet,
    surface: "governance",
    rowKey: `event:${event.eventId ?? event.txHash}`,
    sourceDomainEventId: event.eventId ?? null,
    coverageStatus: event.coverageStatus,
    confidence: event.confidence,
    rowJson: {
      ...(function buildEventRow() {
        const sourceMetadata = event.eventId ? asRecord(sourceEventsById.get(event.eventId)?.metadataJson) : {};
        const classification = asRecord(sourceMetadata.governanceClassification);
        const poolId = asString(sourceMetadata.poolId);
        const poolLabel = asString(sourceMetadata.poolLabel) ?? resolvedPoolLabel(poolId, context);
        const epochId = asString(sourceMetadata.epochId) ?? (event.eventId ? governanceEpochByEventId.get(event.eventId)?.epochId : null) ?? null;
        return {
      kind: "event",
      event: {
        governanceEventId: event.eventId ?? event.txHash,
        txHash: event.txHash,
        logIndex: 0,
        eventType: normalizeGovernanceEventType(event.eventType),
        occurredAt: event.occurredAt.toISOString(),
        protocolSurface: asString(classification.protocolSurface) ?? normalizeGovernanceProtocolSurface(event.eventType),
        coverageState: governanceCoverageStatus(event.coverageStatus),
        confidence: governanceConfidence(event.confidence),
        reasonCodes: event.reasonCodes,
        evidenceRefs: asObjectArray(sourceMetadata.evidenceRefs).concat(asObjectArray(sourceMetadata.sourceEvidenceRefs)),
        metadata: {
          tokenId: event.tokenId,
          epochId,
          poolId,
          poolLabel,
          tokenMovements: buildGovernanceEventTokenMovements({
            eventId: event.eventId,
            sourceEventsById,
            context,
          }),
          valueUsd: asString(sourceMetadata.valueUsd) ?? asString(sourceMetadata.valueUsdAtEvent),
          governanceClassification: {
            protocolSurface: asString(classification.protocolSurface) ?? normalizeGovernanceProtocolSurface(event.eventType),
            evidenceBasis: asObjectArray(classification.evidenceBasis).length > 0
              ? asObjectArray(classification.evidenceBasis)
              : [],
            reasonCodes: asObjectArray(classification.reasonCodes).length > 0
              ? asObjectArray(classification.reasonCodes)
              : event.reasonCodes,
          },
          sourceEvidenceRefs: asObjectArray(sourceMetadata.sourceEvidenceRefs),
        },
      },
        };
      })(),
    },
    evidenceJson: {
      tokenId: event.tokenId,
      reasonCodes: event.reasonCodes,
    },
  }));

  const rewardRows = governanceRewards.map((reward) => row({
    chainId,
    walletAddress: wallet,
    surface: "governance",
    rowKey: `reward:${reward.rewardId}`,
    sourceDomainEventId: reward.sourceDomainEventId ?? null,
    coverageStatus: reward.coverageStatus,
    confidence: reward.confidence,
    rowJson: {
      ...(function buildGovernanceRewardRow() {
        const sourceMetadata = reward.sourceDomainEventId
          ? asRecord(sourceEventsById.get(reward.sourceDomainEventId)?.metadataJson)
          : {};
        const tokenMetadata = getTokenMetadata(context, reward.tokenAddress);
        const tokenDecimals = tokenMetadata?.decimals ?? null;
        const amountFormatted = formatTokenAmount(reward.amountRaw, tokenDecimals, "erc20");
        const rewardType = normalizeGovernanceRewardType(reward.rewardType);
        const epoch = reward.sourceDomainEventId ? governanceEpochByEventId.get(reward.sourceDomainEventId) : null;
        const epochId = asString(sourceMetadata.epochId) ?? epoch?.epochId ?? null;
        const poolLabel = asString(sourceMetadata.poolLabel)
          ?? resolvedPoolLabel(reward.poolId, context)
          ?? shortId(reward.poolId, "Pool")
          ?? "Governance reward";
        const poolAssociationReasonCodes = reward.poolId ? [] : reward.reasonCodes;

        return {
          kind: "reward",
          reward: {
            governanceRewardId: reward.rewardId,
            rewardEventId: reward.rewardId,
            governanceEventId: reward.sourceDomainEventId ?? null,
            txHash: reward.txHash,
            claimedAt: reward.occurredAt.toISOString(),
            lockExposureId: governanceLockExposureId(chainId, sourceMetadata),
            rewardType,
            token: {
              address: reward.tokenAddress,
              symbol: tokenMetadata?.symbol
                ?? asString(sourceMetadata.tokenSymbol)
                ?? asString(sourceMetadata.rewardTokenSymbol)
                ?? asString(sourceMetadata.symbol)
                ?? shortId(reward.tokenAddress, "Token")
                ?? "n/a",
              iconUrl: asString(sourceMetadata.tokenIconUrl),
              decimals: tokenDecimals,
            },
            amount: amountFormatted,
            amountRaw: reward.amountRaw,
            amountFormatted,
            tokenDecimals,
            valueUsdAtClaim: reward.amountUsd,
            epochId,
            pool: reward.poolId
              ? {
                  poolId: reward.poolId,
                  label: poolLabel,
                }
              : null,
            coverageState: governanceCoverageStatus(reward.coverageStatus),
            confidence: governanceConfidence(reward.confidence),
            affectsTotals: reward.affectsTotals,
            poolAssociation: {
              status: reward.poolId ? "explicit" : "unassociated",
              rule: reward.poolId ? "persisted_explicit_pool_association" : "explicit_pool_evidence_required",
              reasonCodes: poolAssociationReasonCodes,
            },
            doubleCountingNoteKey: reward.poolId
              ? "governance:notes.explicitPoolContributionNoDoubleCount"
              : "governance:notes.unassociatedRewardNoPoolContribution",
            context: {
              kind: epochId ? "epoch" : reward.poolId ? "pool" : "reward",
              label: epochId ? governanceEpochLabel(epochId) : poolLabel,
            },
            sourceEvidenceRefs: asObjectArray(sourceMetadata.evidenceRefs).concat(asObjectArray(sourceMetadata.sourceEvidenceRefs)),
          },
        };
      })(),
    },
    evidenceJson: {
      rewardId: reward.rewardId,
      poolId: reward.poolId,
      reasonCodes: reward.reasonCodes,
    },
  }));

  const epochRows = accounting.governance.epochs.map((epoch) => {
    const epochSourceEvents = epoch.events
      .map((eventId) => sourceEventsById.get(eventId))
      .filter((item): item is NonNullable<typeof item> => Boolean(item));
    const epochRewards = governanceRewards.filter((reward) => {
      const metadata = reward.sourceDomainEventId ? asRecord(sourceEventsById.get(reward.sourceDomainEventId)?.metadataJson) : {};
      return asString(metadata.epochId) === epoch.epochId || (
        reward.sourceDomainEventId ? governanceEpochByEventId.get(reward.sourceDomainEventId)?.epochId === epoch.epochId : false
      );
    });
    const summarize = (events: typeof epochSourceEvents, rewards: typeof epochRewards) => {
      const hasManualVote = events.some((event) => event.eventType.includes("vote") || event.eventType.includes("poke"));
      const hasRelayVote = events.some((event) => event.eventType.includes("relay") || event.eventType.includes("deposit_managed"));
      const usdOf = (type: string) => sumStringNumbers(rewards.filter((reward) => normalizeGovernanceRewardType(reward.rewardType) === type).map((reward) => reward.amountUsd));
      return {
        votedPools: latestVotedPools(events, chainId, context),
        voteMode: hasManualVote && hasRelayVote ? "mixed" : hasRelayVote ? "relay" : hasManualVote ? "manual" : "unknown",
        resetState: events.some((event) => event.eventType.includes("reset")) ? "reset" : "not_reset",
        rewardState: rewards.length === 0
          ? "none"
          : rewards.some((reward) => governanceCoverageStatus(reward.coverageStatus) !== "full") ? "partial" : "claimed",
        feesUsd: usdOf("fee"),
        bribesUsd: usdOf("bribe"),
        rebasesUsd: usdOf("rebase"),
        coverageState: worstGovernanceCoverage([
          governanceCoverageStatus(epoch.coverageStatus),
          ...events.map((event) => governanceCoverageStatus(event.coverageStatus)),
          ...rewards.map((reward) => governanceCoverageStatus(reward.coverageStatus)),
        ]),
        confidence: worstGovernanceConfidence([
          governanceConfidence(epoch.confidence),
          ...events.map((event) => governanceConfidence(event.confidence)),
          ...rewards.map((reward) => governanceConfidence(reward.confidence)),
        ]),
      };
    };
    const lockOf = (metadataJson: unknown) => governanceLockExposureId(chainId, asRecord(metadataJson));
    const lockOfReward = (reward: typeof epochRewards[number]) => (
      lockOf(reward.sourceDomainEventId ? sourceEventsById.get(reward.sourceDomainEventId)?.metadataJson : null)
    );
    const lockIds = new Set([
      ...epochSourceEvents.map((event) => lockOf(event.metadataJson)),
      ...epochRewards.map(lockOfReward),
    ].filter((id): id is string => id !== null));
    const byLock = Object.fromEntries([...lockIds].map((id) => [id, summarize(
      epochSourceEvents.filter((event) => lockOf(event.metadataJson) === id),
      epochRewards.filter((reward) => lockOfReward(reward) === id),
    )]));
    const summary = summarize(epochSourceEvents, epochRewards);
    const explicitEpochStartAt = epochSourceEvents
      .map((event) => asString(asRecord(event.metadataJson).epochStartAt) ?? asString(asRecord(event.metadataJson).epochStart))
      .find((value): value is string => Boolean(value)) ?? null;
    const explicitEpochEndAt = epochSourceEvents
      .map((event) => asString(asRecord(event.metadataJson).epochEndAt) ?? asString(asRecord(event.metadataJson).epochEnd))
      .find((value): value is string => Boolean(value)) ?? null;

    return row({
      chainId,
      walletAddress: wallet,
      surface: "governance",
      rowKey: `epoch:${epoch.epochId}`,
      sourceDomainEventId: epoch.events[0] ?? null,
      coverageStatus: summary.coverageState,
      confidence: summary.confidence,
      rowJson: {
        kind: "epoch",
        epoch: {
          epochId: epoch.epochId,
          epochLabel: governanceEpochLabel(epoch.epochId),
          epochStartAt: explicitEpochStartAt ?? toIso(epoch.epochStartAt ?? epochSourceEvents[0]?.occurredAt ?? null),
          epochEndAt: explicitEpochEndAt ?? toIso(epoch.epochEndAt ?? epochSourceEvents.at(-1)?.occurredAt ?? null),
          ...summary,
          byLock,
        },
      },
      evidenceJson: {
        epochId: epoch.epochId,
        eventIds: epoch.events,
        reasonCodes: epoch.reasonCodes,
      },
    });
  });

  const metricRows = accounting.governance.events.length === 0 && governanceRewards.length === 0 && accounting.governance.locks.length === 0
    ? []
    : [row({
        chainId,
        walletAddress: wallet,
        surface: "governance",
        rowKey: "metric:summary",
        sourceDomainEventId: accounting.governance.events[0]?.eventId ?? governanceRewards[0]?.sourceDomainEventId ?? null,
        coverageStatus: worstGovernanceCoverage([
          ...accounting.governance.locks.map((lock) => governanceCoverageStatus(lock.coverageStatus)),
          ...accounting.governance.events.map((event) => governanceCoverageStatus(event.coverageStatus)),
          ...governanceRewards.map((reward) => governanceCoverageStatus(reward.coverageStatus)),
        ]),
        confidence: worstGovernanceConfidence([
          ...accounting.governance.locks.map((lock) => governanceConfidence(lock.confidence)),
          ...accounting.governance.events.map((event) => governanceConfidence(event.confidence)),
          ...governanceRewards.map((reward) => governanceConfidence(reward.confidence)),
        ]),
        rowJson: {
          kind: "metric",
          metricSnapshot: {
            summary: {
              ...(function primaryGovernanceLockSummary() {
                const lockPanels = lockRows
                  .map((lockRow) => asGovernanceLockPanel(asRecord(lockRow.rowJson).lockPanel))
                  .filter((lockPanel): lockPanel is GovernanceLockPanel => Boolean(lockPanel));
                const primaryLock = resolvePrimaryGovernanceLockPanel({
                  rows: lockPanels,
                  primaryLockId: selectPrimaryGovernanceLockId(lockPanels),
                });
                return {
              totalEvents: accounting.governance.events.length,
              lockedAero: primaryLock?.lockedAeroAmount ?? null,
              veAeroExposure: primaryLock?.veAeroExposure ?? null,
              governanceRewardsClaimedUsd: sumStringNumbers(governanceRewards.filter((reward) => reward.affectsTotals).map((reward) => reward.amountUsd)),
              estimatedGovernanceReturn: null,
                };
              })(),
            },
            selectedDetail: null,
            coverageState: worstGovernanceCoverage([
              ...accounting.governance.locks.map((lock) => governanceCoverageStatus(lock.coverageStatus)),
              ...accounting.governance.events.map((event) => governanceCoverageStatus(event.coverageStatus)),
              ...governanceRewards.map((reward) => governanceCoverageStatus(reward.coverageStatus)),
            ]),
            confidence: worstGovernanceConfidence([
              ...accounting.governance.locks.map((lock) => governanceConfidence(lock.confidence)),
              ...accounting.governance.events.map((event) => governanceConfidence(event.confidence)),
              ...governanceRewards.map((reward) => governanceConfidence(reward.confidence)),
            ]),
          },
        },
        evidenceJson: {
          rewardCount: governanceRewards.length,
          governanceEventCount: accounting.governance.events.length,
        },
      })];

  return [...lockRows, ...eventRows, ...rewardRows, ...epochRows, ...metricRows];
}

export function materializeResidualRows(
  accounting: EngineV2AccountingOutput,
  context: EngineV2MaterializationContext = defaultMaterializationContext(),
): EngineV2ReadModelRowInput[] {
  const chainId = accounting.events[0]?.chainId ?? 0;
  const walletAddress = accounting.events[0]?.walletAddress ?? "";
  const residualsByIdentity = new Map<string, EngineV2AccountingOutput["residualInventory"][number]>();

  for (const residual of accounting.residualInventory) {
    const identity = [
      residual.sourceWithdrawalId ?? "unresolved",
      residual.sourceEventId ?? "unresolved",
      residual.poolId ?? "unresolved",
      residual.tokenAddress,
    ].join(":");
    const existing = residualsByIdentity.get(identity);
    if (!existing) {
      residualsByIdentity.set(identity, residual);
      continue;
    }

    residualsByIdentity.set(identity, {
      ...existing,
      amountRaw: addIntegerStrings(existing.amountRaw, residual.amountRaw),
      valueUsdAtEvent: addNullableDecimalStrings(existing.valueUsdAtEvent, residual.valueUsdAtEvent),
      consumedByEventIds: Array.from(new Set([
        ...existing.consumedByEventIds,
        ...residual.consumedByEventIds,
      ])),
      reasonCodes: Array.from(new Set([
        ...existing.reasonCodes,
        ...residual.reasonCodes,
      ])),
      coverageStatus: existing.coverageStatus === "full" ? residual.coverageStatus : existing.coverageStatus,
    });
  }

  return Array.from(residualsByIdentity.values()).map((residual) => row({
    chainId,
    walletAddress,
    surface: "residuals",
    rowKey: [
      "residual",
      residual.sourceWithdrawalId ?? "unresolved",
      residual.sourceEventId ?? "unresolved",
      residual.poolId ?? "unresolved",
      residual.tokenAddress,
    ].join(":"),
    sourceDomainEventId: residual.sourceEventId,
    coverageStatus: residual.coverageStatus,
    confidence: residual.poolId && residual.sourceWithdrawalId ? "high" : "low",
    rowJson: {
      ...(function buildResidualRow() {
        const tokenMetadata = getTokenMetadata(context, residual.tokenAddress, chainId);
        const tokenDecimals = tokenMetadata?.decimals ?? null;
        const amountFormatted = formatTokenAmount(residual.amountRaw, tokenDecimals, "erc20");
        return {
          residualId: [
            "residual",
            residual.sourceWithdrawalId ?? "unresolved",
            residual.sourceEventId ?? "unresolved",
            residual.poolId ?? "unresolved",
            residual.tokenAddress,
          ].join(":"),
          poolId: residual.poolId,
          poolLabel: residual.poolId ? visiblePoolLabel(residual.poolId, context) : null,
          sourceWithdrawalId: residual.sourceWithdrawalId,
          sourceEventId: residual.sourceEventId,
          tokenAddress: residual.tokenAddress,
          tokenSymbol: tokenMetadata?.symbol ?? shortId(residual.tokenAddress, "Token"),
          tokenDecimals,
          openAmountRaw: residual.amountRaw,
          openAmountDecimal: amountFormatted,
          openValueUsd: residual.valueUsdAtEvent,
          status: "open",
          consumedByEventIds: residual.consumedByEventIds,
          coverageStatus: coverageStatus(residual.coverageStatus),
          confidence: residual.poolId && residual.sourceWithdrawalId ? "high" : "low",
          reasonCodes: residual.reasonCodes,
        };
      })(),
    },
    evidenceJson: {
      sourceWithdrawalId: residual.sourceWithdrawalId,
      sourceEventId: residual.sourceEventId,
      consumedByEventIds: residual.consumedByEventIds,
      reasonCodes: residual.reasonCodes,
    },
  }));
}

/** Surface of the comparison between rebuilt and on-chain wallet balances (F7-T3). */
export const BALANCE_CHECK_SURFACE = "balance_check";

/**
 * The comparison as read models: one summary row and one row per token whose
 * balances do not match. "failed" means the on-chain side could not be read.
 */
export function materializeBalanceCheckRows(input: {
  chainId: number;
  walletAddress: string;
  context: EngineV2MaterializationContext;
  reconciliation: WalletBalanceReconciliation | null | "failed";
}): EngineV2ReadModelRowInput[] {
  if (input.reconciliation === null) return [];
  const base = { chainId: input.chainId, walletAddress: input.walletAddress, surface: BALANCE_CHECK_SURFACE, evidenceJson: {} };
  const comparisons = input.reconciliation === "failed" ? [] : input.reconciliation.rows;
  const count = (status: WalletBalanceComparison["status"]) => comparisons.filter((item) => item.status === status).length;
  const unconfirmed = input.reconciliation === "failed" ? 0 : input.reconciliation.unconfirmedReceiptCount ?? 0;
  const missingFees = input.reconciliation === "failed" ? 0 : input.reconciliation.missingFeeCount ?? 0;
  const summary = {
    // With unconfirmed receipts no result is conclusive; the token rows are still listed.
    status: input.reconciliation === "failed" || unconfirmed > 0 || count("rebuilt_incomplete") > 0
      ? "unavailable"
      : count("differs") > 0 ? "differs" : count("on_chain_unavailable") > 0 ? "unavailable" : "match",
    block: input.reconciliation === "failed" ? null : input.reconciliation.block,
    matchCount: count("match"),
    differsCount: count("differs"),
    unavailableCount: count("on_chain_unavailable"),
    ...(unconfirmed > 0 ? { unconfirmedReceiptCount: unconfirmed } : {}),
    ...(count("rebuilt_incomplete") > 0 ? { incompleteCount: count("rebuilt_incomplete") } : {}),
    ...(missingFees > 0 ? { missingFeeCount: missingFees } : {}),
  };
  const decimal = (amountRaw: string | null, decimals: number | null) =>
    amountRaw === null || decimals === null ? null : formatUnits(BigInt(amountRaw), decimals);

  return [
    row({
      ...base,
      rowKey: `${BALANCE_CHECK_SURFACE}:summary`,
      sourceDomainEventId: null,
      coverageStatus: summary.status === "match" ? "full" : "partial",
      confidence: "high",
      rowJson: summary,
    }),
    ...comparisons.filter((item) => item.status !== "match").map((item) => {
      const metadata = getTokenMetadata(input.context, item.tokenAddress, input.chainId);
      const decimals = metadata?.decimals ?? null;
      return row({
        ...base,
        rowKey: `${BALANCE_CHECK_SURFACE}:${item.tokenAddress}`,
        sourceDomainEventId: null,
        coverageStatus: "partial",
        confidence: "high",
        rowJson: {
          tokenAddress: item.tokenAddress,
          tokenSymbol: metadata?.symbol ?? shortId(item.tokenAddress, "Token"),
          status: item.status,
          rebuiltRaw: item.rebuiltRaw,
          onChainRaw: item.onChainRaw,
          differenceRaw: item.differenceRaw,
          rebuiltDecimal: decimal(item.rebuiltRaw, decimals),
          onChainDecimal: decimal(item.onChainRaw, decimals),
          differenceDecimal: decimal(item.differenceRaw, decimals),
        },
      });
    }),
  ];
}

/** Every surface `materializeAllDataViewRows` rebuilds. */
export const DATAVIEW_SURFACES = [
  "activity", "deposits", "strategies", "pools", "residuals", "rewards", "governance", "portfolio",
] as const;

/** Legacy and new AERO both have 18 decimals; `LiquidMigrated` converts them 1:1 in raw units. */
const AERO_DECIMALS = 18;

/**
 * Wallet-wide figures. `earned_aero`: what happened to the AERO manual deposits earned after
 * its claim (spec 018 FR-012), in AERO, with the USD a swap received for it or its value at the
 * transfer when it was withdrawn from the wallet.
 */
export function materializePortfolioRows(accounting: EngineV2AccountingOutput): EngineV2ReadModelRowInput[] {
  const earned = accounting.earnedAero;
  // Absent only when the books did not follow earned AERO; zero earned is still a row.
  if (!earned || accounting.events.length === 0) return [];
  const aero = (raw: bigint) => Number(formatUnits(raw, AERO_DECIMALS));
  const total = (purpose: string, priced?: boolean) => earned.outflows
    .filter((flow) => flow.purpose === purpose && (priced === undefined || (flow.proceedsUsd !== null) === priced))
    .reduce((sum, flow) => sum + BigInt(flow.amountRaw), 0n);
  const priced = earned.outflows.filter((flow) => flow.purpose === "swap" && flow.proceedsUsd !== null);
  const withdrawn = earned.outflows.filter((flow) => flow.purpose === "cash_out" && flow.proceedsUsd !== null);
  const chainId = accounting.events[0]?.chainId ?? 0;
  const { newAero, legacyAero } = aeroTokenVersions(chainId);
  const heldOf = (token: string | null) => BigInt((token ? earned.heldByTokenRaw?.[token] : undefined) ?? "0");
  // Legacy and new AERO are one token: held legacy AERO counts as held AERO (spec 018 decision 4).
  const reasonCodes = [...earned.reasonCodes];
  const sumRaw = (claims: Array<{ amountRaw: string }> | undefined) => (claims ?? []).reduce((sum, claim) => sum + BigInt(claim.amountRaw), 0n);
  return [row({
    chainId,
    walletAddress: accounting.events[0]?.walletAddress ?? "",
    surface: "portfolio",
    rowKey: "earned_aero",
    sourceDomainEventId: null,
    coverageStatus: reasonCodes.length === 0 ? "full" : "partial",
    confidence: "high",
    rowJson: {
      claimedAero: aero(BigInt(earned.claimedRaw)),
      heldAero: aero(heldOf(newAero) + heldOf(legacyAero)),
      soldAero: aero(total("swap", true)),
      soldProceedsUsd: Number(sumDecimals(priced.map((flow) => flow.proceedsUsd))),
      unpricedSoldAero: aero(total("swap", false)),
      // A lock is a holding state: its earned AERO is still owned, and still has the claim that paid it.
      lockedAero: aero(sumRaw(earned.lockedClaims)),
      lockUnresolvedAero: aero(sumRaw(earned.lockUnresolvedClaims)),
      // A plain transfer out is a withdrawal of AERO from the wallet, sold at the price of the transfer time.
      withdrawnAero: aero(total("cash_out", true)),
      withdrawnProceedsUsd: Number(sumDecimals(withdrawn.map((flow) => flow.proceedsUsd))),
      unpricedWithdrawnAero: aero(total("cash_out", false)),
      bridgedAero: aero(total("bridge_out")),
      unclassifiedAero: aero(total("deployment") + total("unclassified") + total("other")),
      reasonCodes,
    },
    evidenceJson: { outflowEventIds: earned.outflows.map((flow) => flow.eventId) },
  })];
}

export function materializeAllDataViewRows(
  accounting: EngineV2AccountingOutput,
  context: EngineV2MaterializationContext = defaultMaterializationContext(),
): EngineV2ReadModelRowInput[] {
  return [
    ...materializeActivityRows({ accounting }),
    ...materializeDepositRows(accounting, context),
    ...materializeStrategyRows(accounting, context),
    ...materializePoolRows(accounting, context),
    ...materializeResidualRows(accounting, context),
    ...materializeRewardRows(accounting, context),
    ...materializeGovernanceRows(accounting, context),
    ...materializePortfolioRows(accounting),
  ];
}
