import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";

import { decodeMetarouterExecute, flattenMetarouterOperations } from "@/server/protocols/aero/metarouterDecoder";

import { buildRebalanceOps, encodeRebalanceExecute, verifyRebalanceRoundTrip, type RebalanceOp } from "./commands";

const METAROUTER = "0x0fef9e88a7b76bcdbf451780c6774fe32965ee98";
const FACTORY = "0x9cb220581b91b0c83223012fe69688b92ad07a76";
const WALLET = "0x00000000000000000000000000000000000000aa";
const GAUGE = "0x74a30b3357121a822adb91a539f4b11b5fb7cb3f";
const POOL = "0x00000000000000000000000000000000000000bb";
const USDC = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913";
const CBBTC = "0xcbb7c0000ab88b473b1f5afd9ef808440eed33bf";
const DEADLINE = 1_800_000_000n;

const fixtureInput = (name: string) => (JSON.parse(readFileSync(
  resolve(process.cwd(), "src/server/protocols/aero/__fixtures__", `metarouter-${name}.json`),
  "utf8",
)) as { input: `0x${string}` }).input;

test("the real aero.xyz withdraw batch re-encodes byte for byte from its operations", () => {
  const input = fixtureInput("withdraw");
  const decoded = decodeMetarouterExecute(input);
  assert.equal(decoded.status, "decoded");
  if (decoded.status !== "decoded") return;
  const [unstake, decrease, collect, burn] = decoded.operations.map((operation) => operation.args as Record<string, never>);
  const tokenId = (decrease.params as { tokenId: bigint }).tokenId;
  const decreaseParams = decrease.params as { liquidity: bigint; amount0Min: bigint; amount1Min: bigint; deadline: bigint };
  const ops: RebalanceOp[] = [
    { name: "UNSTAKE_GAUGE", gauge: unstake.gauge, tokenId },
    { name: "DECREASE_CL_LIQUIDITY", factory: decrease.factory, tokenId, ...decreaseParams },
    { name: "COLLECT_CL_FEES", factory: collect.factory, tokenId, recipient: (collect.params as { recipient: string }).recipient },
    { name: "BURN_CL_POSITION", factory: burn.factory, tokenId },
  ];
  assert.equal(encodeRebalanceExecute(ops, decoded.deadline).toLowerCase(), input.toLowerCase());
});

const baseInput = {
  metarouter: METAROUTER,
  clFactory: FACTORY,
  wallet: WALLET,
  position: { tokenId: 42n, liquidity: 1000n, gauge: GAUGE, staked: true },
  exitMinimums: { amount0Min: 1n, amount1Min: 2n },
  funds: [{ token: USDC, amount: 5n }, { token: CBBTC, amount: 6n }],
  swap: { pool: POOL, tokenIn: USDC, sharePips: 400_000n, minAmountOut: 7n },
  mint: { token0: USDC, token1: CBBTC, tickSpacing: 100, tickLower: -62200, tickUpper: -61300, amount0Min: 8n, amount1Min: 9n },
  stakeNewPosition: true,
  deadline: DEADLINE,
};

test("a staked position closes, takes funds, swaps, mints into the router and stakes the new position", () => {
  const ops = buildRebalanceOps(baseInput);
  assert.deepEqual(ops.map((op) => op.name), [
    "UNSTAKE_GAUGE", "DECREASE_CL_LIQUIDITY", "COLLECT_CL_FEES", "BURN_CL_POSITION",
    "FUND_ERC20", "FUND_ERC20", "CL_SWAP_EXACT_IN", "MINT_CL_POSITION", "STAKE_GAUGE",
  ]);
  const byName = Object.fromEntries(ops.map((op) => [op.name, op]));
  assert.equal((byName.COLLECT_CL_FEES as { recipient: string }).recipient, METAROUTER);
  assert.equal((byName.MINT_CL_POSITION as { recipient: string }).recipient, METAROUTER);
  assert.equal((byName.STAKE_GAUGE as { tokenId: bigint }).tokenId, 0n);
  assert.equal((byName.CL_SWAP_EXACT_IN as { recipient: string }).recipient, METAROUTER);

  const calldata = encodeRebalanceExecute(ops, DEADLINE);
  const decoded = decodeMetarouterExecute(calldata);
  assert.equal(decoded.status, "decoded");
  if (decoded.status !== "decoded") return;
  const flat = flattenMetarouterOperations(decoded.operations);
  assert.ok(flat.every((operation) => operation.status === "decoded" && !operation.allowRevert));
  const unstake = flat[0].args as { allowPenalty: boolean };
  assert.equal(unstake.allowPenalty, false);
  const decrease = flat[1].args as { decreaseAllLiquidity: boolean };
  assert.equal(decrease.decreaseAllLiquidity, true);
  const swap = (flat[6].args as { params: { amountIn: { mode: number; value: bigint }; payerIsUser: boolean } }).params;
  assert.deepEqual(swap.amountIn, { mode: 1, value: 400_000n });
  assert.equal(swap.payerIsUser, false);
  const mint = (flat[7].args as { params: { spend0: { mode: number; value: bigint }; spend1: { mode: number; value: bigint }; sqrtPriceX96: bigint } }).params;
  assert.deepEqual([mint.spend0, mint.spend1, mint.sqrtPriceX96], [{ mode: 1, value: 1_000_000n }, { mode: 1, value: 1_000_000n }, 0n]);
  const fund = flat[4].args as { token: string; spend: { mode: number; value: bigint } };
  assert.deepEqual(fund.spend, { mode: 0, value: 5n });
  assert.equal(flat[8].tokenIdFromBatch, false, "STAKE_GAUGE carries its id 0 in the raw payload");
  assert.equal(flat[3].tokenIdFromBatch, false);
});

test("an unstaked position without a new stake skips the gauge and mints to the wallet", () => {
  const ops = buildRebalanceOps({
    ...baseInput,
    position: { ...baseInput.position, staked: false },
    funds: [],
    swap: null,
    stakeNewPosition: false,
  });
  assert.deepEqual(ops.map((op) => op.name), ["DECREASE_CL_LIQUIDITY", "COLLECT_CL_FEES", "BURN_CL_POSITION", "MINT_CL_POSITION"]);
  assert.equal((ops[3] as { recipient: string }).recipient, WALLET);
});

test("staking a new position requires a gauge and zero funds are not sent", () => {
  assert.throws(() => buildRebalanceOps({ ...baseInput, position: { ...baseInput.position, gauge: null, staked: false } }), /NO_GAUGE/);
  const ops = buildRebalanceOps({ ...baseInput, funds: [{ token: USDC, amount: 0n }] });
  assert.equal(ops.filter((op) => op.name === "FUND_ERC20").length, 0);
});

test("the round trip accepts the plan's own calldata and rejects any other", () => {
  const ops = buildRebalanceOps(baseInput);
  const calldata = encodeRebalanceExecute(ops, DEADLINE);
  assert.deepEqual(verifyRebalanceRoundTrip(calldata, ops, DEADLINE), { ok: true });

  // Same shape, another mint recipient: the operations differ.
  const toWallet = buildRebalanceOps({ ...baseInput, stakeNewPosition: false });
  const otherRecipient = buildRebalanceOps({ ...baseInput, wallet: "0x00000000000000000000000000000000000000cc", stakeNewPosition: false });
  assert.deepEqual(verifyRebalanceRoundTrip(encodeRebalanceExecute(otherRecipient, DEADLINE), toWallet, DEADLINE), { ok: false, reason: "OPERATION_MISMATCH" });
  assert.deepEqual(verifyRebalanceRoundTrip(calldata, ops, DEADLINE + 1n), { ok: false, reason: "DEADLINE_MISMATCH" });
  assert.deepEqual(verifyRebalanceRoundTrip(calldata, ops.slice(1), DEADLINE), { ok: false, reason: "LENGTH_MISMATCH" });
  assert.deepEqual(verifyRebalanceRoundTrip("0x12345678", ops, DEADLINE), { ok: false, reason: "NOT_DECODED" });
  // A flipped byte in the swap minimum is caught.
  const tampered = encodeRebalanceExecute(buildRebalanceOps({ ...baseInput, swap: { ...baseInput.swap, minAmountOut: 0n } }), DEADLINE);
  assert.deepEqual(verifyRebalanceRoundTrip(tampered, ops, DEADLINE), { ok: false, reason: "OPERATION_MISMATCH" });
});
