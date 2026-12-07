import { getAlchemyWalletTokens } from "@/server/providers/alchemy/getWalletTokens";
import type { OverviewProtocolPosition } from "@/server/protocol-positions/protocolPositions.types";
import { readMellowStrategyPositions, type ReadMellowStrategyPositionsResult } from "@/server/protocol-positions/readMellowStrategyPositions";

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
};

/**
 * Strategy shares held in the wallet. Shares held elsewhere (for example staked) are not wallet
 * balances, so their absence here is not evidence that the exposure closed.
 */
export async function readLiveStrategies(
  input: { chainId: number; walletAddress: string; block: bigint },
  deps: LiveStrategiesDeps = {},
): Promise<LiveStrategiesResult> {
  let tokens: Awaited<ReturnType<typeof getAlchemyWalletTokens>>;
  try {
    tokens = await (deps.getTokens ?? getAlchemyWalletTokens)(input.walletAddress, input.chainId);
  } catch {
    return { strategies: [], reasonCodes: ["strategy_enumeration_unavailable"] };
  }
  const reasonCodes = new Set<string>();
  if (tokens.truncated || (tokens.failedBalanceCount ?? 0) > 0) reasonCodes.add("strategy_enumeration_incomplete");

  const mellow = await (deps.readMellow ?? readMellowStrategyPositions)({
    ...input,
    walletTokens: tokens.result as never,
  }).catch(() => null);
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
