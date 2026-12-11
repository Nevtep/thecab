/**
 * `eth_call` adapters of the rebalance plan (fase 8, F8-T4): the Slipstream Metaquoter and the simulation of a
 * transaction from the wallet. They go through the project's Alchemy endpoint of the chain, uncached, and keep the
 * revert data so a failure can be named. Nothing here signs or sends.
 */
import { decodeErrorResult, decodeFunctionResult, encodeFunctionData, type Hex } from "viem";

import { alchemyRpcUrl } from "@/server/providers/alchemy/rpc";
import { getEnv } from "@/server/env";

import { metaquoterAbi, rebalanceErrorAbi } from "./abis";

export type EthCallResult = { ok: true; data: Hex } | { ok: false; revertData: Hex | null; message: string };
export type EthCallTx = { chainId: number; to: string; data: Hex; from?: string; value?: bigint };
export type EthCall = (tx: EthCallTx) => Promise<EthCallResult>;

/** `eth_call` at the latest block through the chain's Alchemy endpoint, keeping the revert data. */
export const alchemyEthCall: EthCall = async (tx) => {
  const params = [{
    to: tx.to,
    data: tx.data,
    ...(tx.from ? { from: tx.from } : {}),
    ...(tx.value ? { value: `0x${tx.value.toString(16)}` } : {}),
  }, "latest"];
  const response = await fetch(alchemyRpcUrl(tx.chainId, getEnv()), {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: Date.now(), method: "eth_call", params }),
    cache: "no-store",
  });
  if (!response.ok) return { ok: false, revertData: null, message: `HTTP_${response.status}` };
  const json = (await response.json()) as { result?: Hex; error?: { message?: string; data?: unknown } };
  if (json.error) {
    const data = typeof json.error.data === "string" && json.error.data.startsWith("0x") ? (json.error.data as Hex) : null;
    return { ok: false, revertData: data, message: json.error.message ?? "eth_call failed" };
  }
  return { ok: true, data: json.result ?? "0x" };
};

/** The error name or revert string of a failed call; the node message when the data says nothing more. */
export function describeRevert(revertData: Hex | null, message: string): string {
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

export async function quoteExactInputSingle(
  input: { chainId: number; metaquoter: string; pool: string; tokenIn: string; amountIn: bigint },
  ethCall: EthCall = alchemyEthCall,
): Promise<{ ok: true; amountOut: bigint; sqrtPriceX96After: bigint; initializedTicksCrossed: number } | { ok: false; reason: string }> {
  const data = encodeFunctionData({
    abi: metaquoterAbi,
    functionName: "quoteExactInputSingleV3",
    args: [input.pool as Hex, input.tokenIn as Hex, input.amountIn, 0n],
  });
  const result = await ethCall({ chainId: input.chainId, to: input.metaquoter, data });
  if (!result.ok) return { ok: false, reason: describeRevert(result.revertData, result.message) };
  const [amountOut, sqrtPriceX96After, initializedTicksCrossed] = decodeFunctionResult({
    abi: metaquoterAbi,
    functionName: "quoteExactInputSingleV3",
    data: result.data,
  });
  return { ok: true, amountOut, sqrtPriceX96After, initializedTicksCrossed };
}

/** Runs the transaction as the wallet would send it, at the latest block, without sending it. */
export async function simulateTransaction(
  tx: { chainId: number; from: string; to: string; data: Hex },
  ethCall: EthCall = alchemyEthCall,
): Promise<{ status: "ok" } | { status: "failed"; reason: string }> {
  const result = await ethCall(tx);
  return result.ok ? { status: "ok" } : { status: "failed", reason: describeRevert(result.revertData, result.message) };
}
