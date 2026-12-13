import { NATIVE_TOKEN_ADDRESS, nativePriceToken } from "@/chains/chains";
import type { LiveSnapshotResult } from "@/server/live/snapshot";
import { toDecimalNumber, type TokenInfo } from "@/server/live/valuation";
import { listProtocolContracts } from "@/server/protocols/registry";

import type { FigureCoverage } from "./wallet-result.calc";
import { resolveUnderlyingAsset } from "./underlying-assets";

export type CurrentAssetToken = { tokenAddress: string; symbol: string | null; quantity: number | null };

export type CurrentAsset = {
  assetKey: string;
  label: string;
  /** Null when any of its amounts has unknown decimals. */
  quantity: number | null;
  /** Null when any of its amounts has no current price. */
  valueUsd: number | null;
  assumptionCodes: string[];
  tokens: CurrentAssetToken[];
};

export type CurrentAssetQuantities = { asOf: string | null; assets: CurrentAsset[]; coverage: FigureCoverage };

const NATIVE_DECIMALS = 18;

type Amount = { token: string; quantity: number | null; valueUsd: number | null };

/**
 * FR-001, today: quantities held now per underlying asset, from the shared live read (positions
 * and locks, AGENTS.md 2026-12-06; idle wallet balances, 2026-12-11). Open concentrated positions
 * contribute their current token amounts as they are, so the pair's shift with price is not
 * netted away. Pending fees and emissions are not held yet and are left out. Nothing is written.
 */
export function currentAssetQuantities(input: {
  chainId: number;
  result: LiveSnapshotResult | null;
  symbols: Map<string, string | null>;
}): CurrentAssetQuantities {
  if (!input.result || input.result.status === "unavailable") {
    return { asOf: null, assets: [], coverage: { state: "unavailable", reasonCodes: ["wallet_result_live_unavailable"] } };
  }
  const { snapshot } = input.result;
  const codes = new Set<string>();
  if (input.result.status === "stale") codes.add("wallet_result_live_stale");
  if (snapshot.coverage === "partial") codes.add("wallet_result_live_partial");

  const infoOf = (token: string): TokenInfo | undefined => {
    const address = token.toLowerCase();
    const own = snapshot.tokenInfo?.[address];
    if (address !== NATIVE_TOKEN_ADDRESS) return own;
    // The chain configuration names the token whose price stands for the native coin (18 decimals).
    const priceToken = nativePriceToken(input.chainId);
    return { decimals: own?.decimals ?? NATIVE_DECIMALS, price: own?.price ?? (priceToken ? snapshot.tokenInfo?.[priceToken]?.price ?? null : null) };
  };
  const fromRaw = (token: string, raw: string | null): Amount => {
    const info = infoOf(token);
    const quantity = raw !== null && info?.decimals != null ? toDecimalNumber(BigInt(raw), info.decimals) : null;
    return { token: token.toLowerCase(), quantity, valueUsd: quantity !== null && info?.price ? quantity * info.price.usd : null };
  };

  const amounts: Amount[] = [
    ...snapshot.positions.filter((position) => !position.closed).flatMap((position) =>
      position.valuation.tokens.map((item) => ({ token: item.token.toLowerCase(), quantity: item.amount, valueUsd: item.valueUsd }))),
    ...(snapshot.basicPositions ?? []).flatMap((position) => [fromRaw(position.token0, position.amount0Raw), fromRaw(position.token1, position.amount1Raw)]),
    ...Object.entries(snapshot.walletBalances ?? {}).map(([token, raw]) => fromRaw(token, raw)),
    ...snapshot.locks.filter((lock) => lock.state !== "managed").flatMap((lock) => {
      const token = listProtocolContracts({ chainId: input.chainId, role: "aero_token" })
        .find((entry) => entry.protocolVersion === lock.protocolVersion)?.address;
      return token ? [fromRaw(token, lock.lockedAmountRaw)] : [];
    }),
  ];

  // Balances this read could not get keep an earlier read's value and time (shared reader).
  const carried = Object.entries(snapshot.walletBalancesAsOf ?? {})
    .filter(([token]) => snapshot.walletBalances?.[token] !== undefined)
    .map(([, asOf]) => asOf);
  if (carried.length > 0) codes.add("wallet_result_live_stale");
  const asOf = [snapshot.capturedAt, ...carried].sort()[0];

  const byAsset = new Map<string, CurrentAsset>();
  for (const amount of amounts) {
    const symbol = input.symbols.get(amount.token) ?? null;
    const asset = resolveUnderlyingAsset(input.chainId, amount.token, symbol);
    const entry = byAsset.get(asset.assetKey) ?? {
      assetKey: asset.assetKey, label: asset.label, quantity: 0, valueUsd: 0, assumptionCodes: asset.assumptionCodes, tokens: [],
    };
    if (amount.quantity === null) codes.add("wallet_result_quantity_unknown");
    entry.quantity = entry.quantity === null || amount.quantity === null ? null : entry.quantity + amount.quantity;
    entry.valueUsd = entry.valueUsd === null || amount.valueUsd === null ? null : entry.valueUsd + amount.valueUsd;
    const token = entry.tokens.find((item) => item.tokenAddress === amount.token);
    if (token) token.quantity = token.quantity === null || amount.quantity === null ? null : token.quantity + amount.quantity;
    else entry.tokens.push({ tokenAddress: amount.token, symbol, quantity: amount.quantity });
    byAsset.set(asset.assetKey, entry);
  }

  const assets = [...byAsset.values()].sort((left, right) =>
    (right.valueUsd ?? -1) - (left.valueUsd ?? -1) || left.label.localeCompare(right.label));
  const reasonCodes = [...codes].sort();
  return { asOf, assets, coverage: { state: reasonCodes.length > 0 ? "partial" : "full", reasonCodes } };
}
