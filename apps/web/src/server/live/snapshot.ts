import type { Address } from "viem";

import { NATIVE_TOKEN_ADDRESS, nativePriceToken } from "@/chains/chains";
import { getRedisClient } from "@/server/cache/redis";
import { listProtocolContracts } from "@/server/protocols/registry";

import { readLiveLocks, type LiveLock, type LiveLocksResult, type LiveRelayReward } from "./locks";
import { readLatestBlock } from "./multicall";
import { createDurableLastGoodStore } from "./persistedStore";
import { readLivePositions, type LiveGaugeEmissions, type LivePosition, type LivePositionsResult } from "./positions";
import { loadTokenInfo, unvaluedReasonCodes, valuePositions, type PositionValuation, type TokenInfo } from "./valuation";
import { readLiveBasicPositions, type LiveBasicPosition, type LiveBasicPositionsResult } from "./basicPools";
import { readIdleTokens, readLiveTokenBalances, type LiveBalancesResult } from "./balances";

export const LIVE_SNAPSHOT_TTL_MS = 45_000;
/**
 * Longest wait for one chain's live read. Past it the read counts as failed: the last good copy
 * (or "unavailable") is returned, so one stalled network cannot hold the other chains' answers.
 */
export const LIVE_SNAPSHOT_DEADLINE_MS = 20_000;
const LAST_GOOD_TTL_SECONDS = 24 * 60 * 60;
/** How long a fallback copy is protected from a read that fails in ways it did not. */
export const LAST_GOOD_PROTECT_MS = 60 * 60 * 1000;

export type LiveSnapshot = {
  chainId: number;
  walletAddress: string;
  blockNumber: string;
  blockTimestamp: string | null;
  capturedAt: string;
  positions: Array<LivePosition & { valuation: PositionValuation }>;
  locks: LiveLock[];
  gaugeEmissions?: LiveGaugeEmissions[];
  /** Claimable Autopilot Relay rewards. */
  relayRewards?: LiveRelayReward[];
  /** Tokens needed to value pending amounts, keyed by lowercase address. */
  tokenInfo?: Record<string, TokenInfo>;
  /** Absent in fallbacks persisted before basic positions were part of the snapshot. */
  basicPositions?: LiveBasicPosition[];
  /** The wallet's raw balance of each idle token, by lowercase address; absent in older fallbacks. */
  walletBalances?: Record<string, string>;
  /** When a balance comes from an earlier read because this one failed: that read's time, by token. */
  walletBalancesAsOf?: Record<string, string>;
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
  /** Deadline of one live read (default `LIVE_SNAPSHOT_DEADLINE_MS`). */
  deadlineMs?: number;
  /** Fresh-snapshot cache (short TTL). */
  cache?: SnapshotStore;
  /** Last successfully computed snapshot (long TTL), used when the RPC fails. */
  lastGood?: SnapshotStore;
  readBlock?: (chainId: number) => Promise<{ number: bigint; timestamp: Date | null }>;
  readPositions?: (input: { chainId: number; walletAddress: string; block: bigint }) => Promise<LivePositionsResult>;
  readLocks?: (input: { chainId: number; walletAddress: string; block: bigint }) => Promise<LiveLocksResult>;
  loadInfo?: typeof loadTokenInfo;
  readBasicPositions?: (input: { chainId: number; walletAddress: string; block: bigint }) => Promise<LiveBasicPositionsResult>;
  /** Tokens whose wallet balance is read: those the analysis left idle in pools. */
  readIdleTokens?: (input: { chainId: number; walletAddress: string }) => Promise<string[]>;
  readBalances?: (input: { chainId: number; walletAddress: string; block: bigint; tokens: string[] }) => Promise<LiveBalancesResult>;
};

/** Process-local copies, expired with their store's TTL and capped so wallets do not accumulate. */
const memory = new Map<string, { entry: StoredSnapshot; expiresAt: number }>();
export const MAX_LOCAL_SNAPSHOTS = 500;

function readLocal(key: string) {
  const local = memory.get(key);
  if (!local) return null;
  if (local.expiresAt > Date.now()) return local.entry;
  memory.delete(key);
  return null;
}

function writeLocal(key: string, entry: StoredSnapshot, ttlSeconds: number) {
  memory.delete(key);
  const now = Date.now();
  for (const [other, local] of memory) if (local.expiresAt <= now) memory.delete(other);
  while (memory.size >= MAX_LOCAL_SNAPSHOTS) memory.delete(memory.keys().next().value!);
  memory.set(key, { entry, expiresAt: now + ttlSeconds * 1000 });
}
const inFlight = new Map<string, Promise<LiveSnapshotResult>>();

/** Memory-first store; Redis is best effort, a dead Redis never fails a read. */
export function createDefaultStore(prefix: string, ttlSeconds: number): SnapshotStore {
  return {
    async get(key) {
      const local = readLocal(`${prefix}:${key}`);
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
      writeLocal(`${prefix}:${key}`, value, ttlSeconds);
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

/**
 * Balances this read could not get keep the last good ones, dated with the read that got them:
 * an outage must not bring back idle funds an earlier read already saw leave. `failed` null
 * means the idle tokens could not even be listed, so every last good balance stands.
 */
function carryBalances(snapshot: LiveSnapshot, failed: string[] | null, previous: LiveSnapshot | null): LiveSnapshot {
  const before = previous?.walletBalances ?? {};
  const tokens = failed ?? Object.keys(before);
  const carried = tokens.filter((token) => before[token] !== undefined);
  if (carried.length === 0) return snapshot;
  return {
    ...snapshot,
    walletBalances: { ...snapshot.walletBalances, ...Object.fromEntries(carried.map((token) => [token, before[token]!])) },
    walletBalancesAsOf: {
      ...snapshot.walletBalancesAsOf,
      ...Object.fromEntries(carried.map((token) => [token, previous!.walletBalancesAsOf?.[token] ?? previous!.capturedAt])),
    },
  };
}

/** The last good snapshot with the balances this read did get, each dated with this read. */
function keepReadBalances(previous: StoredSnapshot, read: LiveSnapshot): StoredSnapshot {
  const tokens = Object.keys(read.walletBalances ?? {});
  if (tokens.length === 0) return previous;
  return {
    ...previous,
    snapshot: {
      ...previous.snapshot,
      walletBalances: { ...previous.snapshot.walletBalances, ...read.walletBalances },
      walletBalancesAsOf: { ...previous.snapshot.walletBalancesAsOf, ...Object.fromEntries(tokens.map((token) => [token, read.capturedAt])) },
    },
  };
}

async function compute(input: { chainId: number; walletAddress: string }, deps: LiveSnapshotDeps, nowMs: number): Promise<{ snapshot: LiveSnapshot; failedBalances: string[] | null }> {
  const readBlock = deps.readBlock ?? readLatestBlock;
  const { number: block, timestamp } = await readBlock(input.chainId);
  const args = { chainId: input.chainId, walletAddress: input.walletAddress, block };
  // One pinned block for the whole snapshot keeps positions, locks and prices consistent.
  // Injected readers mean no live environment, so nothing else is read behind the caller's back.
  const readBasic = deps.readBasicPositions
    ?? (deps.readPositions ? async () => ({ positions: [], reasonCodes: [] }) : readLiveBasicPositions);
  const idleTokens = deps.readIdleTokens ?? (deps.readPositions ? async () => [] : readIdleTokens);
  const readBalances = async () => {
    const tokens = await idleTokens(input).catch(() => null);
    if (tokens === null) return { balances: {}, reasonCodes: ["idle_tokens_unavailable"], failed: null, listed: [] as string[] };
    if (tokens.length === 0) return { balances: {}, reasonCodes: [], failed: [] as string[], listed: [] as string[] };
    const read = await (deps.readBalances ?? readLiveTokenBalances)({ ...args, tokens });
    const listed = tokens.map((token) => token.toLowerCase());
    return { ...read, listed, failed: listed.filter((token) => read.balances[token] === undefined) };
  };
  const [positions, locks, basic, balances] = await Promise.all([
    (deps.readPositions ?? readLivePositions)(args),
    (deps.readLocks ?? readLiveLocks)(args),
    readBasic(args),
    readBalances(),
  ]);
  // Pool tokens plus what pending emissions and lock balances are denominated in (each protocol
  // version has its own AERO, priced separately: FR-009).
  const lockTokens = new Map(
    listProtocolContracts({ chainId: input.chainId })
      .filter((entry) => entry.role === "aero_token" && (locks.locks.some((lock) => lock.protocolVersion === entry.protocolVersion)
        // Basic gauges pay the new AERO.
        || (basic.positions.length > 0 && entry.protocolVersion === "aero")))
      .map((entry) => [entry.protocolVersion as string, entry.address as Address]),
  );
  const relayRewards = locks.relayRewards ?? [];
  const rewardTokens = [
    ...positions.positions.flatMap((p) => (p.rewardToken ? [p.rewardToken] : [])),
    ...relayRewards.map((reward) => reward.token),
  ];
  const basicTokens = basic.positions.flatMap((p) => [p.token0, p.token1]);
  // The current AERO price is always read: the AERO break-even compares with it (spec 018 FR-005).
  const aeroPriceTokens = listProtocolContracts({ chainId: input.chainId, role: "aero_token" })
    .filter((entry) => entry.protocolVersion === "aero")
    .map((entry) => entry.address as Address);
  // Idle tokens too, so a balance held outside any position can be shown in units and USD; the
  // native coin has no contract to read (its price token is named by the chain configuration).
  const nativeStandIn = balances.listed.includes(NATIVE_TOKEN_ADDRESS) ? nativePriceToken(input.chainId) : null;
  const idleInfoTokens = [...balances.listed.filter((token) => token !== NATIVE_TOKEN_ADDRESS), ...(nativeStandIn ? [nativeStandIn] : [])] as Address[];
  const tokens = [...new Set([...positions.positions.flatMap((p) => [p.token0, p.token1]), ...basicTokens, ...rewardTokens, ...lockTokens.values(), ...aeroPriceTokens, ...idleInfoTokens]
    .map((token) => token.toLowerCase() as Address))];
  const info = await (deps.loadInfo ?? loadTokenInfo)({ chainId: input.chainId, tokens, block });
  const valuations = valuePositions(positions.positions, info);
  const rewards = [
    ...positions.positions.flatMap((p) => (p.rewardToken && p.pendingEmissionsRaw !== null ? [{ token: p.rewardToken, amountRaw: p.pendingEmissionsRaw }] : [])),
    ...(positions.gaugeEmissions ?? []).flatMap((e) => (e.rewardToken ? [{ token: e.rewardToken, amountRaw: e.amountRaw }] : [])),
    ...relayRewards,
  ];
  const valuationCodes = [
    ...valuations.flatMap((v) => v.reasonCodes),
    ...unvaluedReasonCodes({ locks: locks.locks, lockTokens, rewards, infoByToken: info }),
  ];
  const reasonCodes = new Set([...positions.reasonCodes, ...locks.reasonCodes, ...basic.reasonCodes, ...balances.reasonCodes, ...valuationCodes]);

  const snapshot: LiveSnapshot = {
    chainId: input.chainId,
    walletAddress: input.walletAddress.toLowerCase(),
    blockNumber: block.toString(),
    blockTimestamp: timestamp ? timestamp.toISOString() : null,
    capturedAt: new Date(nowMs).toISOString(),
    positions: positions.positions.map((p, i) => ({ ...p, valuation: valuations[i] })),
    locks: locks.locks,
    gaugeEmissions: positions.gaugeEmissions ?? [],
    relayRewards,
    tokenInfo: Object.fromEntries(info),
    basicPositions: basic.positions,
    walletBalances: balances.balances,
    coverage: positions.coverage === "full" && locks.coverage === "full" && basic.reasonCodes.length === 0
      && balances.reasonCodes.length === 0 && valuationCodes.length === 0 ? "full" : "partial",
    reasonCodes: [...reasonCodes].sort(),
  };
  return { snapshot, failedBalances: balances.failed };
}

/**
 * The fresh cached snapshot of a wallet, if another request already read it; never starts a live read.
 */
export async function peekLiveSnapshot(
  input: { chainId: number; walletAddress: string },
  deps: Pick<LiveSnapshotDeps, "now" | "ttlMs" | "cache"> = {},
): Promise<LiveSnapshotResult | null> {
  const now = deps.now ?? Date.now;
  const ttlMs = deps.ttlMs ?? LIVE_SNAPSHOT_TTL_MS;
  const cache = deps.cache ?? createDefaultStore("fresh", Math.ceil(ttlMs / 1000));
  const cached = await cache.get(`${input.chainId}:${input.walletAddress.toLowerCase()}`);
  if (!cached || now() - cached.storedAt >= ttlMs) return null;
  return { status: "ok", source: "cache", snapshot: cached.snapshot, ageSeconds: Math.round((now() - cached.storedAt) / 1000) };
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
  const lastGood = deps.lastGood ?? createDurableLastGoodStore(createDefaultStore("good", LAST_GOOD_TTL_SECONDS));
  const key = `${input.chainId}:${input.walletAddress.toLowerCase()}`;

  const cached = await cache.get(key);
  if (cached && now() - cached.storedAt < ttlMs) {
    return { status: "ok", source: "cache", snapshot: cached.snapshot, ageSeconds: Math.round((now() - cached.storedAt) / 1000) };
  }

  const pending = inFlight.get(key);
  if (pending) return pending;

  const run = (async (): Promise<LiveSnapshotResult> => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      // A read that misses the deadline is dropped: nothing it returns later is stored.
      const deadline = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("live_read_timeout")), deps.deadlineMs ?? LIVE_SNAPSHOT_DEADLINE_MS);
      });
      const computed = await Promise.race([compute(input, deps, now()), deadline]);
      const previous = await lastGood.get(key);
      const snapshot = computed.failedBalances === null || computed.failedBalances.length > 0
        ? carryBalances(computed.snapshot, computed.failedBalances, previous?.snapshot ?? null)
        : computed.snapshot;
      const stored = { storedAt: now(), snapshot };
      // A read can succeed with sections missing; it must not replace a more complete fallback.
      // The protection is time-bound so the fallback cannot drift arbitrarily far from reality.
      const degraded = previous !== null
        && stored.storedAt - previous.storedAt < LAST_GOOD_PROTECT_MS
        && snapshot.reasonCodes.some((code) => !(previous.snapshot.reasonCodes ?? []).includes(code));
      // Balances are kept per token: a read that is not saved whole still updates every balance it
      // did get, so a later failure never carries an older balance than the latest one seen.
      const kept = degraded ? keepReadBalances(previous!, computed.snapshot) : stored;
      await Promise.all([cache.set(key, stored), kept === previous ? null : lastGood.set(key, kept)]);
      return { status: "ok", source: "live", snapshot, ageSeconds: 0 };
    } catch (error) {
      const message = error instanceof Error ? error.message.slice(0, 120) : "live_read_failed";
      const previous = await lastGood.get(key);
      if (previous) {
        return { status: "stale", source: "last_good", snapshot: previous.snapshot, ageSeconds: Math.round((now() - previous.storedAt) / 1000), error: message };
      }
      return { status: "unavailable", error: message };
    } finally {
      clearTimeout(timer);
      inFlight.delete(key);
    }
  })();
  inFlight.set(key, run);
  return run;
}
