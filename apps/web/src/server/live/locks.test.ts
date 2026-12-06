import assert from "node:assert/strict";
import test from "node:test";

import { readLiveLocks } from "./locks";
import type { LiveCall, LiveCallResult } from "./multicall";

const WALLET = "0x00000000000000000000000000000000000000aa";
const VE_LEGACY = "0xeBf418Fe2512e7E6bd9b87a8F0f294aCDC67e6B4".toLowerCase();
const VE_NEW = "0xBF7977E1521e9a3032bf7243Ee4712f311f13915".toLowerCase();
const ok = (value: unknown): LiveCallResult => ({ status: "success", value });
const fail: LiveCallResult = { status: "failure", reason: "call_reverted" };
const NOW = new Date("2026-12-06T00:00:00Z");
const nowS = BigInt(Math.floor(NOW.getTime() / 1000));

function mc(world: { legacy?: Record<string, { locked: unknown; power: bigint; type: number } >; newLocks?: Record<string, { locked?: unknown; power?: bigint; type?: number }>; legacyBalanceFails?: boolean }) {
  return async ({ calls }: { calls: LiveCall[] }) => calls.map((c): LiveCallResult => {
    const t = c.target.toLowerCase();
    const set = t === VE_LEGACY ? world.legacy ?? {} : Object.fromEntries(Object.entries(world.newLocks ?? {}));
    const ids = Object.keys(set);
    if (c.functionName === "balanceOf") return t === VE_LEGACY && world.legacyBalanceFails ? fail : ok(BigInt(ids.length));
    if (c.functionName === "tokenOfOwnerByIndex") return ok(BigInt(ids[Number(c.args?.[1])]));
    const entry = set[String(c.args?.[0])] as { locked?: unknown; power?: bigint; type?: number };
    if (c.functionName === "locked") return entry.locked ? ok(entry.locked) : fail;
    if (c.functionName === "balanceOfNFT") return entry.power !== undefined ? ok(entry.power) : fail;
    if (c.functionName === "escrowType") return entry.type !== undefined ? ok(entry.type) : fail;
    throw new Error(c.functionName);
  });
}

test("normal, expired, permanent and managed locks are classified from chain state", async () => {
  const result = await readLiveLocks({
    chainId: 8453, walletAddress: WALLET, block: 1n, now: NOW,
    multicall: mc({ legacy: {
      "1": { locked: [100n, nowS + 1000n, false], power: 90n, type: 0 },
      "2": { locked: [100n, nowS - 10n, false], power: 0n, type: 0 },
      "3": { locked: [100n, 0n, true], power: 100n, type: 0 },
      "4": { locked: [0n, 0n, false], power: 0n, type: 2 },
    } }) as never,
  });
  const byId = new Map(result.locks.map((l) => [l.tokenId, l]));
  assert.equal(byId.get("1")?.expired, false);
  assert.equal(byId.get("2")?.expired, true);
  assert.equal(byId.get("3")?.isPermanent, true);
  assert.equal(byId.get("3")?.expired, false);
  assert.equal(byId.get("4")?.state, "managed");
  assert.equal(result.coverage, "full");
});

test("unverified new-escrow ABI degrades per field and stays visible", async () => {
  const result = await readLiveLocks({
    chainId: 8453, walletAddress: WALLET, block: 1n, now: NOW,
    multicall: mc({ newLocks: { "10137": {} } }) as never,
  });
  const lock = result.locks.find((l) => l.tokenId === "10137");
  assert.equal(lock?.protocolVersion, "aero");
  assert.equal(lock?.lockedAmountRaw, null);
  assert.equal(lock?.state, "unknown");
  assert.equal(result.coverage, "partial");
  assert.ok(result.reasonCodes.includes("locked_unavailable:aero"));
  assert.equal(VE_NEW.length, 42);
});

test("a failed enumeration is reported, a transferred lock (balance 0) yields nothing", async () => {
  const failed = await readLiveLocks({ chainId: 8453, walletAddress: WALLET, block: 1n, now: NOW, multicall: mc({ legacyBalanceFails: true }) as never });
  assert.ok(failed.reasonCodes.includes("lock_enumeration_unavailable:aerodrome"));
  const empty = await readLiveLocks({ chainId: 8453, walletAddress: WALLET, block: 1n, now: NOW, multicall: mc({}) as never });
  assert.deepEqual(empty.locks, []);
});
