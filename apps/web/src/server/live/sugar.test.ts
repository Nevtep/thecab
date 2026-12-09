import assert from "node:assert/strict";
import test from "node:test";

import type { LiveCall, LiveCallResult } from "./multicall";
import { readSugarPools } from "./sugar";

const WALLET = "0x00000000000000000000000000000000000000aa";
const input = { chainId: 8453, walletAddress: WALLET, block: 1n };
const ok = (value: unknown): LiveCallResult => ({ status: "success", value });
const pool = (n: number) => `0x${n.toString(16).padStart(40, "0")}`;

/** A Sugar over `total` pools that cannot answer pages larger than `largest`. */
function sugar(total: number, rows: Array<{ index: number; id: bigint }>, largest = Infinity) {
  const pages: Array<[number, number]> = [];
  const multicall = (async ({ calls }: { calls: LiveCall[] }) => calls.map((c): LiveCallResult => {
    if (c.functionName === "count") return ok(BigInt(total));
    const [limit, offset] = [Number(c.args![0]), Number(c.args![1])];
    if (limit > largest) return { status: "failure", reason: "call_reverted" };
    pages.push([limit, offset]);
    return ok(rows.filter((row) => row.index >= offset && row.index < offset + limit).map((row) => ({ id: row.id, lp: pool(row.index) })));
  })) as never;
  return { multicall, pages };
}

test("pages cover every pool and tell concentrated positions from basic ones", async () => {
  const world = sugar(20_000, [{ index: 3, id: 7n }, { index: 19_000, id: 0n }]);

  const result = await readSugarPools({ ...input, version: "aerodrome", multicall: world.multicall });

  assert.deepEqual(world.pages.map((page) => page[1]).sort((a, b) => a - b), [0, 8000, 16000]);
  assert.deepEqual(result, { complete: true, pools: [{ pool: pool(3), concentrated: true }, { pool: pool(19_000), concentrated: false }] });
});

test("a page too large to answer is split until it does", async () => {
  const world = sugar(1_000, [{ index: 900, id: 1n }], 300);

  const result = await readSugarPools({ ...input, version: "aero", multicall: world.multicall });

  assert.deepEqual(result, { complete: true, pools: [{ pool: pool(900), concentrated: true }] });
});

test("unread pools and a full page of positions are reported as incomplete", async () => {
  const unreadable = await readSugarPools({ ...input, version: "aero", multicall: sugar(100, [], 0).multicall });
  const capped = await readSugarPools({
    ...input, version: "aero", multicall: sugar(500, Array.from({ length: 200 }, (_, index) => ({ index, id: 1n }))).multicall,
  });

  assert.equal(unreadable?.complete, false);
  assert.equal(capped?.complete, false);
});

test("pages and their halves share one request limit, across protocol versions", async () => {
  let running = 0;
  let peak = 0;
  const multicall = (async ({ calls }: { calls: LiveCall[] }) => {
    if (calls[0].functionName === "count") return [ok(32_000n)];
    peak = Math.max(peak, ++running);
    await new Promise((resolve) => setImmediate(resolve));
    running -= 1;
    return Number(calls[0].args![0]) > 1_000 ? [{ status: "failure", reason: "call_reverted" }] : [ok([])];
  }) as never;

  const results = await Promise.all((["aero", "aerodrome"] as const).map((version) => readSugarPools({ ...input, version, multicall })));

  assert.deepEqual(results.map((result) => result?.complete), [true, true]);
  assert.equal(peak, 4);
});

/** A Sugar whose page requests fail the way `fail` says. */
function failing(fail: () => Promise<never>) {
  let pageRequests = 0;
  const multicall = (async ({ calls }: { calls: LiveCall[] }) => {
    if (calls[0].functionName === "count") return [ok(8_000n)];
    pageRequests += 1;
    return fail();
  }) as never;
  return { multicall, pageRequests: () => pageRequests };
}

test("a provider that refuses a request is not asked again in smaller pages", async () => {
  for (const message of ["ALCHEMY_RPC_HTTP_FAILED:429:rate limited", "ALCHEMY_RPC_HTTP_FAILED:503:", "fetch failed"]) {
    const world = failing(async () => { throw new Error(message); });

    const result = await readSugarPools({ ...input, version: "aero", multicall: world.multicall });

    assert.deepEqual([result?.complete, world.pageRequests()], [false, 1], message);
  }
});

test("a request the node cannot execute for its size is split", async () => {
  const world = failing(async () => { throw new Error("ALCHEMY_RPC_FAILED:-32000:out of gas"); });

  await readSugarPools({ ...input, version: "aero", multicall: world.multicall });

  assert.equal(world.pageRequests(), 63);
});

test("a request that never answers frees its slot and leaves the read incomplete", async () => {
  const world = failing(() => new Promise<never>(() => {}));

  const results = await Promise.all(Array.from({ length: 6 }, (_, block) =>
    readSugarPools({ ...input, block: BigInt(block), version: "aero", multicall: world.multicall, pageTimeoutMs: 5 })));

  assert.deepEqual([results.every((result) => result?.complete === false), world.pageRequests()], [true, 6]);
});

