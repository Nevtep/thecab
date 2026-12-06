import type { LiveSnapshot } from "@/server/live/snapshot";
import {
  buildMetadataReasonCodes,
  buildProtocolLabel,
  buildProtocolPositionKey,
  buildProtocolSurface,
  mergeProtocolCoverageReasonCodes,
} from "@/server/protocol-positions/protocolMetadata";
import type {
  OverviewProtocolPosition,
  OverviewProtocolPositionsBlock,
  ProtocolPositionCoverageReasonCode,
} from "@/server/protocol-positions/protocolPositions.types";

export type LiveTokenMetadata = { symbol: string | null; decimals: number | null };

export type LiveManualPositionArtifacts = {
  tokenIds: string[];
  failedTokenIds: string[];
  priceAddresses: string[];
  positions: Array<{
    tokenId: string;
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
  now: Date;
}): BuiltLiveProtocolPositions {
  const { snapshot } = input;
  const wallet = snapshot.walletAddress;
  const meta = (address: string) => input.tokenMetadata.get(address.toLowerCase()) ?? { symbol: null, decimals: null };
  const valueUpdatedAt = snapshot.capturedAt;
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
    const coverageReasonCodes: ProtocolPositionCoverageReasonCode[] = hasState
      ? reasonCodes
      : Array.from(new Set<ProtocolPositionCoverageReasonCode>([...reasonCodes, "positionMetadataIncomplete"]));
    const quoteUsd = leg1?.amount && leg1.valueUsd !== null && leg1.amount > 0 ? leg1.valueUsd / leg1.amount : null;
    const lowerPrice = token0.decimals !== null && token1.decimals !== null ? tickToToken1Price(position.tickLower, token0.decimals, token1.decimals) : null;
    const upperPrice = token0.decimals !== null && token1.decimals !== null ? tickToToken1Price(position.tickUpper, token0.decimals, token1.decimals) : null;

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
      coverageStatus: valueUsd !== null && hasState ? "full" : "partial",
      coverageReasonCodes,
      valueUsd,
      valueStatus: valueUsd !== null ? "current" : "unavailable",
      valueUpdatedAt,
      primaryTokenSymbol: token0.symbol,
      secondaryTokenSymbol: token1.symbol,
      primaryTokenAddress: position.token0.toLowerCase(),
      secondaryTokenAddress: position.token1.toLowerCase(),
      primaryTokenAmount: leg0?.amount ?? null,
      secondaryTokenAmount: leg1?.amount ?? null,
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

  for (const lock of snapshot.locks) {
    if (lock.state === "managed") continue; // a managed (depositManaged) escrow NFT is not a lock the wallet owns (BUG-EV2-002/004).
    const reasonCodes = buildMetadataReasonCodes({
      family: "governance_lock",
      valueUsd: null,
      positionContractAddress: lock.votingEscrow,
      wrapperAddress: null,
      tokenId: lock.tokenId,
    });
    const coverageReasonCodes: ProtocolPositionCoverageReasonCode[] = Array.from(
      new Set<ProtocolPositionCoverageReasonCode>([...reasonCodes, "governanceValueUnavailable"]),
    );
    rows.push({
      positionKey: buildProtocolPositionKey({
        chainId: snapshot.chainId,
        protocol: "aerodrome",
        family: "governance_lock",
        walletAddress: wallet,
        positionContractAddress: lock.votingEscrow,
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
        governanceLabel: "veAERO lock",
      }),
      status: lock.state === "locked" ? "locked" : "unknown",
      coverageStatus: "partial",
      coverageReasonCodes,
      valueUsd: null,
      valueStatus: "unavailable",
      valueUpdatedAt,
      primaryTokenSymbol: null,
      secondaryTokenSymbol: null,
      primaryTokenAddress: null,
      secondaryTokenAddress: null,
      primaryTokenAmount: null,
      secondaryTokenAmount: null,
      poolLabel: null,
      strategyLabel: null,
      governanceLabel: "veAERO lock",
      tokenId: lock.tokenId,
      metadata: {
        protocolSurface: buildProtocolSurface("aerodrome", "governance_lock"),
        wrapperAddress: null,
        positionContractAddress: lock.votingEscrow.toLowerCase(),
        poolAddress: null,
        lockEndAt: lock.endTimestamp && lock.endTimestamp !== "0" ? new Date(Number(lock.endTimestamp) * 1000).toISOString() : null,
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

export function summarizeLiveProtocolBlock(rows: OverviewProtocolPosition[], now: Date): OverviewProtocolPositionsBlock["summary"] {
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
    lastRefreshedAt: rows.length > 0 ? now.toISOString() : null,
  };
}

export function liveBlockReasonCodes(rows: OverviewProtocolPosition[]) {
  return mergeProtocolCoverageReasonCodes(
    rows.length > 0 ? ["protocolPositionsPresent"] : null,
    rows.some((row) => row.valueStatus !== "current") ? ["protocolValuationPartial"] : null,
    rows.some((row) => row.coverageStatus === "share_level") ? ["strategyShareLevelOnly"] : null,
    rows.some((row) => row.coverageReasonCodes.includes("governanceValueUnavailable")) ? ["governanceValueUnavailable"] : null,
    rows.some((row) => row.coverageReasonCodes.includes("positionMetadataIncomplete")) ? ["positionMetadataIncomplete"] : null,
  );
}
