import { getAlchemyTokenMetadata } from "@/server/providers/alchemy/getTokenMetadata";
import { getLiveSnapshot, type LiveSnapshotResult } from "@/server/live/snapshot";
import {
  buildLiveProtocolPositions,
  liveBlockReasonCodes,
  summarizeLiveProtocolBlock,
  type LiveManualPositionArtifacts,
  type LiveTokenMetadata,
} from "@/server/protocol-positions/buildLiveProtocolPositions";
import { listProtocolContracts } from "@/server/protocols/registry";
import type { ReadMellowStrategyPositionsResult } from "@/server/protocol-positions/readMellowStrategyPositions";
import type {
  OverviewProtocolPosition,
  OverviewProtocolPositionsBlock,
} from "@/server/protocol-positions/protocolPositions.types";

type MellowResult = ReadMellowStrategyPositionsResult;

export type DetectProtocolPositionsResult = {
  block: OverviewProtocolPositionsBlock;
  providerPartial: boolean;
  /** Age of the live read behind the block; `null` when no live data was available. */
  liveReadAgeSeconds: number | null;
  artifacts: {
    manualCurrentState: LiveManualPositionArtifacts | null;
    mellowCurrentState: MellowResult["artifacts"] | null;
  };
};

export type DetectProtocolPositionsDeps = {
  getSnapshot?: (input: { chainId: number; walletAddress: string }) => Promise<LiveSnapshotResult>;
  getTokenMetadata?: (address: string, chainId: number) => Promise<{ symbol: string | null; decimals: number | null }>;
};

/**
 * Current protocol positions come from live on-chain reads (the shared current-state reader);
 * no provider history or provider DeFi-position payloads are involved. When the live read is
 * unavailable the block is an explicit partial fallback with no rows, never a fabricated list.
 */
export async function detectProtocolPositions(
  input: {
    walletAddress: string;
    chainId: number;
    now?: Date;
  },
  deps: DetectProtocolPositionsDeps = {},
): Promise<DetectProtocolPositionsResult> {
  const now = input.now ?? new Date();
  const snapshotResult = await (deps.getSnapshot ?? getLiveSnapshot)({ chainId: input.chainId, walletAddress: input.walletAddress });

  if (snapshotResult.status === "unavailable") {
    return {
      block: {
        source: "partial_fallback",
        coverageStatus: "partial",
        coverageReasonCodes: null,
        rows: [],
        summary: summarizeLiveProtocolBlock([], now),
      },
      providerPartial: true,
      liveReadAgeSeconds: null,
      artifacts: { manualCurrentState: null, mellowCurrentState: null },
    };
  }

  const snapshot = snapshotResult.snapshot;
  const stale = snapshotResult.status === "stale";
  // Fallback snapshots persisted before strategies were part of them have none.
  const strategies = snapshot.strategies ?? [];
  const addresses = [...new Set([
    ...snapshot.positions.flatMap((p) => [p.token0, p.token1, ...(p.rewardToken ? [p.rewardToken] : [])]),
    ...(snapshot.basicPositions ?? []).flatMap((p) => [p.token0, p.token1]),
    // Basic gauges pay the new AERO.
    ...(snapshot.basicPositions?.length
      ? listProtocolContracts({ chainId: input.chainId })
        .filter((entry) => entry.role === "aero_token" && entry.protocolVersion === "aero")
        .map((entry) => entry.address)
      : []),
  ].map((address) => address.toLowerCase()))];
  const lookup = deps.getTokenMetadata ?? (async (address: string, chainId: number) => getAlchemyTokenMetadata(address, chainId));
  const settled = await Promise.allSettled(addresses.map((address) => lookup(address, input.chainId)));
  const tokenMetadata = new Map<string, LiveTokenMetadata>();
  settled.forEach((result, i) => {
    tokenMetadata.set(addresses[i], result.status === "fulfilled" ? { symbol: result.value.symbol ?? null, decimals: result.value.decimals ?? null } : { symbol: null, decimals: null });
  });

  const built = buildLiveProtocolPositions({ snapshot, tokenMetadata, stale });
  const rowsByKey = new Map<string, OverviewProtocolPosition>([...built.rows, ...strategies.map((strategy) => strategy.row)].map((row) => [row.positionKey, row]));
  const rows = [...rowsByKey.values()].sort((left, right) => {
    const l = left.valueUsd ?? -1;
    const r = right.valueUsd ?? -1;
    return r !== l ? r - l : left.label.localeCompare(right.label);
  });
  const reasonCodes = liveBlockReasonCodes(rows, snapshot.reasonCodes);
  // A failed strategy read hides exposure just as a failed position read does.
  const strategiesIncomplete = snapshot.reasonCodes.some((code) => code.startsWith("strategy_"));
  const basicIncomplete = snapshot.reasonCodes.some((code) => code.startsWith("basic_position"));
  const incomplete = built.providerPartial || stale || strategiesIncomplete || basicIncomplete;

  return {
    block: {
      source: "recent_provider_data",
      coverageStatus: incomplete
        ? "partial"
        : rows.length === 0 ? "unknown" : rows.every((row) => row.coverageStatus === "full") ? "full" : "partial",
      coverageReasonCodes: reasonCodes.length > 0 ? reasonCodes : null,
      rows,
      summary: summarizeLiveProtocolBlock(rows, new Date(snapshot.capturedAt)),
    },
    providerPartial: incomplete,
    liveReadAgeSeconds: snapshotResult.ageSeconds,
    artifacts: { manualCurrentState: built.artifacts, // A failed read is not recorded as "no strategies".
    mellowCurrentState: strategiesIncomplete && strategies.length === 0 ? null : {
      wrappers: strategies.map((strategy) => strategy.wrapper),
      priceAddresses: [...new Set(strategies.flatMap((strategy) => [strategy.wrapper.token0Address, strategy.wrapper.token1Address]))],
    } },
  };
}
