import { erc20Abi, type Address } from "viem";

import { OFFICIAL_MELLOW_AERODROME_STRATEGIES } from "@/server/protocols/mellow/officialStrategies";
import { getAlchemyWalletTokens } from "@/server/providers/alchemy/getWalletTokens";
import type { OverviewProtocolPosition } from "@/server/protocol-positions/protocolPositions.types";
import { readMellowStrategyPositions, type ReadMellowStrategyPositionsResult } from "@/server/protocol-positions/readMellowStrategyPositions";

import { multicall as defaultMulticall } from "./multicall";

type MellowWrapper = NonNullable<ReadMellowStrategyPositionsResult["artifacts"]>["wrappers"][number];

/** One strategy exposure the wallet holds, valued by its current shares. */
export type LiveStrategy = {
  wrapperAddress: string;
  poolAddress: string | null;
  valueUsd: number | null;
  isInRange: boolean | null;
  row: OverviewProtocolPosition;
  wrapper: MellowWrapper;
};

export type LiveStrategiesResult = { strategies: LiveStrategy[]; reasonCodes: string[] };

export type LiveStrategiesDeps = {
  getTokens?: typeof getAlchemyWalletTokens;
  readMellow?: typeof readMellowStrategyPositions;
  multicall?: typeof defaultMulticall;
};

type WalletToken = Record<string, unknown>;

/**
 * Wrapper candidates: the official Mellow wrappers by address, plus wallet tokens that identify
 * themselves as Mellow strategies (wrappers the official list does not cover).
 */
function wrapperCandidates(chainId: number, walletTokens: WalletToken[]) {
  const candidates = new Map<string, WalletToken>();
  if (chainId === 8453) {
    for (const official of OFFICIAL_MELLOW_AERODROME_STRATEGIES) {
      const address = official.wrapperAddress.toLowerCase();
      candidates.set(address, { token_address: address, name: `MellowVelodromeStrategy:${official.name}` });
    }
  }
  for (const token of walletTokens) {
    const address = typeof token.token_address === "string" ? token.token_address.toLowerCase() : null;
    const symbol = typeof token.symbol === "string" ? token.symbol.toLowerCase() : "";
    const name = typeof token.name === "string" ? token.name.toLowerCase() : "";
    if (address && (candidates.has(address) || symbol.startsWith("mvs:") || name.startsWith("mellowvelodromestrategy:"))) {
      candidates.set(address, { ...token, token_address: address });
    }
  }
  return candidates;
}

/**
 * Strategy shares held in the wallet at the snapshot block. Shares held elsewhere (for example
 * staked) are not wallet balances, so their absence here is not evidence that the exposure closed.
 */
export async function readLiveStrategies(
  input: { chainId: number; walletAddress: string; block: bigint },
  deps: LiveStrategiesDeps = {},
): Promise<LiveStrategiesResult> {
  const reasonCodes = new Set<string>();
  let walletTokens: WalletToken[] = [];
  try {
    const tokens = await (deps.getTokens ?? getAlchemyWalletTokens)(input.walletAddress, input.chainId);
    walletTokens = tokens.result as WalletToken[];
    if (tokens.truncated || (tokens.failedBalanceCount ?? 0) > 0) reasonCodes.add("strategy_enumeration_incomplete");
  } catch {
    reasonCodes.add("strategy_enumeration_unavailable");
  }

  // Balances come from the same block as the wrapper and pool state they are valued with.
  const candidates = [...wrapperCandidates(input.chainId, walletTokens)];
  const held: WalletToken[] = [];
  try {
    const balances = await (deps.multicall ?? defaultMulticall)({
      chainId: input.chainId,
      block: input.block,
      calls: candidates.map(([address]) => ({ target: address as Address, abi: erc20Abi, functionName: "balanceOf", args: [input.walletAddress] })),
    });
    candidates.forEach(([, token], i) => {
      const balance = balances[i];
      if (balance?.status !== "success") reasonCodes.add("strategy_read_incomplete");
      else if ((balance.value as bigint) > 0n) held.push({ ...token, balance: String(balance.value) });
    });
  } catch {
    reasonCodes.add("strategy_read_incomplete");
  }

  const mellow = await (deps.readMellow ?? readMellowStrategyPositions)({ ...input, walletTokens: held }).catch(() => null);
  if (!mellow || mellow.providerPartial) reasonCodes.add("strategy_read_incomplete");

  const wrappers = new Map((mellow?.artifacts?.wrappers ?? []).map((wrapper) => [wrapper.wrapperAddress, wrapper]));
  const strategies = (mellow?.rows ?? []).flatMap((row) => {
    const wrapper = row.metadata.wrapperAddress ? wrappers.get(row.metadata.wrapperAddress) : undefined;
    return wrapper
      ? [{ wrapperAddress: wrapper.wrapperAddress, poolAddress: wrapper.poolAddress, valueUsd: row.valueUsd, isInRange: row.metadata.isInRange ?? null, row, wrapper }]
      : [];
  });
  return { strategies, reasonCodes: [...reasonCodes].sort() };
}
