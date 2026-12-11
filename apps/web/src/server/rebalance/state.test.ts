import assert from "node:assert/strict";
import test from "node:test";

import type { LiveCall, LiveCallResult } from "@/server/live/multicall";

import { readRebalanceState } from "./state";

const WALLET = "0x00000000000000000000000000000000000000aa";
const ROUTER = "0x0fef9e88a7b76bcdbf451780c6774fe32965ee98";
const NPM = "0x4857db576ee0e45f10525ec59527bfd10beec60b";
const FACTORY = "0x9cb220581b91b0c83223012fe69688b92ad07a76";
const POOL = "0x00000000000000000000000000000000000000bb";
const GAUGE = "0x00000000000000000000000000000000000000cc";
const GAUGE_FACTORY = "0x00000000000000000000000000000000000000dd";
const USDC = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913";
const CBBTC = "0xcbb7c0000ab88b473b1f5afd9ef808440eed33bf";
const ZERO = "0x0000000000000000000000000000000000000000";

type Answers = Record<string, unknown>;

const baseAnswers = (): Answers => ({
  [`${NPM}:positions:42`]: [0n, ZERO, USDC, CBBTC, 100, -62200, -61300, 5000n, 0n, 0n, 3n, 4n],
  [`${NPM}:ownerOf:42`]: GAUGE,
  [`${NPM}:getApproved:42`]: ZERO,
  [`${NPM}:isApprovedForAll:${WALLET},${ROUTER}`]: false,
  [`${FACTORY}:getPool:${USDC},${CBBTC},100`]: POOL,
  [`${USDC}:symbol`]: "USDC",
  [`${USDC}:decimals`]: 6,
  [`${USDC}:balanceOf:${WALLET}`]: 1_000_000n,
  [`${USDC}:allowance:${WALLET},${ROUTER}`]: 0n,
  [`${CBBTC}:symbol`]: "cbBTC",
  [`${CBBTC}:decimals`]: 8,
  [`${CBBTC}:balanceOf:${WALLET}`]: 2_000n,
  [`${CBBTC}:allowance:${WALLET},${ROUTER}`]: 10n,
  [`${POOL}:slot0`]: [79228162514264337593543950336n, -61800, 0, 0, 0, true],
  [`${POOL}:liquidity`]: 9_000n,
  [`${POOL}:fee`]: 400,
  [`${POOL}:gauge`]: GAUGE,
  [`${GAUGE}:pool`]: POOL,
  [`${GAUGE}:nft`]: NPM,
  [`${GAUGE}:gaugeFactory`]: GAUGE_FACTORY,
  [`${GAUGE}:stakedContains:${WALLET},42`]: true,
  [`${GAUGE}:depositBlock:42`]: 900n,
  [`${GAUGE}:isApprovedForAll:${WALLET},${ROUTER}`]: true,
  [`${GAUGE}:approvedForClaim:${WALLET},${ROUTER}`]: false,
  [`${GAUGE}:earned:${WALLET},42`]: 77n,
  [`${GAUGE_FACTORY}:effectivePenaltyConfig:${GAUGE}`]: { minStakeBlocks: 50n, penaltyRate: 1_000_000n },
});

function fakeRead(answers: Answers) {
  return async (calls: LiveCall[]): Promise<LiveCallResult[]> => calls.map((call) => {
    const key = [call.target.toLowerCase(), call.functionName, ...(call.args?.length ? [call.args.map((arg) => String(arg).toLowerCase()).join(",")] : [])].join(":");
    return key in answers ? { status: "success", value: answers[key] } : { status: "failure", reason: "call_reverted" };
  });
}

const read = (answers: Answers, block = 1000n) => readRebalanceState({ chainId: 8453, walletAddress: WALLET, tokenId: 42n, block }, { read: fakeRead(answers) });

test("a staked position reads its pool, validated gauge, penalty window and permissions", async () => {
  const state = await read(baseAnswers());
  assert.equal(state.status, "ok");
  if (state.status !== "ok") return;
  assert.deepEqual(state.position, { tokenId: 42n, staked: true, liquidity: 5000n, tickLower: -62200, tickUpper: -61300, tokensOwed0: 3n, tokensOwed1: 4n, positionApproved: false });
  assert.equal(state.pool.address, POOL);
  assert.equal(state.pool.tickSpacing, 100);
  assert.equal(state.pool.feePips, 400);
  assert.equal(state.pool.token0.symbol, "USDC");
  assert.equal(state.pool.token1.decimals, 8);
  assert.equal(state.pool.token1.walletBalance, 2_000n);
  assert.equal(state.pool.token1.allowanceToRouter, 10n);
  assert.deepEqual(state.gauge, {
    address: GAUGE,
    routerApproved: true,
    claimApproved: false,
    pendingEmissions: 77n,
    penalty: { active: false, blocksLeft: 0n },
  });
});

test("the penalty window is open until depositBlock + minStakeBlocks", async () => {
  const state = await read(baseAnswers(), 920n);
  assert.equal(state.status, "ok");
  if (state.status !== "ok") return;
  assert.deepEqual(state.gauge?.penalty, { active: true, blocksLeft: 30n });
  const noRate = await read({ ...baseAnswers(), [`${GAUGE_FACTORY}:effectivePenaltyConfig:${GAUGE}`]: { minStakeBlocks: 50n, penaltyRate: 0n } }, 920n);
  assert.equal(noRate.status === "ok" && noRate.gauge?.penalty.active, false);
});

test("an unreadable penalty config blocks as unknown instead of assuming none", async () => {
  const answers = baseAnswers();
  delete answers[`${GAUGE_FACTORY}:effectivePenaltyConfig:${GAUGE}`];
  assert.deepEqual(await read(answers), { status: "error", code: "PENALTY_UNREADABLE" });
});

test("an unstaked position keeps its gauge for staking and reads the position approval", async () => {
  const answers = { ...baseAnswers(), [`${NPM}:ownerOf:42`]: WALLET, [`${NPM}:getApproved:42`]: ROUTER };
  const state = await read(answers);
  assert.equal(state.status, "ok");
  if (state.status !== "ok") return;
  assert.equal(state.position.staked, false);
  assert.equal(state.position.positionApproved, true);
  assert.equal(state.gauge?.address, GAUGE);
  assert.deepEqual(state.gauge?.penalty, { active: false, blocksLeft: 0n });
});

test("a gauge whose pool() is another pool is not trusted", async () => {
  const unstaked = { ...baseAnswers(), [`${NPM}:ownerOf:42`]: WALLET, [`${GAUGE}:pool`]: "0x00000000000000000000000000000000000000ff" };
  const state = await read(unstaked);
  assert.equal(state.status === "ok" && state.gauge, null);
  const staked = { ...baseAnswers(), [`${GAUGE}:pool`]: "0x00000000000000000000000000000000000000ff" };
  assert.deepEqual(await read(staked), { status: "error", code: "GAUGE_UNVERIFIED" });
});

test("a position the wallet neither holds nor staked is refused, and a missing one is unavailable", async () => {
  assert.deepEqual(await read({ ...baseAnswers(), [`${NPM}:ownerOf:42`]: "0x00000000000000000000000000000000000000ee" }), { status: "error", code: "NOT_OWNER" });
  assert.deepEqual(await read({ ...baseAnswers(), [`${GAUGE}:stakedContains:${WALLET},42`]: false }), { status: "error", code: "NOT_OWNER" });
  const missing = baseAnswers();
  delete missing[`${NPM}:positions:42`];
  assert.deepEqual(await read(missing), { status: "error", code: "POSITION_UNAVAILABLE" });
});

test("whether the gauge pays the router (approvedForClaim) is read; unreadable on a staked position stops the plan", async () => {
  const approved = await read({ ...baseAnswers(), [`${GAUGE}:approvedForClaim:${WALLET},${ROUTER}`]: true });
  assert.equal(approved.status === "ok" && approved.gauge?.claimApproved, true);
  const answers = baseAnswers();
  delete answers[`${GAUGE}:approvedForClaim:${WALLET},${ROUTER}`];
  assert.deepEqual(await read(answers), { status: "error", code: "GAUGE_UNREADABLE" });
});
