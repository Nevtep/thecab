import { getRedisClient } from "@/server/cache/redis";

import { readLiveLocks, type LiveLock, type LiveLocksResult } from "./locks";
import { readBlockTimestamp, readLatestBlockNumber } from "./multicall";
import { readLivePositions, type LivePosition, type LivePositionsResult } from "./positions";
import { loadTokenInfo, valuePositions, type PositionValuation } from "./valuation";

export const LIVE_SNAPSHOT_TTL_MS = 45_000;
const LAST_GOOD_TTL_SECONDS = 24 * 60 * 60;

export type LiveSnapshot = {
  chainId: number;
  walletAddress: string;
  blockNumber: string;
  blockTimestamp: string | null;
  capturedAt: string;
  positions: Array<LivePosition & { valuation: PositionValuation }>;
  locks: LiveLock[];
  /** Strategy exposures are wired in T8 (wallet tokens come from Alchemy); empty until then. */
  strategies: unknown[];
  coverage: "full" | "partial";
  reasonCodes: string[];
};

export type LiveSnapshotResult =
  | { status: "ok"; source: "live" | "cache"; snapshot: LiveSnapshot; ageSeconds: number }
  | { status: "stale"; source: "last_good"; snapshot: LiveSnapshot; ageSeconds: number; error: string }
  | { status: "unavailable"; error: string };

type StoredSnapshot = { storedAt: number; snapshot: LiveSnapshot };

export type SnapshotStore = {
  get(key: string): Promise<StoredSnapshot | null>;
  set(key: string, value: StoredSnapshot): Promise<void>;
};

export type LiveSnapshotDeps = {
  now?: () => number;
  ttlMs?: number;
  /** Fresh-snapshot cache (short TTL). */
  cache?: SnapshotStore;
  /** Last successfully computed snapshot (long TTL), used when the RPC fails. */
  lastGood?: SnapshotStore;
  readBlock?: (chainId: number) => Promise<{ number: bigint; timestamp: Date | null }>;
  readPositions?: (input: { chainId: number; walletAddress: string; block: bigint }) => Promise<LivePositionsResult>;
  readLocks?: (input: { chainId: number; walletAddress: string; block: bigint }) => Promise<LiveLocksResult>;
  loadInfo?: typeof loadTokenInfo;
};

const memory = new Map<string, StoredSnapshot>();
const inFlight = new Map<string, Promise<LiveSnapshotResult>>();

/** Memory-first store; Redis is best effort, a dead Redis never fails a read. */
export function createDefaultStore(prefix: string, ttlSeconds: number): SnapshotStore {
  return {
    async get(key) {
      const local = memory.get(`${prefix}:${key}`);
      if (local) return local;
      try {
        const redis = getRedisClient();
        const remote = redis ? await redis.get<StoredSnapshot>(`live:${prefix}:${key}`) : null;
        return remote ?? null;
      } catch {
        return null;
      }
    },
    async set(key, value) {
      memory.set(`${prefix}:${key}`, value);
      try {
        const redis = getRedisClient();
        if (redis) await redis.set(`live:${prefix}:${key}`, value, { ex: ttlSeconds });
      } catch {
        // best effort
      }
    },
  };
}

export function clearLiveSnapshotMemoryForTests() {
  memory.clear();
  inFlight.clear();
}

async function compute(input: { chainId: number; walletAddress: string }, deps: LiveSnapshotDeps, nowMs: number): Promise<LiveSnapshot> {
  const readBlock = deps.readBlock ?? (async (chainId: number) => {
    const number = await readLatestBlockNumber(chainId);
    return { number, timestamp: await readBlockTimestamp(chainId, number).catch(() => null) };
  });
  const { number: block, timestamp } = await readBlock(input.chainId);
  const args = { chainId: input.chainId, walletAddress: input.walletAddress, block };
  // One pinned block for the whole snapshot keeps positions, locks and prices consistent.
  const [positions, locks] = await Promise.all([
    (deps.readPositions ?? readLivePositions)(args),
    (deps.readLocks ?? readLiveLocks)(args),
  ]);
  const tokens = [...new Set(positions.positions.flatMap((p) => [p.token0, p.token1]))];
  const info = await (deps.loadInfo ?? loadTokenInfo)({ chainId: input.chainId, tokens, block });
  const valuations = valuePositions(positions.positions, info);
  const reasonCodes = new Set([...positions.reasonCodes, ...locks.reasonCodes, ...valuations.flatMap((v) => v.reasonCodes)]);

  return {
    chainId: input.chainId,
    walletAddress: input.walletAddress.toLowerCase(),
    blockNumber: block.toString(),
    blockTimestamp: timestamp ? timestamp.toISOString() : null,
    capturedAt: new Date(nowMs).toISOString(),
    positions: positions.positions.map((p, i) => ({ ...p, valuation: valuations[i] })),
    locks: locks.locks,
    strategies: [],
    coverage: positions.coverage === "full" && locks.coverage === "full" ? "full" : "partial",
    reasonCodes: [...reasonCodes].sort(),
  };
}

/**
 * Current on-chain state of a wallet. Fresh results are cached ~45 s per wallet/chain and concurrent
 * callers share one computation. If the RPC fails, the last good snapshot is returned flagged `stale`
 * with its age; with none, the result is `unavailable` — values are never fabricated.
 */
export async function getLiveSnapshot(input: { chainId: number; walletAddress: string }, deps: LiveSnapshotDeps = {}): Promise<LiveSnapshotResult> {
  const now = deps.now ?? Date.now;
  const ttlMs = deps.ttlMs ?? LIVE_SNAPSHOT_TTL_MS;
  const cache = deps.cache ?? createDefaultStore("fresh", Math.ceil(ttlMs / 1000));
  const lastGood = deps.lastGood ?? createDefaultStore("good", LAST_GOOD_TTL_SECONDS);
  const key = `${input.chainId}:${input.walletAddress.toLowerCase()}`;

  const cached = await cache.get(key);
  if (cached && now() - cached.storedAt < ttlMs) {
    return { status: "ok", source: "cache", snapshot: cached.snapshot, ageSeconds: Math.round((now() - cached.storedAt) / 1000) };
  }

  const pending = inFlight.get(key);
  if (pending) return pending;

  const run = (async (): Promise<LiveSnapshotResult> => {
    try {
      const snapshot = await compute(input, deps, now());
      const stored = { storedAt: now(), snapshot };
      await Promise.all([cache.set(key, stored), lastGood.set(key, stored)]);
      return { status: "ok", source: "live", snapshot, ageSeconds: 0 };
    } catch (error) {
      const message = error instanceof Error ? error.message.slice(0, 120) : "live_read_failed";
      const previous = await lastGood.get(key);
      if (previous) {
        return { status: "stale", source: "last_good", snapshot: previous.snapshot, ageSeconds: Math.round((now() - previous.storedAt) / 1000), error: message };
      }
      return { status: "unavailable", error: message };
    } finally {
      inFlight.delete(key);
    }
  })();
  inFlight.set(key, run);
  return run;
}
