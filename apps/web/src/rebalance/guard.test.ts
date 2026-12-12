import assert from "node:assert/strict";
import test from "node:test";

import { encodeAbiParameters, encodeFunctionData, parseAbi, type Hex } from "viem";

import { getRebalanceChain } from "@/chains/rebalance";

import { buildRebalanceOps, encodeRebalanceExecute, encodeRebalanceOp } from "./commands";
import { guardRebalanceTx } from "./guard";

const chain = getRebalanceChain(8453)!;
const WALLET = "0x00000000000000000000000000000000000000aa";
const GAUGE = "0x74a30b3357121a822adb91a539f4b11b5fb7cb3f";
const USDC = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913";
const CBBTC = "0xcbb7c0000ab88b473b1f5afd9ef808440eed33bf";
const STRANGER = "0x00000000000000000000000000000000000000ee";
const POOL = "0x00000000000000000000000000000000000000bb";
const context = {
  chain, wallet: WALLET, gauge: GAUGE, tokens: [USDC, CBBTC], pool: POOL, tokenId: 42n, tickSpacing: 100, fundAmounts: { [USDC]: 5n },
  range: { tickLower: -62200, tickUpper: -61300 },
  minimums: { exit0: 1n, exit1: 2n, swapOut: 7n, mint0: 8n, mint1: 9n },
  swap: { tokenIn: USDC, sharePips: 400_000n },
  staked: true,
  stakeNew: true,
};
const abi = parseAbi([
  "function approve(address,uint256)",
  "function setApprovalForAll(address,bool)",
  "function transfer(address,uint256)",
  "function execute(bytes,bytes[],uint256)",
]);

const plan = (overrides: Partial<Parameters<typeof buildRebalanceOps>[0]> = {}) => buildRebalanceOps({
  metarouter: chain.metarouter,
  clFactory: chain.clFactory,
  wallet: WALLET,
  position: { tokenId: 42n, liquidity: 1000n, gauge: GAUGE, staked: true },
  exitMinimums: { amount0Min: 1n, amount1Min: 2n },
  funds: [{ token: USDC, amount: 5n }],
  swap: { pool: "0x00000000000000000000000000000000000000bb", tokenIn: USDC, sharePips: 400_000n, minAmountOut: 7n },
  mint: { token0: USDC, token1: CBBTC, tickSpacing: 100, tickLower: -62200, tickUpper: -61300, amount0Min: 8n, amount1Min: 9n },
  stakeNewPosition: true,
  deadline: 1_800_000_000n,
  ...overrides,
});
const execute = (data: Hex) => ({ to: chain.metarouter, data, value: 0n });

test("the plan's execute and its permissions pass the guard", () => {
  assert.deepEqual(guardRebalanceTx(execute(encodeRebalanceExecute(plan(), 1_800_000_000n)), context), { ok: true, kind: "execute" });
  const approveToken = encodeFunctionData({ abi, functionName: "approve", args: [chain.metarouter as Hex, 5n] });
  assert.deepEqual(guardRebalanceTx({ to: USDC, data: approveToken, value: 0n }, context), { ok: true, kind: "approve_token" });
  const approvePosition = encodeFunctionData({ abi, functionName: "approve", args: [chain.metarouter as Hex, 42n] });
  assert.deepEqual(guardRebalanceTx({ to: chain.positionManager, data: approvePosition, value: 0n }, context), { ok: true, kind: "approve_position" });
  const approveGauge = encodeFunctionData({ abi, functionName: "setApprovalForAll", args: [chain.metarouter as Hex, true] });
  assert.deepEqual(guardRebalanceTx({ to: GAUGE.toUpperCase().replace("0X", "0x"), data: approveGauge, value: 0n }, context), { ok: true, kind: "approve_gauge" });
});

test("targets, selectors and spenders outside the whitelist are refused", () => {
  const approveStranger = encodeFunctionData({ abi, functionName: "approve", args: [STRANGER as Hex, 5n] });
  assert.deepEqual(guardRebalanceTx({ to: USDC, data: approveStranger, value: 0n }, context), { ok: false, reason: "SPENDER_NOT_ALLOWED" });
  const transfer = encodeFunctionData({ abi, functionName: "transfer", args: [STRANGER as Hex, 5n] });
  assert.deepEqual(guardRebalanceTx({ to: USDC, data: transfer, value: 0n }, context), { ok: false, reason: "SELECTOR_NOT_ALLOWED" });
  assert.deepEqual(guardRebalanceTx({ to: STRANGER, data: transfer, value: 0n }, context), { ok: false, reason: "TARGET_NOT_ALLOWED" });
  const revoke = encodeFunctionData({ abi, functionName: "setApprovalForAll", args: [chain.metarouter as Hex, false] });
  assert.deepEqual(guardRebalanceTx({ to: GAUGE, data: revoke, value: 0n }, context), { ok: false, reason: "SPENDER_NOT_ALLOWED" });
  assert.deepEqual(guardRebalanceTx({ ...execute(encodeRebalanceExecute(plan(), 1_800_000_000n)), value: 1n }, context), { ok: false, reason: "VALUE_NOT_ALLOWED" });
});

test("an execute with a command, recipient, gauge or token outside the plan rules is refused", () => {
  const deadline = 1_800_000_000n;
  const sweepToStranger = encodeFunctionData({
    abi,
    functionName: "execute",
    args: ["0x04", [encodeAbiParameters([{ type: "address" }, { type: "address" }, { type: "uint256" }], [USDC, STRANGER as Hex, 0n])], deadline],
  });
  assert.deepEqual(guardRebalanceTx(execute(sweepToStranger), context), { ok: false, reason: "COMMAND_NOT_ALLOWED" });
  const swapToStranger = plan().map((op) => (op.name === "CL_SWAP_EXACT_IN" ? { ...op, recipient: STRANGER } : op));
  assert.deepEqual(guardRebalanceTx(execute(encodeRebalanceExecute(swapToStranger, deadline)), context), { ok: false, reason: "RECIPIENT_NOT_ALLOWED" });
  const mintToStranger = plan({ wallet: STRANGER, stakeNewPosition: false });
  assert.deepEqual(guardRebalanceTx(execute(encodeRebalanceExecute(mintToStranger, deadline)), context), { ok: false, reason: "RECIPIENT_NOT_ALLOWED" });
  const otherGauge = plan({ position: { tokenId: 42n, liquidity: 1000n, gauge: STRANGER, staked: true } });
  assert.deepEqual(guardRebalanceTx(execute(encodeRebalanceExecute(otherGauge, deadline)), context), { ok: false, reason: "GAUGE_NOT_ALLOWED" });
  const otherToken = plan({ funds: [{ token: STRANGER, amount: 1n }] });
  assert.deepEqual(guardRebalanceTx(execute(encodeRebalanceExecute(otherToken, deadline)), context), { ok: false, reason: "TOKEN_NOT_ALLOWED" });
  const otherFactory = plan({ clFactory: STRANGER });
  assert.deepEqual(guardRebalanceTx(execute(encodeRebalanceExecute(otherFactory, deadline)), context), { ok: false, reason: "FACTORY_NOT_ALLOWED" });
  // The allow-revert flag on a command is refused.
  const encoded = plan().map(encodeRebalanceOp);
  const flaggedCommands = `0x${encoded.map((entry, index) => (index === 0 ? entry.commandByte | 0x80 : entry.commandByte).toString(16).padStart(2, "0")).join("")}` as Hex;
  const flagged = encodeFunctionData({ abi, functionName: "execute", args: [flaggedCommands, encoded.map((entry) => entry.input), deadline] });
  assert.deepEqual(guardRebalanceTx(execute(flagged), context), { ok: false, reason: "COMMAND_NOT_ALLOWED" });
  assert.deepEqual(guardRebalanceTx(execute("0x3593564c" as Hex), context), { ok: false, reason: "NOT_DECODED" });
});

test("permissions and operations are bound to this position, pool, spacing and fund amounts", () => {
  const approve = (amount: bigint) => encodeFunctionData({ abi, functionName: "approve", args: [chain.metarouter as Hex, amount] });
  assert.deepEqual(guardRebalanceTx({ to: USDC, data: approve(5n), value: 0n }, context), { ok: true, kind: "approve_token" });
  assert.deepEqual(guardRebalanceTx({ to: USDC, data: approve(2n ** 256n - 1n), value: 0n }, context), { ok: false, reason: "AMOUNT_NOT_ALLOWED" });
  assert.deepEqual(guardRebalanceTx({ to: CBBTC, data: approve(1n), value: 0n }, context), { ok: false, reason: "AMOUNT_NOT_ALLOWED" }, "no fund, no allowance");
  assert.deepEqual(guardRebalanceTx({ to: chain.positionManager, data: approve(43n), value: 0n }, context), { ok: false, reason: "POSITION_NOT_ALLOWED" });

  const other = (overrides: Partial<Parameters<typeof buildRebalanceOps>[0]>) => guardRebalanceTx(execute(encodeRebalanceExecute(plan(overrides), 1_800_000_000n)), context);
  assert.deepEqual(other({ position: { tokenId: 43n, liquidity: 1000n, gauge: GAUGE, staked: true } }), { ok: false, reason: "POSITION_NOT_ALLOWED" });
  assert.deepEqual(other({ swap: { pool: STRANGER, tokenIn: USDC, sharePips: 400_000n, minAmountOut: 7n } }), { ok: false, reason: "POOL_NOT_ALLOWED" });
  assert.deepEqual(other({ funds: [{ token: USDC, amount: 6n }] }), { ok: false, reason: "AMOUNT_NOT_ALLOWED" });
  assert.deepEqual(other({ mint: { token0: USDC, token1: CBBTC, tickSpacing: 200, tickLower: -62200, tickUpper: -61200, amount0Min: 8n, amount1Min: 9n } }), { ok: false, reason: "COMMAND_NOT_ALLOWED" });
});

test("the same token funded twice is refused even when each command matches the amount", () => {
  const ops = plan();
  const fund = ops.find((op) => op.name === "FUND_ERC20")!;
  const doubled = [...ops.slice(0, ops.indexOf(fund) + 1), fund, ...ops.slice(ops.indexOf(fund) + 1)];
  assert.deepEqual(guardRebalanceTx(execute(encodeRebalanceExecute(doubled, 1_800_000_000n)), context), { ok: false, reason: "AMOUNT_NOT_ALLOWED" });
});

test("zero minimums, a zero minOut or mint ticks other than the reviewed range are refused", () => {
  const guard = (ops: ReturnType<typeof plan>) => guardRebalanceTx(execute(encodeRebalanceExecute(ops, 1_800_000_000n)), context);
  assert.deepEqual(guard(plan({ exitMinimums: { amount0Min: 0n, amount1Min: 0n } })), { ok: false, reason: "AMOUNT_NOT_ALLOWED" });
  assert.deepEqual(guard(plan({ swap: { pool: POOL, tokenIn: USDC, sharePips: 400_000n, minAmountOut: 0n } })), { ok: false, reason: "AMOUNT_NOT_ALLOWED" });
  const mint = { token0: USDC, token1: CBBTC, tickSpacing: 100, tickLower: -62200, tickUpper: -61300, amount0Min: 8n, amount1Min: 9n };
  assert.deepEqual(guard(plan({ mint: { ...mint, amount0Min: 0n, amount1Min: 0n } })), { ok: false, reason: "AMOUNT_NOT_ALLOWED" });
  assert.deepEqual(guard(plan({ mint: { ...mint, tickLower: -887200, tickUpper: 887200 } })), { ok: false, reason: "RANGE_NOT_ALLOWED" });
  assert.deepEqual(guard(plan({ swap: null })), { ok: false, reason: "COMMAND_MISSING" }, "the plan's swap cannot be dropped");
  assert.deepEqual(guardRebalanceTx(execute(encodeRebalanceExecute(plan({ swap: null }), 1_800_000_000n)), { ...context, swap: null, minimums: { ...context.minimums, swapOut: null } }), { ok: true, kind: "execute" }, "no swap is fine when the plan has none");
});

test("a second swap or a second mint in one execute is refused", () => {
  const ops = plan();
  const swap = ops.find((op) => op.name === "CL_SWAP_EXACT_IN")!;
  const mint = ops.find((op) => op.name === "MINT_CL_POSITION")!;
  const twoSwaps = [...ops.slice(0, ops.indexOf(swap) + 1), swap, ...ops.slice(ops.indexOf(swap) + 1)];
  assert.deepEqual(guardRebalanceTx(execute(encodeRebalanceExecute(twoSwaps, 1_800_000_000n)), context), { ok: false, reason: "COMMAND_NOT_ALLOWED" });
  const twoMints = [...ops.slice(0, -1), { ...mint, recipient: WALLET }, ops.at(-1)!];
  assert.deepEqual(guardRebalanceTx(execute(encodeRebalanceExecute(twoMints, 1_800_000_000n)), context), { ok: false, reason: "COMMAND_NOT_ALLOWED" });
});

test("the swap must spend exactly the plan's token and encoded share", () => {
  const guard = (swap: NonNullable<Parameters<typeof plan>[0]>["swap"]) => guardRebalanceTx(execute(encodeRebalanceExecute(plan({ swap }), 1_800_000_000n)), context);
  assert.deepEqual(guard({ pool: POOL, tokenIn: USDC, sharePips: 600_000n, minAmountOut: 7n }), { ok: false, reason: "AMOUNT_NOT_ALLOWED" });
  assert.deepEqual(guard({ pool: POOL, tokenIn: CBBTC, sharePips: 400_000n, minAmountOut: 7n }), { ok: false, reason: "TOKEN_NOT_ALLOWED" });
});

test("the mint must spend the whole router balance of both tokens", () => {
  const data = encodeRebalanceExecute(plan(), 1_800_000_000n);
  // Re-encode the mint input with half spends: 500000 pips instead of 1000000.
  const half = data.replace(/(0{58}0f4240)/g, (match, _g, offset) => (offset > 0 ? "0".repeat(59) + "7a120" : match));
  assert.notEqual(half, data);
  assert.deepEqual(guardRebalanceTx(execute(half as Hex), context), { ok: false, reason: "AMOUNT_NOT_ALLOWED" });
});

test("a batch without its closing commands, its mint or its stake is refused", () => {
  const without = (name: string) => plan().filter((op) => op.name !== name);
  for (const name of ["UNSTAKE_GAUGE", "DECREASE_CL_LIQUIDITY", "COLLECT_CL_FEES", "BURN_CL_POSITION", "CL_SWAP_EXACT_IN", "MINT_CL_POSITION", "STAKE_GAUGE"]) {
    assert.deepEqual(guardRebalanceTx(execute(encodeRebalanceExecute(without(name), 1_800_000_000n)), context), { ok: false, reason: "COMMAND_MISSING" }, name);
  }
  const noMintNoStake = plan().filter((op) => op.name !== "MINT_CL_POSITION" && op.name !== "STAKE_GAUGE");
  assert.deepEqual(guardRebalanceTx(execute(encodeRebalanceExecute(noMintNoStake, 1_800_000_000n)), context), { ok: false, reason: "COMMAND_MISSING" });
  // An unstaked position has no unstake; a plan that does not stake has no stake.
  const unstaked = plan({ position: { tokenId: 42n, liquidity: 1000n, gauge: GAUGE, staked: false }, stakeNewPosition: false });
  assert.deepEqual(guardRebalanceTx(execute(encodeRebalanceExecute(unstaked, 1_800_000_000n)), { ...context, staked: false, stakeNew: false }), { ok: true, kind: "execute" });
  assert.deepEqual(guardRebalanceTx(execute(encodeRebalanceExecute(plan(), 1_800_000_000n)), { ...context, staked: false, stakeNew: false }), { ok: false, reason: "COMMAND_NOT_ALLOWED" });
});
