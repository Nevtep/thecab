import assert from "node:assert/strict";
import test from "node:test";

import { decodeFunctionData, encodeFunctionResult, parseAbi, type Hex } from "viem";

import { multicall, MULTICALL3_ADDRESS } from "./multicall";

const erc20 = parseAbi(["function balanceOf(address) view returns (uint256)"]);
const aggregate3 = parseAbi([
  "function aggregate3((address target,bool allowFailure,bytes callData)[] calls) payable returns ((bool success,bytes returnData)[] returnData)",
]);
const TOKEN = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913" as const;
const WALLET = "0x0000000000000000000000000000000000000001" as const;

function fakeRpc(outcomes: Array<"ok" | "revert" | "garbage">, seen: Array<{ batchSize: number; block: unknown; allowFailure: boolean }>) {
  return (async (method: string, params: unknown[]) => {
    assert.equal(method, "eth_call");
    const [{ to, data }, block] = params as [{ to: string; data: Hex }, unknown];
    assert.equal(to, MULTICALL3_ADDRESS);
    const { args } = decodeFunctionData({ abi: aggregate3, data });
    const calls = args[0] as ReadonlyArray<{ allowFailure: boolean }>;
    seen.push({ batchSize: calls.length, block, allowFailure: calls.every((c) => c.allowFailure) });
    const returns = calls.map((_, i) => {
      const outcome = outcomes.shift() ?? "ok";
      if (outcome === "revert") return { success: false, returnData: "0x" as Hex };
      if (outcome === "garbage") return { success: true, returnData: "0x1234" as Hex };
      return { success: true, returnData: encodeFunctionResult({ abi: erc20, functionName: "balanceOf", result: BigInt(i + 7) }) };
    });
    return encodeFunctionResult({ abi: aggregate3, functionName: "aggregate3", result: returns }) as never;
  }) as never;
}

const call = { target: TOKEN, abi: erc20, functionName: "balanceOf", args: [WALLET] } as const;

test("a reverting or undecodable call does not fail the batch and order is preserved", async () => {
  const seen: Array<{ batchSize: number; block: unknown; allowFailure: boolean }> = [];
  const results = await multicall({
    chainId: 8453,
    block: 123n,
    calls: [call, call, call],
    rpc: fakeRpc(["ok", "revert", "garbage"], seen),
  });
  assert.deepEqual(results[0], { status: "success", value: 7n });
  assert.deepEqual(results[1], { status: "failure", reason: "call_reverted" });
  assert.deepEqual(results[2], { status: "failure", reason: "decode_failed" });
  assert.deepEqual(seen, [{ batchSize: 3, block: "0x7b", allowFailure: true }]);
});

test("calls are split into chunks and every read names its block", async () => {
  const seen: Array<{ batchSize: number; block: unknown; allowFailure: boolean }> = [];
  const results = await multicall({
    chainId: 8453,
    block: "latest",
    calls: Array.from({ length: 5 }, () => call),
    chunkSize: 2,
    rpc: fakeRpc([], seen),
  });
  assert.equal(results.length, 5);
  assert.deepEqual(seen.map((s) => s.batchSize), [2, 2, 1]);
  assert.ok(seen.every((s) => s.block === "latest"));
});

test("chunks are sent together, a few at a time, and keep their order", async () => {
  let open = 0;
  let most = 0;
  let sent = 0;
  const rpc = (async (_method: string, params: unknown[]) => {
    const { args } = decodeFunctionData({ abi: aggregate3, data: (params[0] as { data: Hex }).data });
    const order = sent++;
    open += 1;
    most = Math.max(most, open);
    await new Promise((resolve) => setTimeout(resolve, 5));
    open -= 1;
    const returns = (args[0] as readonly unknown[]).map(() => ({
      success: true, returnData: encodeFunctionResult({ abi: erc20, functionName: "balanceOf", result: BigInt(order) }),
    }));
    return encodeFunctionResult({ abi: aggregate3, functionName: "aggregate3", result: returns }) as never;
  }) as never;

  const results = await multicall({ chainId: 8453, block: 1n, calls: Array.from({ length: 10 }, () => call), chunkSize: 1, rpc });

  assert.equal(most, 4);
  assert.deepEqual(results.map((result) => result.status === "success" && result.value), Array.from({ length: 10 }, (_, i) => BigInt(i)));
});

const counting = (sizes: number[], failAbove = Infinity) => (async (_method: string, params: unknown[]) => {
  const { args } = decodeFunctionData({ abi: aggregate3, data: (params[0] as { data: Hex }).data });
  const calls = args[0] as readonly unknown[];
  sizes.push(calls.length);
  if (calls.length > failAbove) throw new Error("too large");
  return encodeFunctionResult({
    abi: aggregate3,
    functionName: "aggregate3",
    result: calls.map((_, i) => ({ success: true, returnData: encodeFunctionResult({ abi: erc20, functionName: "balanceOf", result: BigInt(i) }) })),
  }) as never;
}) as never;
const values = (results: Awaited<ReturnType<typeof multicall>>) => results.map((r) => r.status === "success" && r.value);

test("readers asking at the same time and block share one request", async () => {
  const sizes: number[] = [];
  const rpc = counting(sizes);

  const [first, second] = await Promise.all([
    multicall({ chainId: 8453, block: 1n, calls: [call, call], rpc }),
    multicall({ chainId: 8453, block: 1n, calls: [call], rpc }),
    multicall({ chainId: 8453, block: 2n, calls: [call], rpc }),
  ]);

  assert.deepEqual(sizes.sort(), [1, 3]);
  assert.deepEqual([values(first), values(second)], [[0n, 1n], [2n]]);
});

test("a call that must go alone is not mixed, and a shared failure is retried per reader", async () => {
  const sizes: number[] = [];
  const rpc = counting(sizes, 1);

  const results = await Promise.all([
    multicall({ chainId: 8453, block: 1n, calls: [call], rpc }),
    multicall({ chainId: 8453, block: 1n, calls: [call], rpc }),
    multicall({ chainId: 8453, block: 1n, calls: [call], rpc, alone: true }),
  ]);

  assert.deepEqual(results.map(values), [[0n], [0n], [0n]]);
  assert.deepEqual(sizes.sort(), [1, 1, 1, 2]);
});
