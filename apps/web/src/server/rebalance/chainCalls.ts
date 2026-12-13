/**
 * Simulation adapter of the rebalance plan (fase 8, F8-T4). Calls run together with `eth_simulateV1` on the state of
 * the block the plan was read at, so permissions, the exit, the quote and the batch see one state. It goes through
 * the project's Alchemy endpoint of the chain and keeps revert data so a failure can be named. Nothing is signed or
 * sent: `validation: false` runs the wallet's calls without a signature.
 */
import { decodeErrorResult, decodeFunctionResult, encodeFunctionData, hexToBigInt, type Hex } from "viem";

import { getEnv } from "@/server/env";
import { alchemyRpcUrl } from "@/server/providers/alchemy/rpc";

import { metaquoterAbi, rebalanceErrorAbi } from "./abis";

export type SimCall = { from?: string; to: string; data: Hex };
export type SimLog = { address: string; topics: string[]; data: Hex };
export type SimResult = { ok: true; data: Hex; logs: SimLog[] } | { ok: false; reason: string };
export type SimulateCalls = (input: { chainId: number; block: bigint; calls: SimCall[] }) => Promise<SimResult[] | null>;

type RpcBody = { jsonrpc: "2.0"; id: number; method: string; params: unknown[] };
type RpcAnswer = {
  result?: Array<{ calls: Array<{ status: string; returnData?: Hex; logs?: SimLog[]; error?: { message?: string } }> }>;
  error?: { message?: string };
};

const TRANSFER_TOPIC = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";

/** The error name or revert string of a failed call; the node message when the data says nothing more. */
export function describeRevert(revertData: Hex | null | undefined, message: string): string {
  if (!revertData || revertData === "0x") return message;
  try {
    const decoded = decodeErrorResult({ abi: rebalanceErrorAbi, data: revertData });
    const name: string = decoded.errorName;
    // viem decodes `Error(string)` and `Panic(uint256)` with any ABI.
    if (name === "Error" || name === "Panic") return String((decoded.args as readonly unknown[] | undefined)?.[0] ?? message);
    return name;
  } catch {
    return message;
  }
}

/** Runs the calls in one simulated block on top of `block`; null when the request itself fails. */
export async function simulateCallsWith(
  input: { chainId: number; block: bigint; calls: SimCall[] },
  send: (body: RpcBody) => Promise<RpcAnswer>,
): Promise<SimResult[] | null> {
  const answer = await send({
    jsonrpc: "2.0",
    id: 1,
    method: "eth_simulateV1",
    params: [{ blockStateCalls: [{ calls: input.calls }], validation: false }, `0x${input.block.toString(16)}`],
  });
  const calls = answer.result?.[0]?.calls;
  if (answer.error || !calls || calls.length !== input.calls.length) return null;
  return calls.map((call) => call.status === "0x1"
    ? {
        ok: true as const,
        data: call.returnData ?? "0x",
        logs: (call.logs ?? []).map((log) => ({ address: log.address.toLowerCase(), topics: log.topics, data: log.data })),
      }
    : { ok: false as const, reason: describeRevert(call.returnData, call.error?.message ?? "execution reverted") });
}

export const alchemySimulateCalls: SimulateCalls = (input) => simulateCallsWith(input, async (body) => {
  const response = await fetch(alchemyRpcUrl(input.chainId, getEnv()), {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    cache: "no-store",
  });
  return response.ok ? ((await response.json()) as RpcAnswer) : { error: { message: `HTTP_${response.status}` } };
});

export function encodeQuote(input: { pool: string; tokenIn: string; amountIn: bigint }): Hex {
  return encodeFunctionData({
    abi: metaquoterAbi,
    functionName: "quoteExactInputSingleV3",
    args: [input.pool as Hex, input.tokenIn as Hex, input.amountIn, 0n],
  });
}

export function decodeQuote(data: Hex) {
  const [amountOut, sqrtPriceX96After, initializedTicksCrossed] = decodeFunctionResult({
    abi: metaquoterAbi,
    functionName: "quoteExactInputSingleV3",
    data,
  });
  return { amountOut, sqrtPriceX96After, initializedTicksCrossed };
}

const topicAddress = (topic: string | undefined) => (topic ? `0x${topic.slice(-40)}`.toLowerCase() : "");

/** Sum of ERC20 `Transfer`s of `token` to `to` in these logs, leaving out those sent by `exceptFrom`. */
export function transfersTo(logs: SimLog[], token: string, to: string, exceptFrom?: string): bigint {
  return logs
    .filter((log) => log.address.toLowerCase() === token.toLowerCase() && log.topics[0] === TRANSFER_TOPIC && log.topics.length === 3)
    .filter((log) => topicAddress(log.topics[2]) === to.toLowerCase() && (!exceptFrom || topicAddress(log.topics[1]) !== exceptFrom.toLowerCase()))
    .reduce((sum, log) => sum + hexToBigInt(log.data), 0n);
}
