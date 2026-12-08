/**
 * Return of one deposit from its own evidence. Value change is what left the
 * position plus what is still in it, minus what entered. When the deposited
 * quantities can be priced at the same moment as that value, it splits into the
 * price effect of holding them and the effect of the pool trading them (IL):
 * priceEffect + rebalanceEffect = value change.
 */
export type DepositReturnLifecycle = Array<{
  eventType: string;
  signedTokenDeltas?: Array<{ tokenAddress: string | null; direction?: string | null; amountFormatted: string | null; usdValue?: number | null }>;
}>;

const CAPITAL_IN = new Set(["mint_position", "increase_liquidity"]);
const CAPITAL_OUT = new Set(["withdraw", "decrease_liquidity"]);

const deltasOf = (lifecycle: DepositReturnLifecycle, types: Set<string>, direction: "in" | "out") => lifecycle
  .filter((event) => types.has(event.eventType))
  .flatMap((event) => (event.signedTokenDeltas ?? []).filter((delta) => delta.direction === direction));

/** Value of the deposited quantities at `priceOf`; `null` when any of them has no price. */
export function holdValueUsd(lifecycle: DepositReturnLifecycle, priceOf: (tokenAddress: string) => number | null): number | null {
  // A transfer or migration brought quantities that its lifecycle does not list.
  if (lifecycle.some((event) => event.eventType === "transfer_in")) return null;
  // Every addition of capital must say what it added, or the comparison is short.
  if (lifecycle.some((event) => CAPITAL_IN.has(event.eventType) && deltasOf([event], CAPITAL_IN, "out").length === 0)) return null;
  const deposited = deltasOf(lifecycle, CAPITAL_IN, "out");
  if (deposited.length === 0) return null;
  let total = 0;
  for (const delta of deposited) {
    const price = delta.tokenAddress ? priceOf(delta.tokenAddress.toLowerCase()) : null;
    // A leg with an unknown quantity cannot be left out of what was deposited.
    if (price === null || !delta.amountFormatted) return null;
    total += Number(delta.amountFormatted) * price;
  }
  return total;
}

/** Whether anything was withdrawn: a partial exit leaves no single quantity to compare with. */
export const hasWithdrawal = (lifecycle: DepositReturnLifecycle) => lifecycle.some((event) => CAPITAL_OUT.has(event.eventType));

/** Prices the exit itself evidences, from the tokens that came out. */
export function exitPrices(lifecycle: DepositReturnLifecycle) {
  const prices = new Map<string, number>();
  for (const delta of deltasOf(lifecycle, CAPITAL_OUT, "in")) {
    const amount = Number(delta.amountFormatted);
    if (delta.tokenAddress && amount > 0 && typeof delta.usdValue === "number") prices.set(delta.tokenAddress.toLowerCase(), delta.usdValue / amount);
  }
  return (tokenAddress: string) => prices.get(tokenAddress) ?? null;
}

/**
 * Value change of a deposit, never mixed with its rewards. Null when its capital
 * is not evidenced, or it is open and has no value today.
 */
export function knownValueChangeUsd(deposit: {
  status: string;
  totalReturnPct: number | null;
  realizedPnlUsd: number;
  unrealizedPnlUsd: number;
  coverageReasonCodes: string[];
}) {
  if (deposit.totalReturnPct === null) return null;
  if (deposit.status !== "closed" && deposit.coverageReasonCodes.includes("live_value_unavailable")) return null;
  return deposit.realizedPnlUsd + deposit.unrealizedPnlUsd;
}

export function depositDecomposition(input: {
  rewardsUsd: number;
  feesUsd: number;
  realizedPnlUsd: number;
  unrealizedPnlUsd: number;
  netCapitalUsd: number;
  /** Null when it cannot be priced: value change then stays unsplit. */
  holdUsd: number | null;
  unattributedReasonCodes: string[];
}) {
  const valueChange = input.realizedPnlUsd + input.unrealizedPnlUsd;
  const assetPriceEffectUsd = input.holdUsd === null ? 0 : input.holdUsd - input.netCapitalUsd;
  const split = input.holdUsd !== null;
  return {
    totalReturnUsd: input.rewardsUsd + input.feesUsd + valueChange,
    rewardsUsd: input.rewardsUsd,
    feesUsd: input.feesUsd,
    assetPriceEffectUsd,
    rebalanceEffectUsd: split ? valueChange - assetPriceEffectUsd : 0,
    realizedPnlUsd: split ? 0 : input.realizedPnlUsd,
    unrealizedPnlUsd: split ? 0 : input.unrealizedPnlUsd,
    unattributedUsd: 0,
    unattributedReasonCodes: input.unattributedReasonCodes,
    componentPercentages: {},
  };
}
