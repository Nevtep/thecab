import { getSupportedChain, NATIVE_TOKEN_ADDRESS } from "@/chains/chains";

/** The reference unit that is not a token. */
export const USD_REFERENCE = "USD";

/** cbBTC is reported as BTC exposure; the spec labels this as an assumption (spec 022, Definitions). */
export const CBBTC_AS_BTC_ASSUMPTION = "cbbtc_as_btc_assumption";

export type UnderlyingAsset = {
  /** `ETH`, `BTC`, or `token:<lowercase address>` for an unmapped token. */
  assetKey: string;
  /** Display symbol: the mapped asset, or the token's own symbol. */
  label: string;
  /** Token whose stored USD price stands for the asset; null when the chain has none. */
  priceTokenAddress: string | null;
  /** Assumptions the mapping makes, as reason codes. */
  assumptionCodes: string[];
};

/**
 * The underlying asset a token counts as (product spec §1.2, spec 022 Definitions). Wrapped and
 * native forms are merged only by explicit chain configuration: the chain's native coin and its
 * wrapped token as ETH when the native coin is ETH, and the chain's configured cbBTC as BTC
 * exposure. Every other token is shown as itself. Stablecoins are not mapped to USD because no
 * chain-scoped stablecoin list exists yet (spec 018 open decision 6).
 */
export function resolveUnderlyingAsset(chainId: number, tokenAddress: string, symbol: string | null): UnderlyingAsset {
  const address = tokenAddress.toLowerCase();
  const chain = getSupportedChain(chainId);
  const configuredSymbol = chain?.coreTokens[address] ?? null;
  if (chain?.nativeSymbol === "ETH" && (address === NATIVE_TOKEN_ADDRESS || address === chain.wrappedNativeAddress)) {
    return { assetKey: "ETH", label: "ETH", priceTokenAddress: chain.nativePriceTokenAddress, assumptionCodes: [] };
  }
  if (configuredSymbol === "cbBTC") {
    return { assetKey: "BTC", label: "BTC", priceTokenAddress: address, assumptionCodes: [CBBTC_AS_BTC_ASSUMPTION] };
  }
  return {
    assetKey: `token:${address}`,
    label: symbol ?? configuredSymbol ?? `${address.slice(0, 6)}…${address.slice(-4)}`,
    priceTokenAddress: address === NATIVE_TOKEN_ADDRESS ? null : address,
    assumptionCodes: [],
  };
}

/** The token whose stored price values a reference asset key, or null for USD and unknown keys. */
export function referencePriceToken(chainId: number, referenceKey: string): string | null {
  if (referenceKey === USD_REFERENCE) return null;
  const chain = getSupportedChain(chainId);
  if (!chain) return null;
  if (referenceKey === "ETH") return chain.nativeSymbol === "ETH" ? chain.nativePriceTokenAddress : null;
  if (referenceKey === "BTC") {
    return Object.entries(chain.coreTokens).find(([, symbol]) => symbol === "cbBTC")?.[0] ?? null;
  }
  const match = /^token:(0x[0-9a-f]{40})$/.exec(referenceKey);
  return match && match[1] !== NATIVE_TOKEN_ADDRESS ? match[1] : null;
}
