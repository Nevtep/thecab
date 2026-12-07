import { getAlchemyTokenMetadata } from "@/server/providers/alchemy/getTokenMetadata";
import { getLiveSnapshot, type LiveSnapshotResult } from "@/server/live/snapshot";
import {
  buildLiveProtocolPositions,
  liveBlockReasonCodes,
  summarizeLiveProtocolBlock,
  type LiveManualPositionArtifacts,
  type LiveTokenMetadata,
} from "@/server/protocol-positions/buildLiveProtocolPositions";
import { readMellowStrategyPositions } from "@/server/protocol-positions/readMellowStrategyPositions";
import type {
  OverviewProtocolPosition,
  OverviewProtocolPositionsBlock,
} from "@/server/protocol-positions/protocolPositions.types";

type WalletTokenRecord = Record<string, unknown>;
type MellowResult = Awaited<ReturnType<typeof readMellowStrategyPositions>>;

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
  readMellow?: typeof readMellowStrategyPositions;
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
    walletTokens: WalletTokenRecord[];
    now?: Date;
  },
  deps: DetectProtocolPositionsDeps = {},
): Promise<DetectProtocolPositionsResult> {
  const now = input.now ?? new Date();
  const snapshotResult = await (deps.getSnapshot ?? getLiveSnapshot)({ chainId: input.chainId, walletAddress: input.walletAddress });

  const mellow = await (deps.readMellow ?? readMellowStrategyPositions)({
    walletAddress: input.walletAddress,
    chainId: input.chainId,
    walletTokens: input.walletTokens,
    now,
  }).catch(() => null);

  if (snapshotResult.status === "unavailable") {
    const rows = mellow?.rows ?? [];
    return {
      block: {
        source: "partial_fallback",
        coverageStatus: "partial",
        coverageReasonCodes: null,
        rows,
        summary: summarizeLiveProtocolBlock(rows, now),
      },
      providerPartial: true,
      liveReadAgeSeconds: null,
      artifacts: { manualCurrentState: null, mellowCurrentState: mellow?.artifacts ?? null },
    };
  }

  const snapshot = snapshotResult.snapshot;
  const stale = snapshotResult.status === "stale";
  const addresses = [...new Set(snapshot.positions.flatMap((p) => [p.token0, p.token1, ...(p.rewardToken ? [p.rewardToken] : [])].map((address) => address.toLowerCase())))];
  const lookup = deps.getTokenMetadata ?? (async (address: string, chainId: number) => getAlchemyTokenMetadata(address, chainId));
  const settled = await Promise.allSettled(addresses.map((address) => lookup(address, input.chainId)));
  const tokenMetadata = new Map<string, LiveTokenMetadata>();
  settled.forEach((result, i) => {
    tokenMetadata.set(addresses[i], result.status === "fulfilled" ? { symbol: result.value.symbol ?? null, decimals: result.value.decimals ?? null } : { symbol: null, decimals: null });
  });

  const built = buildLiveProtocolPositions({ snapshot, tokenMetadata, stale });
  const rowsByKey = new Map<string, OverviewProtocolPosition>([...built.rows, ...(mellow?.rows ?? [])].map((row) => [row.positionKey, row]));
  const rows = [...rowsByKey.values()].sort((left, right) => {
    const l = left.valueUsd ?? -1;
    const r = right.valueUsd ?? -1;
    return r !== l ? r - l : left.label.localeCompare(right.label);
  });
  const reasonCodes = liveBlockReasonCodes(rows, snapshot.reasonCodes);
  // A failed strategy read hides exposure just as a failed position read does.
  const incomplete = built.providerPartial || stale || !mellow || Boolean(mellow.providerPartial);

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
    artifacts: { manualCurrentState: built.artifacts, mellowCurrentState: mellow?.artifacts ?? null },
  };
}
