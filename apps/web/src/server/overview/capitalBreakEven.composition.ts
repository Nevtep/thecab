/**
 * The wallet's composition for the capital break-even (spec 018 FR-016), taken from what the
 * Overview already values: the visible idle assets, the protocol rows (positions and locks) and
 * the live read for each liquidity position's value curve. Nothing is read from a provider here.
 */
import { NATIVE_TOKEN_ADDRESS, getSupportedChain } from "@/chains/chains";
import { aeroTokenAddresses } from "@/server/deposits/aeroBreakEven";
import type { LiveSnapshot, LiveSnapshotResult } from "@/server/live/snapshot";
import { DISCOVERY_FAILURE } from "@/server/protocol-positions/buildLiveProtocolPositions";
import type { OverviewProtocolPosition } from "@/server/protocol-positions/protocolPositions.types";

import { CAPITAL_REASONS, type WalletComposition, type WalletCurve } from "./capitalBreakEven";

export type IdleAssetInput = {
  tokenAddress: string | null;
  symbol: string;
  balance: string;
  priceUsd: number | null;
  isHiddenByDefault: boolean;
};

const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);

export function compositionFromOverview(input: {
  chainId: number;
  assets: IdleAssetInput[];
  rows: OverviewProtocolPosition[];
  live: LiveSnapshotResult | null;
  /** The wallet-token read was truncated or lost balances: idle assets may be missing. */
  walletTokensIncomplete?: boolean;
}): WalletComposition {
  const { chainId } = input;
  const aero = aeroTokenAddresses(chainId);
  const nativeSymbol = getSupportedChain(chainId)?.nativeSymbol ?? null;
  const codes = new Set<string>();
  const snapshot: LiveSnapshot | null = input.live && input.live.status !== "unavailable" ? input.live.snapshot : null;
  if (!snapshot) codes.add(CAPITAL_REASONS.liveUnavailable);
  else if (input.live?.status === "stale") codes.add(CAPITAL_REASONS.liveStale);
  // Discovery or position reads that failed leave positions or locks out; a rewards-only failure does not.
  if (snapshot?.reasonCodes.some((code) => DISCOVERY_FAILURE.test(code))) codes.add(CAPITAL_REASONS.liveDiscoveryIncomplete);
  if (input.walletTokensIncomplete) codes.add(CAPITAL_REASONS.walletTokensIncomplete);

  const prices = new Map<string, number>();
  const symbols = new Map<string, string | null>();
  for (const [token, info] of Object.entries(snapshot?.tokenInfo ?? {})) {
    if (info.price && finite(info.price.usd) && info.price.usd > 0) prices.set(token.toLowerCase(), info.price.usd);
  }

  const holdings: WalletComposition["holdings"] = [];
  for (const asset of input.assets) {
    if (asset.isHiddenByDefault) continue;
    const token = asset.tokenAddress?.toLowerCase() ?? (nativeSymbol !== null && asset.symbol === nativeSymbol ? NATIVE_TOKEN_ADDRESS : null);
    if (!token) continue;
    symbols.set(token, asset.symbol);
    if (asset.balance === "") { codes.add(CAPITAL_REASONS.walletQuantityUnknown); continue; }
    const quantity = Number.parseFloat(asset.balance);
    if (!(quantity > 0)) continue;
    // The Overview's own price of an idle asset values it, so the wallet value matches its cards.
    if (asset.priceUsd !== null && asset.priceUsd > 0) prices.set(token, asset.priceUsd);
    if (!prices.has(token)) { codes.add(CAPITAL_REASONS.walletValueUnpriced); continue; }
    holdings.push({ token, quantity });
  }

  const curves: WalletCurve[] = [];
  const unsolvable = new Set<string>();
  let fixedUsd = 0;
  let lockedAero = null as WalletComposition["lockedAero"];
  for (const row of input.rows) {
    const primary = row.primaryTokenAddress?.toLowerCase() ?? null;
    const secondary = row.secondaryTokenAddress?.toLowerCase() ?? null;
    if (row.primaryTokenSymbol && primary) symbols.set(primary, row.primaryTokenSymbol);
    if (row.secondaryTokenSymbol && secondary) symbols.set(secondary, row.secondaryTokenSymbol);
    if (row.family === "governance_lock") {
      // A lock counts at today's AERO price whatever price is solved: it cannot be sold now.
      if (row.valueUsd === null) { codes.add(CAPITAL_REASONS.walletValueUnpriced); continue; }
      fixedUsd += row.valueUsd;
      if (primary && aero.has(primary) && finite(row.primaryTokenAmount)) {
        lockedAero = { quantity: (lockedAero?.quantity ?? 0) + row.primaryTokenAmount, usd: (lockedAero?.usd ?? 0) + row.valueUsd };
      }
      continue;
    }
    const legPrice = (token: string | null, usd: number | null | undefined, amount: number | null) =>
      (token && prices.get(token)) || (finite(usd) && finite(amount) && amount > 0 ? usd / amount : null);
    const price0 = legPrice(primary, row.primaryTokenValueUsd, row.primaryTokenAmount);
    const price1 = legPrice(secondary, row.secondaryTokenValueUsd, row.secondaryTokenAmount);
    if (primary && secondary && price0 !== null && price1 !== null) {
      if (!prices.has(primary)) prices.set(primary, price0);
      if (!prices.has(secondary)) prices.set(secondary, price1);
    }
    if (row.valueUsd === null || (primary && secondary && (price0 === null || price1 === null))) {
      codes.add(CAPITAL_REASONS.walletValueUnpriced);
      continue;
    }
    const position = row.family === "manual_deposit" && snapshot
      ? snapshot.positions.find((item) => !item.closed && item.tokenId === row.tokenId && item.positionManager.toLowerCase() === row.metadata.positionContractAddress?.toLowerCase())
      : undefined;
    const decimals0 = position ? snapshot?.tokenInfo?.[position.token0.toLowerCase()]?.decimals ?? null : null;
    const decimals1 = position ? snapshot?.tokenInfo?.[position.token1.toLowerCase()]?.decimals ?? null : null;
    if (position && position.sqrtPriceX96 && decimals0 !== null && decimals1 !== null && BigInt(position.liquidity) > 0n) {
      curves.push({
        kind: "concentrated", token0: position.token0.toLowerCase(), token1: position.token1.toLowerCase(), liquidity: BigInt(position.liquidity),
        tickLower: position.tickLower, tickUpper: position.tickUpper, sqrtPriceX96: BigInt(position.sqrtPriceX96), decimals0, decimals1,
      });
    } else if (row.metadata.isFullRange && row.metadata.feeTierLabel !== "stable" && primary && secondary && finite(row.primaryTokenAmount) && finite(row.secondaryTokenAmount)) {
      curves.push({ kind: "full_range", token0: primary, token1: secondary, amount0: row.primaryTokenAmount, amount1: row.secondaryTokenAmount });
    } else {
      // The position's value is known today but not how it moves with a price: it stays fixed and its assets get no figure.
      fixedUsd += row.valueUsd;
      codes.add(CAPITAL_REASONS.walletCompositionUnknown);
      for (const token of [primary, secondary]) if (token) unsolvable.add(token);
    }
  }

  // Unclaimed rewards are the wallet's own. A gauge reward shared by N positions is on each of
  // their rows, so each row counts its 1/N share and the gauge counts once.
  const pending: NonNullable<WalletComposition["pending"]> = [];
  for (const row of input.rows) {
    for (const reward of row.pendingRewards ?? []) {
      const token = reward.tokenAddress.toLowerCase();
      if (!symbols.has(token) && reward.tokenSymbol) symbols.set(token, reward.tokenSymbol);
      if (!finite(reward.amount)) { codes.add(CAPITAL_REASONS.pendingUnread); continue; }
      const quantity = reward.amount / Math.max(1, reward.sharedPositionCount);
      if (!(quantity > 0)) continue;
      if (!prices.has(token)) { codes.add(CAPITAL_REASONS.pendingUnpriced); continue; }
      pending.push({ token, quantity });
    }
  }

  return { holdings, pending, fixedUsd, curves, prices, symbols, lockedAero, unsolvable: [...unsolvable], reasonCodes: [...codes].sort() };
}
