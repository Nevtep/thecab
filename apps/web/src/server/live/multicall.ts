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

/** How long a read waits for others of the same block before it is sent. */
const GATHER_MS = 5;

type Waiting = { calls: LiveCall[]; resolve: (results: LiveCallResult[]) => void; reject: (error: unknown) => void };
type Request = { chainId: number; block: BlockTag; chunkSize: number; rpc: typeof alchemyRpc };

const gathering = new WeakMap<typeof alchemyRpc, Map<string, Waiting[]>>();

/** Sends together what several readers asked for; if that fails, each one on its own. */
async function send(request: Request, readers: Waiting[]) {
  const own = (reader: Waiting) => aggregate({ ...request, calls: reader.calls }).then(reader.resolve, reader.reject);
  if (readers.length === 1) return own(readers[0]);
  try {
    const results = await aggregate({ ...request, calls: readers.flatMap((reader) => reader.calls) });
    let offset = 0;
    for (const reader of readers) reader.resolve(results.slice(offset, offset += reader.calls.length));
  } catch {
    await Promise.all(readers.map(own));
  }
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
  /** Heavy reads that would not fit in a request shared with others. */
  alone?: boolean;
  /** Injectable for tests; defaults to the Alchemy JSON-RPC client. */
  rpc?: typeof alchemyRpc;
}): Promise<LiveCallResult[]> {
  const request = { chainId: input.chainId, block: input.block, chunkSize: input.chunkSize ?? DEFAULT_CHUNK_SIZE, rpc: input.rpc ?? alchemyRpc };
  if (input.calls.length === 0) return [];
  if (input.alone) return aggregate({ ...request, calls: input.calls });

  return new Promise((resolve, reject) => {
    const queues = gathering.get(request.rpc) ?? new Map<string, Waiting[]>();
    gathering.set(request.rpc, queues);
    const key = `${request.chainId}:${request.block}:${request.chunkSize}`;
    const waiting = queues.get(key);
    if (waiting) {
      waiting.push({ calls: input.calls, resolve, reject });
      return;
    }
    const readers: Waiting[] = [{ calls: input.calls, resolve, reject }];
    queues.set(key, readers);
    setTimeout(() => {
      queues.delete(key);
      void send(request, readers);
    }, GATHER_MS);
  });
}

async function aggregate(input: Request & { calls: LiveCall[] }): Promise<LiveCallResult[]> {
  const { rpc, chunkSize } = input;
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
