import assert from "node:assert/strict";
import test from "node:test";

import type { LiveBalancesResult } from "./balances";
import { clearLiveSnapshotMemoryForTests, createDefaultStore, getLiveSnapshot, LAST_GOOD_PROTECT_MS, MAX_LOCAL_SNAPSHOTS, type LiveSnapshotDeps, type SnapshotStore } from "./snapshot";

const WALLET = "0x00000000000000000000000000000000000000AA";

function store(): SnapshotStore & { entries: Map<string, unknown> } {
  const entries = new Map<string, unknown>();
  return { entries, get: async (k) => (entries.get(k) as never) ?? null, set: async (k, v) => { entries.set(k, v); } };
}

function deps(over: Partial<LiveSnapshotDeps> & { calls?: { block: number } } = {}): LiveSnapshotDeps {
  const calls = over.calls ?? { block: 0 };
  let clock = 1_000_000;
  return {
    now: () => clock,
    cache: store(), lastGood: store(),
    readBlock: async () => { calls.block += 1; clock += 10; return { number: 100n, timestamp: new Date("2026-12-06T00:00:00Z") }; },
    readPositions: async () => ({ positions: [], coverage: "full", reasonCodes: [] }),
    readLocks: async () => ({ locks: [], coverage: "full", reasonCodes: [] }),
    loadInfo: async () => new Map(),
    ...over,
  };
}

test("fresh snapshot is cached and concurrent callers share one computation", async () => {
  clearLiveSnapshotMemoryForTests();
  const calls = { block: 0 };
  const d = deps({ calls });
  const [a, b] = await Promise.all([getLiveSnapshot({ chainId: 8453, walletAddress: WALLET }, d), getLiveSnapshot({ chainId: 8453, walletAddress: WALLET }, d)]);
  assert.equal(calls.block, 1);
  assert.equal(a.status, "ok");
  assert.equal(b.status, "ok");
  const again = await getLiveSnapshot({ chainId: 8453, walletAddress: WALLET }, d);
  assert.equal(again.status === "ok" && again.source, "cache");
  assert.equal(calls.block, 1);
});

test("RPC failure returns the last good snapshot flagged stale with its age; none means unavailable", async () => {
  clearLiveSnapshotMemoryForTests();
  let fail = false;
  let clock = 1_000_000;
  const shared = { cache: store(), lastGood: store() };
  const d = deps({ ...shared, now: () => clock, readBlock: async () => { if (fail) throw new Error("rpc down"); return { number: 5n, timestamp: null }; } });
  const first = await getLiveSnapshot({ chainId: 8453, walletAddress: WALLET }, d);
  assert.equal(first.status, "ok");
  fail = true; clock += 120_000;
  const stale = await getLiveSnapshot({ chainId: 8453, walletAddress: WALLET }, d);
  assert.equal(stale.status, "stale");
  assert.equal(stale.status === "stale" && stale.ageSeconds, 120);

  clearLiveSnapshotMemoryForTests();
  const none = await getLiveSnapshot({ chainId: 8453, walletAddress: "0x00000000000000000000000000000000000000BB" }, deps({ readBlock: async () => { throw new Error("rpc down"); } }));
  assert.equal(none.status, "unavailable");
});

test("a partial section does not break the rest and its reason codes are surfaced", async () => {
  clearLiveSnapshotMemoryForTests();
  const r = await getLiveSnapshot({ chainId: 8453, walletAddress: WALLET }, deps({
    readLocks: async () => ({ locks: [], coverage: "partial", reasonCodes: ["locked_unavailable:aero"] }),
  }));
  assert.equal(r.status, "ok");
  if (r.status === "ok") {
    assert.equal(r.snapshot.coverage, "partial");
    assert.deepEqual(r.snapshot.reasonCodes, ["locked_unavailable:aero"]);
    assert.equal(r.snapshot.walletAddress, WALLET.toLowerCase());
  }
});

test("a dead Redis never fails a read (default store is best effort)", async () => {
  clearLiveSnapshotMemoryForTests();
  const r = await getLiveSnapshot({ chainId: 8453, walletAddress: WALLET }, { ...deps(), cache: undefined, lastGood: undefined });
  assert.equal(r.status, "ok");
});

test("a position that cannot be valued makes the snapshot partial", async () => {
  clearLiveSnapshotMemoryForTests();
  const position = { tokenId: "1", token0: "0x0000000000000000000000000000000000000d00", token1: "0x0000000000000000000000000000000000000d01", amount0: "5", amount1: "5", pendingFees: null };
  const r = await getLiveSnapshot({ chainId: 8453, walletAddress: WALLET }, deps({
    readPositions: async () => ({ positions: [position as never], coverage: "full", reasonCodes: [] }),
  }));
  assert.equal(r.status === "ok" && r.snapshot.coverage, "partial");
});

test("local copies expire with their TTL and are capped", async (t) => {
  clearLiveSnapshotMemoryForTests();
  let clock = 1_000_000;
  t.mock.method(Date, "now", () => clock);
  const local = createDefaultStore("test", 45);
  const entry = { storedAt: clock, snapshot: {} } as never;
  await local.set("a", entry);
  assert.ok(await local.get("a"));
  clock += 46_000;
  assert.equal(await local.get("a"), null);
  for (let i = 0; i <= MAX_LOCAL_SNAPSHOTS; i += 1) await local.set(`w${i}`, entry);
  assert.equal(await local.get("w0"), null);
  assert.ok(await local.get(`w${MAX_LOCAL_SNAPSHOTS}`));
});

test("a partially failed read does not replace a more complete fallback until it ages out", async () => {
  clearLiveSnapshotMemoryForTests();
  let clock = 1_000_000;
  let failure: string[] = [];
  let down = false;
  const d = deps({
    cache: store(), lastGood: store(), now: () => clock,
    readBlock: async () => { if (down) throw new Error("rpc down"); return { number: 5n, timestamp: null }; },
    readPositions: async () => ({ positions: [], coverage: failure.length ? "partial" : "full", reasonCodes: failure }),
  });
  const read = () => getLiveSnapshot({ chainId: 8453, walletAddress: WALLET }, d);
  const fallbackReasons = async () => {
    down = true; clock += 60_000;
    const r = await read();
    down = false; clock += 60_000;
    return r.status === "stale" ? r.snapshot.reasonCodes : null;
  };

  await read();
  failure = ["staked_enumeration_incomplete:aero"]; clock += 60_000;
  await read();
  assert.deepEqual(await fallbackReasons(), []);
  clock += LAST_GOOD_PROTECT_MS;
  await read();
  assert.deepEqual(await fallbackReasons(), ["staked_enumeration_incomplete:aero"]);
});

test("an unpriced lock makes the snapshot partial and keeps the valued fallback", async () => {
  clearLiveSnapshotMemoryForTests();
  let clock = 1_000_000;
  let priced = true;
  const memoryStore = () => { const m = new Map(); return { get: async (k: string) => m.get(k) ?? null, set: async (k: string, v: never) => { m.set(k, v); } }; };
  const lastGood = memoryStore();
  const d = deps({
    cache: memoryStore(), lastGood, now: () => clock,
    readLocks: async () => ({
      locks: [{ chainId: 8453, protocolVersion: "aerodrome" as const, votingEscrow: "0x00000000000000000000000000000000000000e5", tokenId: "7", lockedAmountRaw: "1000000000000000000", endTimestamp: "0", isPermanent: true, votingPowerRaw: "1", state: "normal", expired: false, reasonCodes: [] }],
      coverage: "full", reasonCodes: [],
    }),
    loadInfo: async ({ tokens }) => new Map(tokens.map((t) => [t.toLowerCase(), { decimals: 18, price: priced ? { usd: 2, lastUpdatedAt: null } : null }])),
  });
  const input = { chainId: 8453, walletAddress: "0x00000000000000000000000000000000000000cc" };
  const first = await getLiveSnapshot(input, d);
  assert.equal(first.status === "ok" && first.snapshot.coverage, "full");
  priced = false; clock += 60_000;
  const second = await getLiveSnapshot(input, d);
  assert.ok(second.status === "ok");
  assert.equal(second.snapshot.coverage, "partial");
  assert.match(second.snapshot.reasonCodes.join(), /^price_unavailable:0x/);
  assert.equal((await lastGood.get(`8453:${input.walletAddress}`))!.snapshot.reasonCodes.length, 0);
});

test("claimable Relay rewards travel with the snapshot, its token info and its stale fallback", async () => {
  clearLiveSnapshotMemoryForTests();
  const reward = { relay: "0x00000000000000000000000000000000000000f1" as const, token: "0x00000000000000000000000000000000000000e1" as const, amountRaw: "25" };
  let down = false;
  const requested: string[] = [];
  const shared = { cache: store(), lastGood: store() };
  let clock = 1_000_000;
  const d = deps({
    ...shared,
    now: () => clock,
    readBlock: async () => { if (down) throw new Error("rpc down"); return { number: 5n, timestamp: null }; },
    readLocks: async () => ({ locks: [], relayRewards: [reward], coverage: "full", reasonCodes: [] }),
    loadInfo: async ({ tokens }) => { requested.push(...tokens); return new Map(); },
  });
  const fresh = await getLiveSnapshot({ chainId: 8453, walletAddress: WALLET }, d);
  assert.ok(fresh.status === "ok");
  assert.deepEqual(fresh.status === "ok" && fresh.snapshot.relayRewards, [reward]);
  // Besides the reward token, the AERO price the break-even compares with (spec 018 FR-005).
  assert.deepEqual(requested, [reward.token, "0x3f5bf3edac59d650d8fdf9657a71f2f904a3a4ee"]);
  // Without decimals the amount cannot be shown as a confident total.
  assert.ok(fresh.status === "ok" && fresh.snapshot.reasonCodes.includes(`decimals_unavailable:${reward.token}`));

  down = true;
  clock += 120_000;
  const stale = await getLiveSnapshot({ chainId: 8453, walletAddress: WALLET }, d);
  assert.ok(stale.status === "stale" && stale.ageSeconds === 120);
  assert.deepEqual(stale.status === "stale" && stale.snapshot.relayRewards, [reward]);
});

test("the wallet's balances of its idle tokens are read at the snapshot block and travel with it", async () => {
  clearLiveSnapshotMemoryForTests();
  const token = "0x00000000000000000000000000000000000000e2";
  const blocks: bigint[] = [];
  const d = deps({
    readIdleTokens: async () => [token],
    readBalances: async ({ block, tokens }) => { blocks.push(block); return { balances: Object.fromEntries(tokens.map((item) => [item, "40"])), reasonCodes: [] }; },
  });
  const read = await getLiveSnapshot({ chainId: 8453, walletAddress: WALLET }, d);
  assert.ok(read.status === "ok");
  assert.deepEqual(read.status === "ok" && read.snapshot.walletBalances, { [token]: "40" });
  assert.deepEqual(blocks, [100n]);
});

test("a balance that cannot be read now keeps the last good one, with that read's time, and the snapshot is partial", async () => {
  clearLiveSnapshotMemoryForTests();
  const token = "0x00000000000000000000000000000000000000e3";
  let failing = false;
  let listing = true;
  let clock = 2_000_000;
  const d = deps({
    cache: store(), lastGood: store(), now: () => clock, ttlMs: 1,
    readIdleTokens: async () => { if (!listing) throw new Error("db down"); return [token]; },
    readBalances: async (): Promise<LiveBalancesResult> => (failing
      ? { balances: {}, reasonCodes: [`token_balance_unavailable:${token}`] }
      : { balances: { [token]: "0" }, reasonCodes: [] }),
  });
  const first = await getLiveSnapshot({ chainId: 8453, walletAddress: WALLET }, d);
  assert.ok(first.status === "ok" && first.snapshot.coverage === "full");
  const firstAt = first.status === "ok" ? first.snapshot.capturedAt : "";

  failing = true;
  clock += 60_000;
  const second = await getLiveSnapshot({ chainId: 8453, walletAddress: WALLET }, d);
  assert.ok(second.status === "ok");
  // The consumed balance is not resurrected: the last good zero stands, dated with its read.
  assert.deepEqual(second.status === "ok" && second.snapshot.walletBalances, { [token]: "0" });
  assert.deepEqual(second.status === "ok" && second.snapshot.walletBalancesAsOf, { [token]: firstAt });
  assert.equal(second.status === "ok" && second.snapshot.coverage, "partial");

  // The idle tokens cannot be listed: every last good balance stands, dated, and the snapshot is partial.
  listing = false;
  clock += 60_000;
  const third = await getLiveSnapshot({ chainId: 8453, walletAddress: WALLET }, d);
  assert.deepEqual(third.status === "ok" && third.snapshot.walletBalances, { [token]: "0" });
  assert.deepEqual(third.status === "ok" && third.snapshot.walletBalancesAsOf, { [token]: firstAt });
  assert.equal(third.status === "ok" && third.snapshot.coverage, "partial");
});

test("a balance read after the last good snapshot is kept even when that read is not saved whole", async () => {
  clearLiveSnapshotMemoryForTests();
  const a = "0x00000000000000000000000000000000000000e4";
  const b = "0x00000000000000000000000000000000000000e5";
  let reads: Array<Record<string, string | null>> = [{ [a]: "100", [b]: "5" }, { [a]: "0", [b]: null }, { [a]: null, [b]: null }];
  let clock = 3_000_000;
  const d = deps({
    cache: store(), lastGood: store(), now: () => clock, ttlMs: 1,
    readIdleTokens: async () => [a, b],
    readBalances: async (): Promise<LiveBalancesResult> => {
      const [next, ...rest] = reads;
      reads = rest;
      const balances = Object.fromEntries(Object.entries(next!).filter(([, value]) => value !== null)) as Record<string, string>;
      return { balances, reasonCodes: Object.keys(next!).filter((token) => next![token] === null).map((token) => `token_balance_unavailable:${token}`) };
    },
  });
  await getLiveSnapshot({ chainId: 8453, walletAddress: WALLET }, d);
  clock += 60_000;
  const second = await getLiveSnapshot({ chainId: 8453, walletAddress: WALLET }, d);
  const secondAt = second.status === "ok" ? second.snapshot.capturedAt : "";
  clock += 60_000;
  const third = await getLiveSnapshot({ chainId: 8453, walletAddress: WALLET }, d);
  // A was seen at zero by the second read: a later failure must not bring back its 100.
  assert.equal(third.status === "ok" && third.snapshot.walletBalances?.[a], "0");
  assert.equal(third.status === "ok" && third.snapshot.walletBalancesAsOf?.[a], secondAt);
  assert.equal(third.status === "ok" && third.snapshot.walletBalances?.[b], "5");
});

test("a chain that does not answer within the deadline falls back to its last good copy, and a late answer is discarded", async () => {
  clearLiveSnapshotMemoryForTests();
  let stall = false;
  let release: () => void = () => undefined;
  let clock = 1_000_000;
  const shared = { cache: store(), lastGood: store() };
  const d = deps({
    ...shared, now: () => clock, ttlMs: 1, deadlineMs: 20,
    readBlock: async () => {
      if (stall) await new Promise<void>((resolve) => { release = resolve; });
      return { number: stall ? 9n : 5n, timestamp: null };
    },
  });
  assert.equal((await getLiveSnapshot({ chainId: 8453, walletAddress: WALLET }, d)).status, "ok");
  stall = true; clock += 60_000;
  const stale = await getLiveSnapshot({ chainId: 8453, walletAddress: WALLET }, d);
  assert.equal(stale.status, "stale");
  assert.match(stale.status === "stale" ? stale.error : "", /live_read_timeout/);
  // The stalled read is no longer shared: the next caller starts its own.
  stall = false;
  const next = await getLiveSnapshot({ chainId: 8453, walletAddress: WALLET }, d);
  assert.equal(next.status === "ok" && next.snapshot.blockNumber, "5");
  release();
  await new Promise((resolve) => setTimeout(resolve, 5));
  const last = await shared.lastGood.get(`8453:${WALLET.toLowerCase()}`);
  assert.equal(last?.snapshot.blockNumber, "5");

  clearLiveSnapshotMemoryForTests();
  const none = await getLiveSnapshot({ chainId: 8453, walletAddress: "0x00000000000000000000000000000000000000CC" }, deps({
    deadlineMs: 20, readBlock: () => new Promise(() => undefined),
  }));
  assert.equal(none.status, "unavailable");
});

test("the snapshot reads the AERO price even when the wallet holds no position or lock (spec 018 FR-005)", async () => {
  clearLiveSnapshotMemoryForTests();
  const requested: string[] = [];
  const d = deps({ loadInfo: async ({ tokens }) => { requested.push(...tokens.map((token) => token.toLowerCase())); return new Map(); } });
  const result = await getLiveSnapshot({ chainId: 8453, walletAddress: WALLET }, d);
  assert.equal(result.status, "ok");
  assert.deepEqual(requested, ["0x3f5bf3edac59d650d8fdf9657a71f2f904a3a4ee"]);
  // A price that is only read, not owed, adds no reason code.
  assert.equal(result.status === "ok" && result.snapshot.coverage, "full");
});

test("idle-only tokens get their decimals and price in the shared read, with nothing else changed", async () => {
  clearLiveSnapshotMemoryForTests();
  const idle = "0x00000000000000000000000000000000000000e9";
  const native = "0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee";
  const requested: string[] = [];
  const d = deps({
    readIdleTokens: async () => [idle, native],
    readBalances: async ({ tokens }) => ({ balances: Object.fromEntries(tokens.map((item) => [item, "40"])), reasonCodes: [] }),
    loadInfo: async ({ tokens }) => {
      requested.push(...tokens.map((token) => token.toLowerCase()));
      return new Map(tokens.map((token) => [token.toLowerCase(), { decimals: 6, price: { usd: 1, lastUpdatedAt: null } }]));
    },
  });
  const result = await getLiveSnapshot({ chainId: 8453, walletAddress: WALLET }, d);
  assert.ok(result.status === "ok");
  // The native coin has no contract to read: the chain names the token whose price stands for it.
  assert.deepEqual(requested.sort(), [idle, "0x3f5bf3edac59d650d8fdf9657a71f2f904a3a4ee", "0x4200000000000000000000000000000000000006"].sort());
  assert.deepEqual(result.snapshot.tokenInfo?.[idle], { decimals: 6, price: { usd: 1, lastUpdatedAt: null } });
  // Existing consumers see the same snapshot: balances, coverage and reasons are unchanged.
  assert.deepEqual(result.snapshot.walletBalances, { [idle]: "40", [native]: "40" });
  assert.equal(result.snapshot.coverage, "full");
  assert.deepEqual(result.snapshot.reasonCodes, []);
});
