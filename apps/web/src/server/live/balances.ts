import type { Address } from "viem";

import { readEngineV2SurfaceRows } from "@/server/analysis/engine-v2/materializers";

import { NATIVE_TOKEN_ADDRESS } from "@/chains/chains";

import { erc20Abi, multicall3Abi } from "./abis";
import { MULTICALL3_ADDRESS, multicall as defaultMulticall } from "./multicall";

export type LiveBalancesResult = {
  /** Raw balance per lowercase token address; a token whose read failed is absent. */
  balances: Record<string, string>;
  reasonCodes: string[];
};

/**
 * The wallet's current balance of each token, at the snapshot block (amendment 2026-12-11 of
 * `AGENTS.md`): current state only, never accounting.
 */
export async function readLiveTokenBalances(input: {
  chainId: number;
  walletAddress: string;
  block: bigint;
  tokens: string[];
  multicall?: typeof defaultMulticall;
}): Promise<LiveBalancesResult> {
  const tokens = [...new Set(input.tokens.map((token) => token.toLowerCase()))];
  const results = await (input.multicall ?? defaultMulticall)({
    chainId: input.chainId,
    block: input.block,
    // The native coin has no contract: Multicall3 reports it with `getEthBalance`.
    calls: tokens.map((token) => token === NATIVE_TOKEN_ADDRESS
      ? { target: MULTICALL3_ADDRESS, abi: multicall3Abi, functionName: "getEthBalance", args: [input.walletAddress as Address] }
      : { target: token as Address, abi: erc20Abi, functionName: "balanceOf", args: [input.walletAddress as Address] }),
  });
  const balances: Record<string, string> = {};
  const reasonCodes: string[] = [];
  tokens.forEach((token, i) => {
    const result = results[i];
    if (result?.status === "success") balances[token] = String(result.value);
    else reasonCodes.push(`token_balance_unavailable:${token}`);
  });
  return { balances, reasonCodes };
}

/** Tokens the stored analysis left idle in the wallet's pools (a database read). */
export async function readIdleTokens(input: { chainId: number; walletAddress: string }): Promise<string[]> {
  const rows = await readEngineV2SurfaceRows<{ idleLots?: Array<{ tokenAddress?: string }> }>({
    chainId: input.chainId,
    walletAddress: input.walletAddress,
    surface: "pools",
  }) ?? [];
  return [...new Set(rows.flatMap((row) => (row.idleLots ?? []).flatMap((lot) => (lot.tokenAddress ? [lot.tokenAddress.toLowerCase()] : []))))];
}
