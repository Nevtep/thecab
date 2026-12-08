import { decodeFunctionResult, encodeFunctionData, parseAbi, type Abi, type Address, type Hex } from "viem";

import { alchemyRpc } from "@/server/providers/alchemy/rpc";

export const MULTICALL3_ADDRESS: Address = "0xcA11bde05977b3631167028862bE2a173976CA11";
const MULTICALL3_ABI = parseAbi([
  "function aggregate3((address target,bool allowFailure,bytes callData)[] calls) payable returns ((bool success,bytes returnData)[] returnData)",
]);
const DEFAULT_CHUNK_SIZE = 200;
/** Chunks in flight at once: the same requests as one by one, without waiting for each. */
const CHUNK_CONCURRENCY = 4;

export type LiveCall = {
  target: Address;
  abi: Abi;
  functionName: string;
  args?: readonly unknown[];
};

export type LiveCallResult<T = unknown> =
  | { status: "success"; value: T }
  | { status: "failure"; reason: string };

export type BlockTag = bigint | "latest";

function toBlockParam(block: BlockTag) {
  return block === "latest" ? "latest" : `0x${block.toString(16)}`;
}

/** Latest block and its time in one request, never served from cache. */
export async function readLatestBlock(chainId: number) {
  const block = await alchemyRpc<{ number: string; timestamp: string }>("eth_getBlockByNumber", ["latest", false], { chainId, cacheTtlMs: 0 });
  return { number: BigInt(block.number), timestamp: new Date(Number(BigInt(block.timestamp)) * 1000) };
}

/**
 * Multicall3 `aggregate3` with `allowFailure`: one reverting call never fails the
 * batch. Results keep the input order. Every read names its block explicitly;
 * pass a concrete number to make a whole snapshot consistent.
 */
export async function multicall(input: {
  chainId: number;
  calls: LiveCall[];
  block: BlockTag;
  chunkSize?: number;
  /** Injectable for tests; defaults to the Alchemy JSON-RPC client. */
  rpc?: typeof alchemyRpc;
}): Promise<LiveCallResult[]> {
  const rpc = input.rpc ?? alchemyRpc;
  const chunkSize = input.chunkSize ?? DEFAULT_CHUNK_SIZE;
  const chunks = Array.from({ length: Math.ceil(input.calls.length / chunkSize) }, (_, i) => input.calls.slice(i * chunkSize, (i + 1) * chunkSize));

  const readChunk = async (chunk: LiveCall[]) => {
    const results: LiveCallResult[] = [];
    const encoded = chunk.map((call) => ({
      target: call.target,
      allowFailure: true,
      callData: encodeFunctionData({ abi: call.abi, functionName: call.functionName, args: call.args as never }),
    }));
    const data = encodeFunctionData({ abi: MULTICALL3_ABI, functionName: "aggregate3", args: [encoded] });
    const raw = await rpc<Hex>(
      "eth_call",
      [{ to: MULTICALL3_ADDRESS, data }, toBlockParam(input.block)],
      { chainId: input.chainId, cacheTtlMs: 0 },
    );
    const decoded = decodeFunctionResult({ abi: MULTICALL3_ABI, functionName: "aggregate3", data: raw }) as ReadonlyArray<{
      success: boolean;
      returnData: Hex;
    }>;
    decoded.forEach((entry, index) => {
      const call = chunk[index];
      if (!entry.success) {
        results.push({ status: "failure", reason: "call_reverted" });
        return;
      }
      try {
        results.push({
          status: "success",
          value: decodeFunctionResult({ abi: call.abi, functionName: call.functionName, data: entry.returnData }),
        });
      } catch {
        results.push({ status: "failure", reason: "decode_failed" });
      }
    });
    return results;
  };

  const byChunk: LiveCallResult[][] = [];
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(CHUNK_CONCURRENCY, chunks.length) }, async () => {
    while (next < chunks.length) {
      const index = next++;
      byChunk[index] = await readChunk(chunks[index]);
    }
  }));
  return byChunk.flat();
}
