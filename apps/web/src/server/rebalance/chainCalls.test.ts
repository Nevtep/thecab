import assert from "node:assert/strict";
import test from "node:test";

import { encodeAbiParameters, encodeErrorResult, encodeFunctionResult } from "viem";

import { metaquoterAbi, rebalanceErrorAbi } from "./abis";
import { describeRevert, quoteExactInputSingle, simulateTransaction, type EthCall } from "./chainCalls";

const POOL = "0x00000000000000000000000000000000000000bb";
const USDC = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913";
const QUOTER = "0x1ddfec5058180c207f55bb77d95acdd0d8227868";

test("a quote decodes the output, the price after and the ticks crossed", async () => {
  const calls: unknown[] = [];
  const ethCall: EthCall = async (tx) => {
    calls.push(tx);
    return { ok: true, data: encodeFunctionResult({ abi: metaquoterAbi, functionName: "quoteExactInputSingleV3", result: [990n, 123n, 2] }) };
  };
  const quote = await quoteExactInputSingle({ chainId: 8453, metaquoter: QUOTER, pool: POOL, tokenIn: USDC, amountIn: 1000n }, ethCall);
  assert.deepEqual(quote, { ok: true, amountOut: 990n, sqrtPriceX96After: 123n, initializedTicksCrossed: 2 });
  assert.equal((calls[0] as { to: string }).to, QUOTER);
  assert.equal((calls[0] as { from?: string }).from, undefined, "a quote carries no wallet address");
});

test("a failed quote is reported, not replaced by an estimate", async () => {
  const quote = await quoteExactInputSingle(
    { chainId: 8453, metaquoter: QUOTER, pool: POOL, tokenIn: USDC, amountIn: 1000n },
    async () => ({ ok: false, revertData: null, message: "execution reverted" }),
  );
  assert.deepEqual(quote, { ok: false, reason: "execution reverted" });
});

test("a simulation runs from the wallet and names the revert", async () => {
  const seen: unknown[] = [];
  const revert = encodeErrorResult({ abi: rebalanceErrorAbi, errorName: "TooLittleReceived", args: [10n, 9n] });
  const failed = await simulateTransaction({ chainId: 8453, from: "0xaa", to: "0xbb", data: "0x1234" }, async (tx) => {
    seen.push(tx);
    return { ok: false, revertData: revert, message: "execution reverted" };
  });
  assert.deepEqual(failed, { status: "failed", reason: "TooLittleReceived" });
  assert.equal((seen[0] as { from: string }).from, "0xaa");
  const ok = await simulateTransaction({ chainId: 8453, from: "0xaa", to: "0xbb", data: "0x1234" }, async () => ({ ok: true, data: "0x" }));
  assert.deepEqual(ok, { status: "ok" });
});

test("reverts decode Metarouter errors, revert strings, and fall back to the node message", () => {
  assert.equal(describeRevert(encodeErrorResult({ abi: rebalanceErrorAbi, errorName: "Expired" }), "x"), "Expired");
  const reason = `0x08c379a0${encodeAbiParameters([{ type: "string" }], ["Price slippage check"]).slice(2)}` as const;
  assert.equal(describeRevert(reason, "x"), "Price slippage check");
  assert.equal(describeRevert("0xdeadbeef", "execution reverted: NA"), "execution reverted: NA");
  assert.equal(describeRevert(null, "execution reverted"), "execution reverted");
});
