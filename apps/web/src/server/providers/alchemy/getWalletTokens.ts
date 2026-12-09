import { getAlchemyTokenMetadata } from "@/server/providers/alchemy/getTokenMetadata";
import { alchemyRpc } from "@/server/providers/alchemy/rpc";

export type AlchemyWalletToken = {
  token_address: string | null;
  symbol: string | null;
  name: string | null;
  decimals: number | null;
  balance: string;
  balance_formatted: string | null;
  logo: string | null;
  native_token: boolean;
};

type TokenBalancesResponse = {
  address: string;
  tokenBalances: Array<{ contractAddress: string; tokenBalance: string | null; error?: unknown }>;
  pageKey?: string | null;
};

const MAX_BALANCE_PAGES = 5;
const METADATA_CONCURRENCY = 8;

/** `null` when the provider did not return a readable balance (never assumed to be zero). */
function hexToBigInt(value: string | null | undefined) {
  if (!value) return null;
  if (value === "0x") return 0n;
  try {
    return BigInt(value);
  } catch {
    return null;
  }
}

export function formatUnits(raw: bigint, decimals: number) {
  const base = 10n ** BigInt(decimals);
  const whole = raw / base;
  const fraction = (raw % base).toString().padStart(decimals, "0").replace(/0+$/, "");
  return fraction ? `${whole}.${fraction}` : whole.toString();
}

/**
 * Wallet token balances through Alchemy: native balance plus every ERC-20 with a non-zero
 * balance. The provider carries no spam/verification/price signal, so none is invented:
 * downstream trust classification treats those inputs as "not assessed".
 */
export async function getAlchemyWalletTokens(walletAddress: string, chainId: number): Promise<{ result: AlchemyWalletToken[]; truncated: boolean; failedBalanceCount: number }> {
  let failedBalanceCount = 0;
  const balances: Array<{ contractAddress: string; raw: bigint }> = [];
  let pageKey: string | null | undefined;
  let pages = 0;
  do {
    const response: TokenBalancesResponse = await alchemyRpc<TokenBalancesResponse>(
      "alchemy_getTokenBalances",
      pageKey ? [walletAddress, "erc20", { pageKey }] : [walletAddress, "erc20"],
      { chainId, cacheTtlMs: 0 },
    );
    for (const item of response.tokenBalances ?? []) {
      const raw = item.error ? null : hexToBigInt(item.tokenBalance);
      if (raw === null) failedBalanceCount += 1;
      else if (raw > 0n) balances.push({ contractAddress: item.contractAddress.toLowerCase(), raw });
    }
    pageKey = response.pageKey;
    pages += 1;
  } while (pageKey && pages < MAX_BALANCE_PAGES);
  const truncated = Boolean(pageKey);

  const nativeHex = await alchemyRpc<string>("eth_getBalance", [walletAddress, "latest"], { chainId, cacheTtlMs: 0 });
  const nativeRaw = hexToBigInt(nativeHex);
  if (nativeRaw === null) failedBalanceCount += 1;

  const metadata = new Map<string, { symbol: string | null; name: string | null; decimals: number | null; logo: string | null }>();
  for (let i = 0; i < balances.length; i += METADATA_CONCURRENCY) {
    const batch = balances.slice(i, i + METADATA_CONCURRENCY);
    const settled = await Promise.allSettled(batch.map((b) => getAlchemyTokenMetadata(b.contractAddress, chainId)));
    settled.forEach((result, j) => {
      metadata.set(batch[j].contractAddress, result.status === "fulfilled"
        ? { symbol: result.value.symbol ?? null, name: result.value.name ?? null, decimals: result.value.decimals ?? null, logo: result.value.logo ?? null }
        : { symbol: null, name: null, decimals: null, logo: null });
    });
  }

  const tokens: AlchemyWalletToken[] = balances.map(({ contractAddress, raw }) => {
    const meta = metadata.get(contractAddress) ?? { symbol: null, name: null, decimals: null, logo: null };
    return {
      token_address: contractAddress,
      symbol: meta.symbol,
      name: meta.name,
      decimals: meta.decimals,
      balance: raw.toString(),
      balance_formatted: meta.decimals !== null ? formatUnits(raw, meta.decimals) : null,
      logo: meta.logo,
      native_token: false,
    };
  });

  if (nativeRaw !== null && nativeRaw > 0n) {
    tokens.unshift({ token_address: null, symbol: "ETH", name: "Ether", decimals: 18, balance: nativeRaw.toString(), balance_formatted: formatUnits(nativeRaw, 18), logo: null, native_token: true });
  }

  return { result: tokens, truncated, failedBalanceCount };
}
