import { sumUsd } from "@/server/analysis/engine-v2/accounting/money";
import type { Address } from "viem";

import { getCurrentTokenPricesByAddress } from "@/server/providers/alchemy";

import { erc20Abi } from "./abis";
import { multicall as defaultMulticall } from "./multicall";
import type { LiveLock } from "./locks";
import type { LivePosition } from "./positions";

export type TokenPrice = { usd: number; lastUpdatedAt: string | null };
export type TokenInfo = { decimals: number | null; price: TokenPrice | null };

export type ValuedAmount = {
  token: Address;
  amountRaw: string;
  amount: number | null;
  valueUsd: number | null;
};

export type PositionValuation = {
  tokenId: string;
  /** Principal currently in the position. `null` when any needed price/decimals is missing. */
  principalUsd: number | null;
  pendingFeesUsd: number | null;
  tokens: ValuedAmount[];
  reasonCodes: string[];
};

const SCALE = 10n ** 8n;

/** Exact bigint → number with 8 decimals of precision (display/valuation use only). */
export function toDecimalNumber(raw: bigint, decimals: number) {
  const scaled = (raw * SCALE) / 10n ** BigInt(decimals);
  return Number(scaled) / 1e8;
}

function value(raw: string | null, token: Address, info: TokenInfo | undefined, codes: Set<string>): ValuedAmount | null {
  if (raw === null) return null;
  const amountRaw = BigInt(raw);
  if (amountRaw === 0n) return { token, amountRaw: raw, amount: 0, valueUsd: 0 };
  if (!info || info.decimals === null) {
    codes.add(`decimals_unavailable:${token.toLowerCase()}`);
    return { token, amountRaw: raw, amount: null, valueUsd: null };
  }
  const amount = toDecimalNumber(amountRaw, info.decimals);
  if (!info.price) {
    codes.add(`price_unavailable:${token.toLowerCase()}`);
    return { token, amountRaw: raw, amount, valueUsd: null };
  }
  return { token, amountRaw: raw, amount, valueUsd: amount * info.price.usd };
}

const sum = (items: Array<ValuedAmount | null>) =>
  items.some((item) => item === null || item.valueUsd === null) ? null : sumUsd(items.map((item) => (item?.valueUsd ?? 0)));

/**
 * USD = amount × Alchemy price **by token address**. A missing price or decimals leaves the value
 * `null` with a reason code; it is never 0 and never derived from another token.
 */
export function valuePositions(positions: LivePosition[], infoByToken: Map<string, TokenInfo>): PositionValuation[] {
  return positions.map((p) => {
    const codes = new Set<string>();
    const info0 = infoByToken.get(p.token0.toLowerCase());
    const info1 = infoByToken.get(p.token1.toLowerCase());
    const principal = [value(p.amount0, p.token0, info0, codes), value(p.amount1, p.token1, info1, codes)];
    const fees = p.pendingFees ? [value(p.pendingFees.amount0, p.token0, info0, codes), value(p.pendingFees.amount1, p.token1, info1, codes)] : null;
    if (p.amount0 === null || p.amount1 === null) codes.add("amounts_unavailable");
    return {
      tokenId: p.tokenId,
      principalUsd: sum(principal),
      pendingFeesUsd: fees ? sum(fees) : null,
      tokens: principal.filter((item): item is ValuedAmount => item !== null),
      reasonCodes: [...codes].sort(),
    };
  });
}

/** USD of the pool shares' underlying tokens; `null` when either side cannot be priced. */
export function valueBasicPosition(
  position: { token0: Address; token1: Address; amount0Raw: string; amount1Raw: string },
  infoByToken: Record<string, TokenInfo>,
): number | null {
  const codes = new Set<string>();
  return sum([
    value(position.amount0Raw, position.token0, infoByToken[position.token0.toLowerCase()], codes),
    value(position.amount1Raw, position.token1, infoByToken[position.token1.toLowerCase()], codes),
  ]);
}

/**
 * Reasons for everything the snapshot reports outside position principal and fees: lock balances are
 * valued in USD, pending emissions are reported as quantities and only need decimals.
 */
export function unvaluedReasonCodes(input: {
  locks: LiveLock[];
  /** AERO token locked by each protocol version (FR-009). */
  lockTokens: Map<string, Address>;
  rewards: Array<{ token: Address; amountRaw: string }>;
  infoByToken: Map<string, TokenInfo>;
}): string[] {
  const codes = new Set<string>();
  for (const lock of input.locks) {
    // A managed escrow NFT is not shown as a lock of the wallet, so it has nothing to value.
    const token = lock.state === "managed" ? undefined : input.lockTokens.get(lock.protocolVersion);
    if (token) value(lock.lockedAmountRaw, token, input.infoByToken.get(token.toLowerCase()), codes);
  }
  for (const reward of input.rewards) {
    if (BigInt(reward.amountRaw) !== 0n && input.infoByToken.get(reward.token.toLowerCase())?.decimals == null) {
      codes.add(`decimals_unavailable:${reward.token.toLowerCase()}`);
    }
  }
  return [...codes].sort();
}

export async function loadTokenInfo(input: {
  chainId: number;
  tokens: Address[];
  block: bigint;
  multicall?: typeof defaultMulticall;
  prices?: typeof getCurrentTokenPricesByAddress;
}): Promise<Map<string, TokenInfo>> {
  const tokens = [...new Set(input.tokens.map((t) => t.toLowerCase() as Address))];
  const info = new Map<string, TokenInfo>(tokens.map((t) => [t, { decimals: null, price: null }]));
  if (tokens.length === 0) return info;

  const decimals = await (input.multicall ?? defaultMulticall)({
    chainId: input.chainId, block: input.block,
    calls: tokens.map((token) => ({ target: token, abi: erc20Abi, functionName: "decimals" })),
  });
  tokens.forEach((token, i) => {
    const result = decimals[i];
    if (result.status === "success") info.get(token)!.decimals = Number(result.value);
  });

  try {
    const response = await (input.prices ?? getCurrentTokenPricesByAddress)(input.chainId, tokens);
    for (const item of response.data ?? []) {
      const usd = item.prices?.find((price) => price.currency?.toLowerCase() === "usd");
      const parsed = usd ? Number(usd.value) : NaN;
      const target = info.get(String(item.address).toLowerCase());
      if (target && Number.isFinite(parsed)) target.price = { usd: parsed, lastUpdatedAt: usd?.lastUpdatedAt ?? null };
    }
  } catch {
    // Price provider down: every price stays null and values report `price_unavailable`.
  }
  return info;
}
