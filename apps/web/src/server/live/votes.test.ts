import assert from "node:assert/strict";
import test from "node:test";

import { readLockVotes } from "./votes";
import type { LiveCall, LiveCallResult } from "./multicall";

const VOTER = "0x16613524e02ad97eDfeF371bC883F2F5d6C480A5";
const POOL_A = "0x00000000000000000000000000000000000000a1";
const POOL_B = "0x00000000000000000000000000000000000000a2";
const ok = (value: unknown): LiveCallResult => ({ status: "success", value });
const fail: LiveCallResult = { status: "failure", reason: "call_reverted" };
// Thursday 2026-12-03T00:00:00Z starts the epoch containing this instant.
const NOW = new Date("2026-12-07T00:00:00Z");
const EPOCH_START = BigInt(Date.parse("2026-12-03T00:00:00Z") / 1000);

const voter = (lastVoted: bigint, pools: string[]) => async ({ calls }: { calls: LiveCall[] }) => calls.map((c): LiveCallResult => {
  if (c.functionName === "lastVoted") return ok(lastVoted);
  if (c.functionName === "poolVote") { const pool = pools[Number(c.args?.[1])]; return pool ? ok(pool) : fail; }
  return ok(c.args?.[1] === POOL_A ? 70n : 30n);
});
const base = { chainId: 8453, block: 1n, now: NOW, voter: VOTER as `0x${string}`, tokenId: 7n };

test("Aerodrome votes cast in the current epoch are listed with their weights", async () => {
  const votes = await readLockVotes({ ...base, version: "aerodrome", multicall: voter(EPOCH_START + 5n, [POOL_A, POOL_B]) as never });
  assert.deepEqual(votes, { kind: "epoch_pools", pools: [{ pool: POOL_A, weightRaw: "70" }, { pool: POOL_B, weightRaw: "30" }] });
});

test("a vote from an earlier epoch is not a vote of this one", async () => {
  const votes = await readLockVotes({ ...base, version: "aerodrome", multicall: voter(EPOCH_START - 1n, [POOL_A]) as never });
  assert.deepEqual(votes, { kind: "epoch_pools", pools: [] });
});

test("Aero reports the allocation per chain, and an unreadable voter yields null", async () => {
  const aero = await readLockVotes({ ...base, version: "aero", multicall: (async ({ calls }: { calls: LiveCall[] }) =>
    calls.map((c) => (c.functionName === "allocationChainIds" ? ok([8453n]) : ok(500n)))) as never });
  assert.deepEqual(aero, { kind: "chain_allocations", chains: [{ chainId: "8453", amountRaw: "500" }] });

  const unreadable = await readLockVotes({ ...base, version: "aero", multicall: (async ({ calls }: { calls: LiveCall[] }) => calls.map(() => fail)) as never });
  assert.equal(unreadable, null);
});

test("a vote list with a gap or an undecodable entry is not reported as complete", async () => {
  const broken = (index: number, reason: string) => async (args: { calls: LiveCall[] }) =>
    (await voter(EPOCH_START + 5n, [POOL_A, POOL_B])(args)).map((r, i): LiveCallResult => {
      const c = args.calls[i];
      return c.functionName === "poolVote" && Number(c.args?.[1]) === index ? { status: "failure", reason } : r;
    });
  assert.equal(await readLockVotes({ ...base, version: "aerodrome", multicall: broken(0, "call_reverted") as never }), null);
  assert.equal(await readLockVotes({ ...base, version: "aerodrome", multicall: broken(2, "decode_failed") as never }), null);
});

const LEAF = "0x382409fad8503fbcdbb27a4211551fa03e884078" as `0x${string}`;
const GAUGE_A = "0x00000000000000000000000000000000000000b1";

const aeroVoter = (leafFails: boolean) => async ({ calls }: { calls: LiveCall[] }) => calls.map((c): LiveCallResult => {
  if (c.functionName === "allocationChainIds") return ok([8453n]);
  if (c.functionName === "allocationChainAmounts") return ok(500n);
  if (leafFails) return fail;
  assert.equal(c.target, LEAF);
  if (c.functionName === "allocatedGauges") return ok([GAUGE_A]);
  return ok(500n);
});

test("Aero votes per gauge come from the chain's LeafVoter", async () => {
  const votes = await readLockVotes({ ...base, version: "aero", leafVoter: LEAF, multicall: aeroVoter(false) as never });
  assert.deepEqual(votes, {
    kind: "chain_allocations",
    chains: [{ chainId: "8453", amountRaw: "500" }],
    gauges: [{ gauge: GAUGE_A, weightRaw: "500" }],
  });
});

test("an unreadable LeafVoter keeps the chain allocation and says the gauges are unknown", async () => {
  const votes = await readLockVotes({ ...base, version: "aero", leafVoter: LEAF, multicall: aeroVoter(true) as never });
  assert.deepEqual(votes, { kind: "chain_allocations", chains: [{ chainId: "8453", amountRaw: "500" }], gauges: null });
});
