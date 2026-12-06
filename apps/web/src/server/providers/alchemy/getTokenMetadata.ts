import { alchemyRpc } from "@/server/providers/alchemy/rpc";

export type AlchemyTokenMetadata = {
  name: string | null;
  symbol: string | null;
  decimals: number | null;
  logo: string | null;
};

/**
 * ERC-20 name/symbol/decimals via `alchemy_getTokenMetadata`. The provider has
 * no spam or verification signal, so callers must not infer one from it.
 */
export async function getAlchemyTokenMetadata(tokenAddress: string, chainId: number) {
  return alchemyRpc<AlchemyTokenMetadata>("alchemy_getTokenMetadata", [tokenAddress], { chainId });
}
