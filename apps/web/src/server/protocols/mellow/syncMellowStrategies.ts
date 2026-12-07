import { and, eq } from "drizzle-orm";

import { getDb } from "@/server/db/client";
import { pools, protocolContracts, strategies } from "@/server/db/schema";
import { normalizeAddress } from "@/server/protocol-positions/protocolMetadata";

import { OFFICIAL_MELLOW_AERODROME_STRATEGIES } from "./officialStrategies";

const MELLOW_SOURCE = "official_mellow_docs";
const MELLOW_SOURCE_REFERENCE = "Mellow Aerodrome CL strategies docs";

function derivePoolLabelFromStrategyName(strategyName: string) {
  const [, pairSegment] = strategyName.split("-", 2);
  return pairSegment ? pairSegment.replace("/", " / ") : null;
}

function normalizePoolLabel(poolLabel: string | null | undefined) {
  return poolLabel?.replace(/\s*\/\s*/g, " / ").trim().toLowerCase() ?? null;
}

export async function syncMellowStrategies(input: {
  chainId: number;
}) {
  const db = getDb();
  const [strategyRows, poolRows] = await Promise.all([
    db
      .select({
        id: strategies.id,
        label: strategies.label,
        wrapperAddress: strategies.wrapperAddress,
        stakingRewardsAddress: strategies.stakingRewardsAddress,
        primaryPoolId: strategies.primaryPoolId,
        coverageStatus: strategies.coverageStatus,
        metadataJson: strategies.metadataJson,
      })
      .from(strategies)
      .where(eq(strategies.chainId, input.chainId)),
    db
      .select({
        id: pools.id,
        poolAddress: pools.poolAddress,
        label: pools.label,
      })
      .from(pools)
      .where(eq(pools.chainId, input.chainId)),
  ]);

  const poolIdByAddress = new Map(
    poolRows
      .map((row) => [normalizeAddress(row.poolAddress), row.id] as const)
      .filter((entry): entry is [string, string] => Boolean(entry[0])),
  );
  // Label-based lookup is intentionally only used as a last-ditch fallback
  // when no pool address is available. When multiple pools share the same
  // human label (e.g. "USDC / cbBTC" at different densities), this map
  // would silently collapse them and mis-attribute strategies — so callers
  // must prefer poolIdByAddress whenever the strategy carries an underlying
  // pool address in its metadata.
  const poolIdByLabel = new Map(
    poolRows.map((row) => [normalizePoolLabel(row.label), row.id] as const)
      .filter((entry): entry is [string, string] => Boolean(entry[0])),
  );
  const officialByWrapper = new Map(
    OFFICIAL_MELLOW_AERODROME_STRATEGIES.map((strategy) => [strategy.wrapperAddress, strategy] as const),
  );
  const officialByStakingRewards = new Map(
    OFFICIAL_MELLOW_AERODROME_STRATEGIES.map((strategy) => [strategy.stakingRewardsAddress, strategy] as const),
  );

  const syncTargets = strategyRows.map((row) => {
    const wrapperAddress = normalizeAddress(row.wrapperAddress);
    const stakingRewardsAddress = normalizeAddress(row.stakingRewardsAddress);
    const official =
      (wrapperAddress ? (officialByWrapper.get(wrapperAddress) ?? null) : null) ??
      (stakingRewardsAddress ? (officialByStakingRewards.get(stakingRewardsAddress) ?? null) : null);
    const storedPoolLabel = typeof row.metadataJson.poolLabel === "string" ? row.metadataJson.poolLabel : null;
    const nestedMetadata =
      typeof row.metadataJson.metadata === "object" && row.metadataJson.metadata !== null
        ? (row.metadataJson.metadata as Record<string, unknown>)
        : null;
    const storedPoolAddress =
      typeof row.metadataJson.underlyingPoolAddress === "string"
        ? normalizeAddress(row.metadataJson.underlyingPoolAddress)
        : nestedMetadata && typeof nestedMetadata.poolAddress === "string"
          ? normalizeAddress(nestedMetadata.poolAddress)
          : null;
    const derivedPoolLabel = official ? derivePoolLabelFromStrategyName(official.name) : storedPoolLabel;
    const normalizedStoredPoolLabel = normalizePoolLabel(storedPoolLabel);
    const normalizedDerivedPoolLabel = normalizePoolLabel(derivedPoolLabel);

    // Resolve primaryPoolId with strict priority:
    //   1. Official Mellow strategy: use its hard-coded underlyingPoolAddress.
    //   2. Stored underlying pool address from strategy metadata.
    //   3. Existing primaryPoolId (set at upsert time from on-chain metadata).
    //   4. Label-only lookup (last resort, may collide across densities).
    const officialPoolId = official
      ? (poolIdByAddress.get(official.underlyingPoolAddress) ?? null)
      : null;
    const storedAddressPoolId = storedPoolAddress
      ? (poolIdByAddress.get(storedPoolAddress) ?? null)
      : null;
    const labelPoolId =
      (normalizedStoredPoolLabel ? (poolIdByLabel.get(normalizedStoredPoolLabel) ?? null) : null) ??
      (normalizedDerivedPoolLabel ? (poolIdByLabel.get(normalizedDerivedPoolLabel) ?? null) : null);
    const primaryPoolId =
      officialPoolId ??
      storedAddressPoolId ??
      row.primaryPoolId ??
      labelPoolId;

    return {
      row,
      wrapperAddress,
      official,
      stakingRewardsAddress: official?.stakingRewardsAddress ?? stakingRewardsAddress,
      poolLabel: derivedPoolLabel,
      primaryPoolId,
    };
  });

  await Promise.all(syncTargets.flatMap((target) => {
    const strategyLabel = target.official?.name ?? target.row.label;
    const strategyMetadata = {
      ...(target.row.metadataJson ?? {}),
      poolLabel: target.poolLabel,
      width: target.official?.width ?? target.row.metadataJson.width ?? null,
      underlyingPoolAddress:
        target.official?.underlyingPoolAddress ??
        normalizeAddress(typeof target.row.metadataJson.underlyingPoolAddress === "string"
          ? target.row.metadataJson.underlyingPoolAddress
          : null),
      stakingRewardsAddress: target.stakingRewardsAddress,
      source: target.official ? MELLOW_SOURCE : "analysis_engine",
      sourceReference: target.official ? MELLOW_SOURCE_REFERENCE : "phase_pools",
      confidence: target.official ? "high" : (typeof target.row.metadataJson.confidence === "string"
        ? target.row.metadataJson.confidence
        : null),
    } satisfies Record<string, unknown>;

    return [
      target.wrapperAddress
        ? db
          .update(strategies)
          .set({
            label: strategyLabel,
            stakingRewardsAddress: target.stakingRewardsAddress,
            primaryPoolId: target.primaryPoolId,
            metadataJson: strategyMetadata,
            updatedAt: new Date(),
          })
          .where(and(eq(strategies.id, target.row.id), eq(strategies.chainId, input.chainId)))
        : null,
      target.wrapperAddress
        ? db
          .insert(protocolContracts)
          .values({
            chainId: input.chainId,
            address: target.wrapperAddress,
            protocol: "mellow",
            contractType: "mellow_wrapper",
            source: target.official ? MELLOW_SOURCE : "analysis_engine",
            sourceReference: target.official ? MELLOW_SOURCE_REFERENCE : "phase_pools",
            metadataJson: {
              strategyId: target.row.id,
              strategyLabel,
              poolLabel: target.poolLabel,
              primaryPoolId: target.primaryPoolId,
              underlyingPoolAddress: target.official?.underlyingPoolAddress ?? null,
              stakingRewardsAddress: target.stakingRewardsAddress,
              width: target.official?.width ?? null,
              confidence: target.official ? "high" : null,
            },
          })
          .onConflictDoUpdate({
            target: [protocolContracts.chainId, protocolContracts.address],
            set: {
              protocol: "mellow",
              contractType: "mellow_wrapper",
              source: target.official ? MELLOW_SOURCE : "analysis_engine",
              sourceReference: target.official ? MELLOW_SOURCE_REFERENCE : "phase_pools",
              metadataJson: {
                strategyId: target.row.id,
                strategyLabel,
                poolLabel: target.poolLabel,
                primaryPoolId: target.primaryPoolId,
                underlyingPoolAddress: target.official?.underlyingPoolAddress ?? null,
                stakingRewardsAddress: target.stakingRewardsAddress,
                width: target.official?.width ?? null,
                confidence: target.official ? "high" : null,
              },
              updatedAt: new Date(),
            },
          })
        : null,
      target.stakingRewardsAddress
        ? db
          .insert(protocolContracts)
          .values({
            chainId: input.chainId,
            address: target.stakingRewardsAddress,
            protocol: "mellow",
            contractType: "mellow_staking_rewards",
            source: target.official ? MELLOW_SOURCE : "analysis_engine",
            sourceReference: target.official ? MELLOW_SOURCE_REFERENCE : "phase_pools",
            metadataJson: {
              strategyId: target.row.id,
              strategyLabel,
              wrapperAddress: target.wrapperAddress,
              poolLabel: target.poolLabel,
              primaryPoolId: target.primaryPoolId,
              underlyingPoolAddress: target.official?.underlyingPoolAddress ?? null,
              width: target.official?.width ?? null,
              confidence: target.official ? "high" : null,
            },
          })
          .onConflictDoUpdate({
            target: [protocolContracts.chainId, protocolContracts.address],
            set: {
              protocol: "mellow",
              contractType: "mellow_staking_rewards",
              source: target.official ? MELLOW_SOURCE : "analysis_engine",
              sourceReference: target.official ? MELLOW_SOURCE_REFERENCE : "phase_pools",
              metadataJson: {
                strategyId: target.row.id,
                strategyLabel,
                wrapperAddress: target.wrapperAddress,
                poolLabel: target.poolLabel,
                primaryPoolId: target.primaryPoolId,
                underlyingPoolAddress: target.official?.underlyingPoolAddress ?? null,
                width: target.official?.width ?? null,
                confidence: target.official ? "high" : null,
              },
              updatedAt: new Date(),
            },
          })
        : null,
    ].filter(Boolean);
  }));

  return {
    strategyCount: strategyRows.length,
    officialStrategyCount: syncTargets.filter((target) => Boolean(target.official)).length,
    linkedPoolCount: syncTargets.filter((target) => Boolean(target.primaryPoolId)).length,
    stakingRewardsCount: syncTargets.filter((target) => Boolean(target.stakingRewardsAddress)).length,
  };
}