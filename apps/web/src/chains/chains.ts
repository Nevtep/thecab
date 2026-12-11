export const SUPPORTED_CHAIN_ID = 8453;

/** Placeholder address that stands for the chain's native coin wherever a token address is expected. */
export const NATIVE_TOKEN_ADDRESS = "0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee";

export type SupportedChainKey = "base";

export type SupportedChain = {
  key: SupportedChainKey;
  chainId: number;
  name: string;
  network: string;
  explorerBaseUrl: string;
  alchemyNetwork: string;
  rpcUrlEnvVar: string;
  aerodromePositionManagerAddress: string;
  /** Native coin symbol; it always has 18 decimals. */
  nativeSymbol: string;
  /** Wrapped native token (WETH9 interface: `Deposit`/`Withdrawal`). */
  wrappedNativeAddress: string;
  /** Small chain-scoped bootstrap of core assets (lowercase address -> symbol), spec 004 FR-023. */
  coreTokens: Readonly<Record<string, string>>;
};

export const SUPPORTED_CHAINS: Record<SupportedChainKey, SupportedChain> = {
  base: {
    key: "base",
    chainId: SUPPORTED_CHAIN_ID,
    name: "Base",
    network: "base",
    explorerBaseUrl: "https://basescan.org",
    alchemyNetwork: "base-mainnet",
    rpcUrlEnvVar: "ALCHEMY_BASE_RPC_URL",
    aerodromePositionManagerAddress: "0x827922686190790b37229fd06084350e74485b72",
    nativeSymbol: "ETH",
    wrappedNativeAddress: "0x4200000000000000000000000000000000000006",
    coreTokens: {
      "0x4200000000000000000000000000000000000006": "WETH",
      "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913": "USDC",
      "0xcbb7c0000ab88b473b1f5afd9ef808440eed33bf": "cbBTC",
      "0x60a3e35cc302bfa44cb288bc5a4f316fdb1adb42": "EURC",
      "0x940181a94a35a4569e4529a3cdfb74e38fd98631": "AERO",
      "0x3f5bf3edac59d650d8fdf9657a71f2f904a3a4ee": "AERO",
    },
  },
} as const;

export function getSupportedChain(chainId: number): SupportedChain | undefined {
  return Object.values(SUPPORTED_CHAINS).find((chain) => chain.chainId === chainId);
}

export function assertSupportedChain(chainId: number): SupportedChain {
  const chain = getSupportedChain(chainId);
  if (!chain) {
    throw new Error(`UNSUPPORTED_CHAIN:${chainId}`);
  }

  return chain;
}


export function getAlchemyNetwork(chainId: number): string {
  return assertSupportedChain(chainId).alchemyNetwork;
}

export function getExplorerBaseUrl(chainId: number): string {
  return assertSupportedChain(chainId).explorerBaseUrl;
}

export function getExplorerTxUrl(chainId: number, txHash: string): string {
  return `${getExplorerBaseUrl(chainId)}/tx/${txHash}`;
}

export function getExplorerTokenUrl(chainId: number, tokenAddress: string, tokenId?: string | null): string {
  const suffix = tokenId ? `?a=${tokenId}` : "";
  return `${getExplorerBaseUrl(chainId)}/token/${tokenAddress}${suffix}`;
}

/** True when the address is in the chain's core-asset bootstrap; unsupported chains have none. */
export function isCoreChainToken(chainId: number, tokenAddress: string | null | undefined): boolean {
  const address = tokenAddress?.toLowerCase();
  return Boolean(address && getSupportedChain(chainId)?.coreTokens[address]);
}
