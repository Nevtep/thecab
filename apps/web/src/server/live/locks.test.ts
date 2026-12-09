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

const FACTORY = "0xA5283582951ae0cF72bE4BEA54dA63D199264B78".toLowerCase();
const RELAY = "0x00000000000000000000000000000000000000f1";
const PT = "0x00000000000000000000000000000000000000f2";

type World = {
  legacy?: Record<string, { locked: unknown; power: bigint; type: number }>;
  newStakes?: Record<string, { staked?: unknown; power?: bigint }>;
  relay?: { held: bigint; backing?: bigint; supply: bigint };
  /** Reward tokens of the Relay and what the wallet can claim of each. */
  rewards?: Record<string, bigint | null>;
  rewardListFails?: boolean;
  delegatee?: bigint;
  legacyBalanceFails?: boolean;
  relayListFails?: boolean;
};

function mc(world: World) {
  return async ({ calls }: { calls: LiveCall[] }) => calls.map((c): LiveCallResult => {
    const t = c.target.toLowerCase();
    if (c.functionName === "lastVoted") return ok(0n);
    if (c.functionName === "allocationChainIds") return ok([]);
    if (t === FACTORY) {
      if (world.relayListFails) return fail;
      if (c.functionName === "allRelaysLength") return ok(world.relay ? 1n : 0n);
      return ok([RELAY]);
    }
    if (t === RELAY) {
      if (c.functionName === "rewardTokens") return world.rewardListFails ? fail : ok(Object.keys(world.rewards ?? {}));
      if (c.functionName === "claimable") {
        assert.equal(c.args?.[0], WALLET);
        const amount = world.rewards?.[String(c.args?.[1])];
        return amount === null || amount === undefined ? fail : ok(amount);
      }
      if (c.functionName === "principalToken") return ok(PT);
      if (c.functionName === "totalBacking") return world.relay?.backing === undefined ? fail : ok(world.relay.backing);
      return ok({ tokenId: 20366n, name: "Autopilot USDC Maxi" });
    }
    if (c.functionName === "delegates") return world.delegatee === undefined ? fail : ok(world.delegatee);
    if (c.functionName === "allocatedGauges") return ok([]);
    if (t === PT) return ok(c.functionName === "totalSupply" ? world.relay!.supply : world.relay!.held);
    if (c.functionName === "staked" && c.args?.[0] === 20366n) return ok([1_000_000n, 0, true]);
    const set: Record<string, unknown> = t === VE_LEGACY ? world.legacy ?? {} : world.newStakes ?? {};
    const ids = Object.keys(set);
    if (c.functionName === "balanceOf") return t === VE_LEGACY && world.legacyBalanceFails ? fail : ok(BigInt(ids.length));
    if (c.functionName === "tokenOfOwnerByIndex") return ok(BigInt(ids[Number(c.args?.[1])]));
    const entry = set[String(c.args?.[0])] as { locked?: unknown; staked?: unknown; power?: bigint; type?: number };
    if (c.functionName === "locked" && t === VE_LEGACY) return entry.locked ? ok(entry.locked) : fail;
    if (c.functionName === "staked" && t === VE_NEW) return entry.staked ? ok(entry.staked) : fail;
    if (c.functionName === "balanceOfNFT") return entry.power !== undefined ? ok(entry.power) : fail;
    if (c.functionName === "escrowType" && t === VE_LEGACY) return entry.type !== undefined ? ok(entry.type) : fail;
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

test("new sAERO stakes are read through staked() and an unreadable one stays visible", async () => {
  const read = (newStakes: World["newStakes"]) => readLiveLocks({ chainId: 8453, walletAddress: WALLET, block: 1n, now: NOW, multicall: mc({ newStakes, delegatee: 0n }) as never });

  const readable = await read({ "11": { staked: [500n, Number(nowS + 1000n), false], power: 400n }, "10137": { staked: [0n, Number(nowS + 1000n), false], power: 0n } });
  // An emptied NFT holds no stake, so it is not a lock of the wallet.
  assert.deepEqual(readable.locks.map((l) => [l.tokenId, l.lockedAmountRaw, l.state, l.expired]), [["11", "500", "normal", false]]);
  assert.equal(readable.coverage, "full");

  const unreadable = await read({ "12": {} });
  assert.equal(unreadable.locks[0].lockedAmountRaw, null);
  assert.equal(unreadable.locks[0].state, "unknown");
  assert.ok(unreadable.reasonCodes.includes("locked_unavailable:aero"));
});

test("a stake held through an Autopilot relay is the wallet's share of the relay backing", async () => {
  const read = (world: World) => readLiveLocks({ chainId: 8453, walletAddress: WALLET, block: 1n, now: NOW, multicall: mc(world) as never });

  const result = await read({ relay: { held: 100n, backing: 1100n, supply: 1000n } });
  assert.equal(result.locks.length, 1);
  assert.equal(result.locks[0].lockedAmountRaw, "110");
  assert.equal(result.locks[0].tokenId, "20366");
  assert.equal(result.locks[0].state, "locked");
  assert.equal(result.locks[0].isPermanent, true);
  assert.deepEqual(result.locks[0].relay, { address: RELAY, name: "Autopilot USDC Maxi" });
  assert.equal(result.coverage, "full");

  assert.equal((await read({ relay: { held: 0n, backing: 1100n, supply: 1000n } })).locks.length, 0);

  const noBacking = await read({ relay: { held: 100n, supply: 1000n } });
  assert.equal(noBacking.locks[0].lockedAmountRaw, null);
  assert.ok(noBacking.reasonCodes.includes("relay_backing_unavailable:aero"));

  const noList = await read({ relayListFails: true });
  assert.ok(noList.reasonCodes.includes("relay_enumeration_unavailable:aero"));
});

test("a failed enumeration is reported, a transferred lock (balance 0) yields nothing", async () => {
  const failed = await readLiveLocks({ chainId: 8453, walletAddress: WALLET, block: 1n, now: NOW, multicall: mc({ legacyBalanceFails: true }) as never });
  assert.ok(failed.reasonCodes.includes("lock_enumeration_unavailable:aerodrome"));
  const empty = await readLiveLocks({ chainId: 8453, walletAddress: WALLET, block: 1n, now: NOW, multicall: mc({}) as never });
  assert.deepEqual(empty.locks, []);
});

const REWARD_A = "0x00000000000000000000000000000000000000e1";
const REWARD_B = "0x00000000000000000000000000000000000000e2";

test("claimable Autopilot rewards are listed per reward token, even without a stake left", async () => {
  const read = (world: World) => readLiveLocks({ chainId: 8453, walletAddress: WALLET, block: 1n, now: NOW, multicall: mc(world) as never });
  const relay = { held: 0n, backing: 1100n, supply: 1000n };

  const result = await read({ relay, rewards: { [REWARD_A]: 25n, [REWARD_B]: 0n } });
  assert.deepEqual(result.relayRewards, [{ relay: RELAY, token: REWARD_A, amountRaw: "25" }]);
  assert.equal(result.coverage, "full");

  const unreadable = await read({ relay, rewards: { [REWARD_A]: null } });
  assert.deepEqual(unreadable.relayRewards, []);
  assert.ok(unreadable.reasonCodes.includes("relay_rewards_unavailable:aero"));

  const noList = await read({ relay, rewardListFails: true });
  assert.ok(noList.reasonCodes.includes("relay_rewards_unavailable:aero"));
});

test("the delegation of an owned sAERO stake is read from the escrow", async () => {
  const read = (delegatee?: bigint) => readLiveLocks({
    chainId: 8453, walletAddress: WALLET, block: 1n, now: NOW,
    multicall: mc({ newStakes: { "11": { staked: [500n, 0, true], power: 500n } }, delegatee }) as never,
  });
  assert.equal((await read(77n)).locks[0].delegateTokenId, "77");
  const unreadable = await read(undefined);
  assert.equal(unreadable.locks[0].delegateTokenId, null);
  assert.ok(unreadable.reasonCodes.includes("delegation_unavailable:aero"));
});
