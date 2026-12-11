import assert from "node:assert/strict";
import test from "node:test";

import { encodeAbiParameters, encodeErrorResult, encodeFunctionResult, pad } from "viem";

import { metaquoterAbi, rebalanceErrorAbi } from "./abis";
import { decodeQuote, describeRevert, encodeQuote, simulateCallsWith, transfersTo, type SimLog } from "./chainCalls";

const POOL = "0x00000000000000000000000000000000000000bb";
const USDC = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913";
const TRANSFER = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";

test("calls are simulated together on the state of the snapshot block, and each result keeps its logs or revert", async () => {
  const bodies: unknown[] = [];
  const revert = encodeErrorResult({ abi: rebalanceErrorAbi, errorName: "TooLittleReceived", args: [10n, 9n] });
  const results = await simulateCallsWith(
    { chainId: 8453, block: 1000n, calls: [{ from: "0xaa", to: "0xbb", data: "0x12" }, { to: "0xcc", data: "0x34" }] },
    async (body) => {
      bodies.push(body);
      return { result: [{ calls: [
        { status: "0x1", returnData: "0xabcd", logs: [{ address: "0xT", topics: ["0x1"], data: "0x" }] },
        { status: "0x0", returnData: revert, error: { message: "execution reverted" } },
      ] }] };
    },
  );
  const params = (bodies[0] as { method: string; params: [{ blockStateCalls: [{ calls: unknown[] }]; validation: boolean }, string] });
  assert.equal(params.method, "eth_simulateV1");
  assert.equal(params.params[1], "0x3e8", "pinned to the snapshot block");
  assert.equal(params.params[0].validation, false);
  assert.deepEqual(params.params[0].blockStateCalls[0].calls, [{ from: "0xaa", to: "0xbb", data: "0x12" }, { to: "0xcc", data: "0x34" }]);
  assert.deepEqual(results, [
    { ok: true, data: "0xabcd", logs: [{ address: "0xt", topics: ["0x1"], data: "0x" }] },
    { ok: false, reason: "TooLittleReceived" },
  ]);
});

test("a failed request is null, never an empty success", async () => {
  assert.equal(await simulateCallsWith({ chainId: 8453, block: 1n, calls: [] }, async () => ({ error: { message: "boom" } })), null);
});

test("the quote call round-trips its arguments and result", () => {
  const data = encodeQuote({ pool: POOL, tokenIn: USDC, amountIn: 1000n });
  assert.ok(data.startsWith("0x"));
  const result = encodeFunctionResult({ abi: metaquoterAbi, functionName: "quoteExactInputSingleV3", result: [990n, 123n, 2] });
  assert.deepEqual(decodeQuote(result), { amountOut: 990n, sqrtPriceX96After: 123n, initializedTicksCrossed: 2 });
});

test("transfers to an address are summed per token, optionally excluding a sender", () => {
  const log = (token: string, from: string, to: string, amount: bigint): SimLog => ({
    address: token,
    topics: [TRANSFER, pad(from as `0x${string}`), pad(to as `0x${string}`)],
    data: encodeAbiParameters([{ type: "uint256" }], [amount]),
  });
  const router = "0x00000000000000000000000000000000000000a1";
  const logs = [log(USDC, POOL, router, 5n), log(USDC, POOL, router, 7n), log(USDC, router, POOL, 3n), log(POOL, POOL, router, 9n)];
  assert.equal(transfersTo(logs, USDC, router), 12n);
  assert.equal(transfersTo(logs, USDC, POOL, router), 0n, "the router's own transfers are excluded");
});

test("reverts decode Metarouter errors, revert strings, and fall back to the node message", () => {
  assert.equal(describeRevert(encodeErrorResult({ abi: rebalanceErrorAbi, errorName: "Expired" }), "x"), "Expired");
  const reason = `0x08c379a0${encodeAbiParameters([{ type: "string" }], ["Price slippage check"]).slice(2)}` as const;
  assert.equal(describeRevert(reason, "x"), "Price slippage check");
  assert.equal(describeRevert("0xdeadbeef", "execution reverted: NA"), "execution reverted: NA");
  assert.equal(describeRevert(null, "execution reverted"), "execution reverted");
});
