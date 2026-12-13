import type { LiveSnapshot } from "@/server/live/snapshot";
import { toDecimalNumber } from "@/server/live/valuation";
import { listProtocolContracts } from "@/server/protocols/registry";
import {
  buildMetadataReasonCodes,
  buildProtocolLabel,
  buildProtocolPositionKey,
  buildProtocolSurface,
  mergeProtocolCoverageReasonCodes,
} from "@/server/protocol-positions/protocolMetadata";
import type {
  OverviewPendingReward,
  OverviewProtocolPosition,
  OverviewProtocolPositionsBlock,
  ProtocolPositionCoverageReasonCode,
} from "@/server/protocol-positions/protocolPositions.types";

const REWARD_FAILURES = ["earned_unavailable", "reward_token_unavailable", "pending_fees_unavailable"];
const STATE_FAILURES = ["pool_unresolved", "pool_state_unavailable"];

/** Live read failures, so an unavailable amount is not mistaken for zero. */
function liveFailureReasons(codes: string[]): ProtocolPositionCoverageReasonCode[] {
  const reasons: ProtocolPositionCoverageReasonCode[] = [];
  if (codes.some((code) => REWARD_FAILURES.includes(code))) reasons.push("liveRewardsUnavailable");
  if (codes.some((code) => STATE_FAILURES.includes(code))) reasons.push("liveStateUnavailable");
  return reasons;
}

export const DISCOVERY_FAILURE = /^(wallet_enumeration|staked_enumeration|lock_enumeration|relay_enumeration|strategy_enumeration|basic_position|gauge_discovery|enumeration_limit|position_read_failed)/;

export type LiveTokenMetadata = { symbol: string | null; decimals: number | null };

export type LiveManualPositionArtifacts = {
  tokenIds: string[];
  failedTokenIds: string[];
  priceAddresses: string[];
  positions: Array<{
    tokenId: string;
    positionManagerAddress: string;
    poolAddress: string | null;
    token0Address: string;
    token1Address: string;
    tickSpacing: number;
    tickLower: number;
    tickUpper: number;
    liquidity: string;
    currentTick: number | null;
    valueUsd: number | null;
  }>;
};

export type BuiltLiveProtocolPositions = {
  rows: OverviewProtocolPosition[];
  artifacts: LiveManualPositionArtifacts | null;
  providerPartial: boolean;
};

function tickToToken1Price(tick: number, token0Decimals: number, token1Decimals: number) {
  return Math.pow(1.0001, tick) * 10 ** (token0Decimals - token1Decimals);
}

function rangeFractionDigits(token1Decimals: number | null, quoteUsd: number | null) {
  if (token1Decimals === null) return null;
  if (quoteUsd !== null && Number.isFinite(quoteUsd) && quoteUsd > 0) {
    return Math.max(0, Math.min(token1Decimals, Math.ceil(Math.log10(quoteUsd)) + 2));
  }
  return Math.max(0, token1Decimals - 1);
}

/**
 * Pure mapping from the live snapshot to Overview rows. Aero deposits are one family:
 * a position the wallet holds (reward mode: fees) and one custodied by the pool gauge
 * (reward mode: AERO) are both `manual_deposit` rows; custody only changes `status`.
 * Closed positions (zero liquidity) are not current deposits and produce no row.
 * Values come only from live reads and Alchemy prices; a missing price yields `null`, never 0.
 */
export function buildLiveProtocolPositions(input: {
  snapshot: LiveSnapshot;
  tokenMetadata: Map<string, LiveTokenMetadata>;
  /** True when the snapshot is a fallback from an earlier read. */
  stale?: boolean;
}): BuiltLiveProtocolPositions {
  const { snapshot } = input;
  const wallet = snapshot.walletAddress;
  const meta = (address: string) => input.tokenMetadata.get(address.toLowerCase()) ?? { symbol: null, decimals: null };
  const valueUpdatedAt = snapshot.capturedAt;
  const stale = input.stale ?? false;
  const tokenInfo = (address: string) => snapshot.tokenInfo?.[address.toLowerCase()];
  const pending = (kind: OverviewPendingReward["kind"], token: string, amountRaw: string, sharedPositionCount = 1): OverviewPendingReward => {
    const decimals = meta(token).decimals ?? tokenInfo(token)?.decimals ?? null;
    return {
      kind,
      scope: sharedPositionCount > 1 ? "gauge" : "position",
      tokenAddress: token.toLowerCase(),
      tokenSymbol: meta(token).symbol,
      amount: decimals === null ? null : toDecimalNumber(BigInt(amountRaw), decimals),
      sharedPositionCount,
    };
  };
  const rows: OverviewProtocolPosition[] = [];
  const artifactPositions: LiveManualPositionArtifacts["positions"] = [];
  const priceAddresses = new Set<string>();

  for (const position of snapshot.positions) {
    if (position.closed) continue;
    const token0 = meta(position.token0);
    const token1 = meta(position.token1);
    const [leg0, leg1] = position.valuation.tokens;
    const valueUsd = position.valuation.principalUsd;
    const reasonCodes = buildMetadataReasonCodes({
      family: "manual_deposit",
      valueUsd,
      positionContractAddress: position.positionManager,
      wrapperAddress: null,
      tokenId: position.tokenId,
    });
    const hasState = position.currentTick !== null && leg0?.amount != null && leg1?.amount != null;
    const coverageReasonCodes: ProtocolPositionCoverageReasonCode[] = Array.from(new Set<ProtocolPositionCoverageReasonCode>([
      ...reasonCodes,
      ...(hasState ? [] : ["positionMetadataIncomplete" as const]),
      ...liveFailureReasons(position.reasonCodes),
    ]));
    const quoteUsd = leg1?.amount && leg1.valueUsd !== null && leg1.amount > 0 ? leg1.valueUsd / leg1.amount : null;
    const lowerPrice = token0.decimals !== null && token1.decimals !== null ? tickToToken1Price(position.tickLower, token0.decimals, token1.decimals) : null;
    const upperPrice = token0.decimals !== null && token1.decimals !== null ? tickToToken1Price(position.tickUpper, token0.decimals, token1.decimals) : null;

    const pendingRewards: OverviewPendingReward[] = [];
    if (position.rewardToken && position.pendingEmissionsRaw !== null) {
      pendingRewards.push(pending("emissions", position.rewardToken, position.pendingEmissionsRaw));
    }
    // The gauge total includes this position, so it only stands in for an unread own amount.
    const shared = position.pendingEmissionsRaw === null
      ? snapshot.gaugeEmissions?.find((item) => item.gauge === position.gauge && item.tokenIds.includes(position.tokenId))
      : undefined;
    if (shared?.rewardToken) pendingRewards.push(pending("emissions", shared.rewardToken, shared.amountRaw, shared.tokenIds.length));
    if (position.pendingFees) {
      pendingRewards.push(pending("fees", position.token0, position.pendingFees.amount0), pending("fees", position.token1, position.pendingFees.amount1));
    }

    rows.push({
      positionKey: buildProtocolPositionKey({
        chainId: snapshot.chainId,
        protocol: "aerodrome",
        family: "manual_deposit",
        walletAddress: wallet,
        positionContractAddress: position.positionManager,
        tokenId: position.tokenId,
      }),
      chainId: snapshot.chainId,
      walletAddress: wallet.toLowerCase(),
      family: "manual_deposit",
      protocol: "aerodrome",
      label: buildProtocolLabel({
        family: "manual_deposit",
        protocol: "aerodrome",
        primaryTokenSymbol: token0.symbol,
        secondaryTokenSymbol: token1.symbol,
        strategyLabel: null,
        governanceLabel: null,
      }),
      status: position.custody === "gauge" ? "staked" : "active",
      coverageStatus: valueUsd !== null && hasState && !stale && position.reasonCodes.length === 0 ? "full" : "partial",
      coverageReasonCodes,
      valueUsd,
      valueStatus: valueUsd === null ? "unavailable" : stale ? "estimated" : "current",
      pendingRewards,
      valueUpdatedAt,
      primaryTokenSymbol: token0.symbol,
      secondaryTokenSymbol: token1.symbol,
      primaryTokenAddress: position.token0.toLowerCase(),
      secondaryTokenAddress: position.token1.toLowerCase(),
      primaryTokenAmount: leg0?.amount ?? null,
      secondaryTokenAmount: leg1?.amount ?? null,
      primaryTokenValueUsd: leg0?.valueUsd ?? null,
      secondaryTokenValueUsd: leg1?.valueUsd ?? null,
      poolLabel: token0.symbol && token1.symbol ? `${token0.symbol} / ${token1.symbol}` : null,
      strategyLabel: null,
      governanceLabel: null,
      tokenId: position.tokenId,
      metadata: {
        protocolSurface: buildProtocolSurface("aerodrome", "manual_deposit"),
        wrapperAddress: null,
        positionContractAddress: position.positionManager.toLowerCase(),
        poolAddress: position.pool?.toLowerCase() ?? null,
        lockEndAt: null,
        feeTierLabel: String(position.tickSpacing),
        rangeLowerTick: position.tickLower,
        rangeUpperTick: position.tickUpper,
        currentTick: position.currentTick,
        isInRange: position.inRange,
        rangeLowerPrice: lowerPrice,
        rangeUpperPrice: upperPrice,
        rangeQuoteTokenSymbol: token1.symbol,
        rangeDisplayFractionDigits: rangeFractionDigits(token1.decimals, quoteUsd),
      },
    });

    priceAddresses.add(position.token0.toLowerCase());
    priceAddresses.add(position.token1.toLowerCase());
    artifactPositions.push({
      tokenId: position.tokenId,
      positionManagerAddress: position.positionManager.toLowerCase(),
      poolAddress: position.pool?.toLowerCase() ?? null,
      token0Address: position.token0.toLowerCase(),
      token1Address: position.token1.toLowerCase(),
      tickSpacing: position.tickSpacing,
      tickLower: position.tickLower,
      tickUpper: position.tickUpper,
      liquidity: position.liquidity,
      currentTick: position.currentTick,
      valueUsd,
    });
  }

  const newAero = listProtocolContracts({ chainId: snapshot.chainId })
    .find((entry) => entry.role === "aero_token" && entry.protocolVersion === "aero")?.address.toLowerCase() ?? null;
  for (const position of snapshot.basicPositions ?? []) {
    const token0 = meta(position.token0);
    const token1 = meta(position.token1);
    const leg = (token: string, amountRaw: string) => {
      const info = tokenInfo(token);
      const decimals = meta(token).decimals ?? info?.decimals ?? null;
      const amount = decimals === null ? null : toDecimalNumber(BigInt(amountRaw), decimals);
      return { amount, valueUsd: amount !== null && info?.price ? amount * info.price.usd : null };
    };
    const leg0 = leg(position.token0, position.amount0Raw);
    const leg1 = leg(position.token1, position.amount1Raw);
    const valueUsd = leg0.valueUsd !== null && leg1.valueUsd !== null ? leg0.valueUsd + leg1.valueUsd : null;
    const pendingRewards: OverviewPendingReward[] = [];
    if (newAero && position.pendingEmissionsRaw !== null) pendingRewards.push(pending("emissions", newAero, position.pendingEmissionsRaw));
    if (position.fees0Raw !== null) pendingRewards.push(pending("fees", position.token0, position.fees0Raw));
    if (position.fees1Raw !== null) pendingRewards.push(pending("fees", position.token1, position.fees1Raw));
    const rewardsMissing = position.pendingEmissionsRaw === null || position.fees0Raw === null || position.fees1Raw === null;
    const coverageReasonCodes: ProtocolPositionCoverageReasonCode[] = [
      ...(valueUsd === null ? ["liveStateUnavailable" as const] : []),
      ...(rewardsMissing ? ["liveRewardsUnavailable" as const] : []),
    ];

    rows.push({
      positionKey: buildProtocolPositionKey({
        chainId: snapshot.chainId,
        protocol: "aerodrome",
        family: "manual_deposit",
        walletAddress: wallet,
        positionContractAddress: position.pool,
      }),
      chainId: snapshot.chainId,
      walletAddress: wallet.toLowerCase(),
      family: "manual_deposit",
      protocol: "aerodrome",
      label: buildProtocolLabel({
        family: "manual_deposit",
        protocol: "aerodrome",
        primaryTokenSymbol: token0.symbol,
        secondaryTokenSymbol: token1.symbol,
        strategyLabel: null,
        governanceLabel: null,
      }),
      status: BigInt(position.stakedSharesRaw) > 0n ? "staked" : "active",
      coverageStatus: coverageReasonCodes.length === 0 && !stale ? "full" : "partial",
      coverageReasonCodes,
      valueUsd,
      valueStatus: valueUsd === null ? "unavailable" : stale ? "estimated" : "current",
      pendingRewards,
      valueUpdatedAt,
      primaryTokenSymbol: token0.symbol,
      secondaryTokenSymbol: token1.symbol,
      primaryTokenAddress: position.token0.toLowerCase(),
      secondaryTokenAddress: position.token1.toLowerCase(),
      primaryTokenAmount: leg0.amount,
      secondaryTokenAmount: leg1.amount,
      primaryTokenValueUsd: leg0.valueUsd,
      secondaryTokenValueUsd: leg1.valueUsd,
      poolLabel: token0.symbol && token1.symbol ? `${token0.symbol} / ${token1.symbol}` : null,
      strategyLabel: null,
      governanceLabel: null,
      tokenId: null,
      metadata: {
        protocolSurface: buildProtocolSurface("aerodrome", "manual_deposit"),
        wrapperAddress: null,
        positionContractAddress: position.pool.toLowerCase(),
        poolAddress: position.pool.toLowerCase(),
        lockEndAt: null,
        feeTierLabel: position.stable ? "stable" : "volatile",
        rangeLowerTick: null,
        rangeUpperTick: null,
        currentTick: null,
        isInRange: true,
        rangeLowerPrice: null,
        rangeUpperPrice: null,
        rangeQuoteTokenSymbol: null,
        rangeDisplayFractionDigits: null,
        isFullRange: true,
      },
    });
  }

  for (const lock of snapshot.locks) {
    if (lock.state === "managed") continue; // a managed (depositManaged) escrow NFT is not a lock the wallet owns (BUG-EV2-002/004).
    // Each protocol version locks its own AERO, priced on its own (FR-009).
    const aero = listProtocolContracts({ chainId: snapshot.chainId })
      .find((entry) => entry.role === "aero_token" && entry.protocolVersion === lock.protocolVersion)?.address.toLowerCase() ?? null;
    const info = aero ? tokenInfo(aero) : undefined;
    const amount = lock.lockedAmountRaw !== null && info && info.decimals !== null ? toDecimalNumber(BigInt(lock.lockedAmountRaw), info.decimals) : null;
    const lockValueUsd = amount !== null && info?.price ? amount * info.price.usd : null;
    // A Relay stake is identified by the Relay; the escrow NFT it names is shared by all holders.
    const positionContract = lock.relay?.address ?? lock.votingEscrow;
    const governanceLabel = lock.relay
      ? lock.relay.name ?? "Autopilot"
      : lock.protocolVersion === "aero" ? "sAERO stake" : "veAERO lock";
    const reasonCodes = buildMetadataReasonCodes({
      family: "governance_lock",
      valueUsd: lockValueUsd,
      positionContractAddress: positionContract,
      wrapperAddress: null,
      tokenId: lock.tokenId,
    });
    const coverageReasonCodes: ProtocolPositionCoverageReasonCode[] = lock.reasonCodes.length > 0
      ? [...reasonCodes, "liveStateUnavailable"]
      : reasonCodes;
    rows.push({
      positionKey: buildProtocolPositionKey({
        chainId: snapshot.chainId,
        protocol: "aerodrome",
        family: "governance_lock",
        walletAddress: wallet,
        positionContractAddress: positionContract,
        tokenId: lock.tokenId,
      }),
      chainId: snapshot.chainId,
      walletAddress: wallet.toLowerCase(),
      family: "governance_lock",
      protocol: "aerodrome",
      label: buildProtocolLabel({
        family: "governance_lock",
        protocol: "aerodrome",
        primaryTokenSymbol: null,
        secondaryTokenSymbol: null,
        strategyLabel: null,
        governanceLabel,
      }),
      // `normal` is a regular veNFT lock; `locked` is one deposited into a managed NFT.
      status: lock.state === "normal" || lock.state === "locked" ? "locked" : "unknown",
      coverageStatus: lockValueUsd !== null && !stale && lock.reasonCodes.length === 0 ? "full" : "partial",
      coverageReasonCodes,
      valueUsd: lockValueUsd,
      valueStatus: lockValueUsd === null ? "unavailable" : stale ? "estimated" : "current",
      valueUpdatedAt,
      primaryTokenSymbol: amount === null ? null : "AERO",
      secondaryTokenSymbol: null,
      primaryTokenAddress: amount === null ? null : aero,
      secondaryTokenAddress: null,
      primaryTokenAmount: amount,
      secondaryTokenAmount: null,
      primaryTokenValueUsd: lockValueUsd,
      secondaryTokenValueUsd: null,
      poolLabel: null,
      strategyLabel: null,
      governanceLabel,
      tokenId: lock.tokenId,
      metadata: {
        protocolSurface: buildProtocolSurface("aerodrome", "governance_lock"),
        wrapperAddress: null,
        positionContractAddress: positionContract.toLowerCase(),
        poolAddress: null,
        lockEndAt: lock.endTimestamp && lock.endTimestamp !== "0" ? new Date(Number(lock.endTimestamp) * 1000).toISOString() : null,
        lockDelegated: Boolean(lock.relay),
        lockPermanent: lock.isPermanent === true,
        feeTierLabel: null,
        rangeLowerTick: null,
        rangeUpperTick: null,
        currentTick: null,
        isInRange: null,
        rangeLowerPrice: null,
        rangeUpperPrice: null,
        rangeQuoteTokenSymbol: null,
        rangeDisplayFractionDigits: null,
      },
    });
  }

  return {
    rows,
    artifacts: artifactPositions.length > 0
      ? { tokenIds: artifactPositions.map((p) => p.tokenId), failedTokenIds: [], priceAddresses: [...priceAddresses], positions: artifactPositions }
      : null,
    providerPartial: snapshot.coverage === "partial",
  };
}

export function summarizeLiveProtocolBlock(rows: OverviewProtocolPosition[], observedAt: Date): OverviewProtocolPositionsBlock["summary"] {
  return {
    totalCount: rows.length,
    familyCounts: {
      manualDeposit: rows.filter((row) => row.family === "manual_deposit").length,
      strategyExposure: rows.filter((row) => row.family === "strategy_exposure").length,
      governanceLock: rows.filter((row) => row.family === "governance_lock").length,
      stakedLp: rows.filter((row) => row.family === "staked_lp").length,
    },
    hasPartialValuation: rows.some((row) => row.valueStatus === "estimated" || row.valueStatus === "unavailable"),
    hasShareLevelPositions: rows.some((row) => row.coverageStatus === "share_level"),
    lastRefreshedAt: rows.length > 0 ? observedAt.toISOString() : null,
  };
}

export function liveBlockReasonCodes(rows: OverviewProtocolPosition[], snapshotReasonCodes: string[] = []) {
  const rowReasons = new Set(rows.flatMap((row) => row.coverageReasonCodes));
  return mergeProtocolCoverageReasonCodes(
    snapshotReasonCodes.some((code) => DISCOVERY_FAILURE.test(code)) ? ["liveDiscoveryIncomplete"] : null,
    rowReasons.has("liveRewardsUnavailable") ? ["liveRewardsUnavailable"] : null,
    rowReasons.has("liveStateUnavailable") ? ["liveStateUnavailable"] : null,
    rows.length > 0 ? ["protocolPositionsPresent"] : null,
    rows.some((row) => row.valueStatus !== "current") ? ["protocolValuationPartial"] : null,
    rows.some((row) => row.coverageStatus === "share_level") ? ["strategyShareLevelOnly"] : null,
    rows.some((row) => row.coverageReasonCodes.includes("governanceValueUnavailable")) ? ["governanceValueUnavailable"] : null,
    rows.some((row) => row.coverageReasonCodes.includes("positionMetadataIncomplete")) ? ["positionMetadataIncomplete"] : null,
  );
}
