/**
 * Impermanent loss of a strategy exposure (spec 021): the exit basket against holding the entry basket,
 * both at the withdrawal-block prices. Quantities come only from the exposure's own deposit and
 * withdrawal transactions (FR-001); anything they cannot settle stays unavailable with a reason (FR-002).
 *
 * For a vault the figure is its whole result vs holding before claimed rewards: price moves, internal
 * rebalances and fees taken as share dilution cannot be told apart from the wallet's evidence.
 */
import { BREAK_EVEN_REASONS, type AeroBreakEvenInputs } from "@/server/deposits/aeroBreakEven";

export const STRATEGY_IL_REASONS = {
  providerNotSupported: "strategy_provider_not_supported",
  shareValueUnreadable: "strategy_share_value_unreadable",
  entryBasketUnresolved: "strategy_entry_basket_unresolved",
  exitBasketUnresolved: "strategy_exit_basket_unresolved",
  /** The event was analyzed before the wrapper's `Withdraw` amounts were persisted. */
  exitAmountsNotMaterialized: "strategy_exit_amounts_not_materialized",
  shareTransferOut: "strategy_share_transfer_out",
  valueCurveUnknown: "strategy_value_curve_unknown",
  rewardsUnpriced: "strategy_rewards_unpriced",
} as const;

/**
 * What a provider's contracts evidence (FR-007). The Mellow `LpWrapper` ABI in the repository
 * (`docs/api-research/abis/base-8453/`) has `mint` and `withdraw`, which the engine classifies as
 * `strategy_deposit` and `strategy_withdraw`, `Deposit` and `Withdraw` events with `amount0`,
 * `amount1` and `lpAmount`, and share mint and burn as ERC-20 `Transfer`. It has no `tvl()`, so the
 * share value formula of FR-006 is not confirmed and open exposures stay unavailable.
 */
export type StrategyBasketAdapter = {
  entryEventTypes: ReadonlySet<string>;
  exitEventTypes: ReadonlySet<string>;
  /** FR-006: the current exit basket can be read live. */
  shareValueReadable: boolean;
};

export const STRATEGY_BASKET_ADAPTERS: Readonly<Record<string, StrategyBasketAdapter>> = {
  mellow: {
    entryEventTypes: new Set(["strategy_deposit"]),
    exitEventTypes: new Set(["strategy_withdraw"]),
    shareValueReadable: false,
  },
};

const SHARE_TRANSFER_IN = "strategy_share_transfer_in";
const SHARE_TRANSFER_OUT = "strategy_share_redeem_transfer";
/** Coverage gaps that only say the action's accounting was not resolved; the baskets below check the quantities. */
const ACTION_EVIDENCE_GAPS = new Set(["missing_explicit_evidence"]);
const COVERED = new Set(["full", "share_level"]);

export type StrategyBasketMovement = {
  tokenAddress: string | null;
  direction: string | null;
  assetType: string | null;
  /** Token quantity in token units; null when unknown. */
  amount: number | null;
  /** Raw quantity, when known: shows a transfer happened even if its decimals are unknown. */
  amountRaw?: string | null;
  /** USD at the event's block; null when unpriced. */
  valueUsd: number | null;
};

/**
 * One `Withdraw` log of a wrapper in the transaction (spec 021 D7). `amount0` belongs to the pool's token0 and
 * `amount1` to its token1; the quantities are what the wrapper announced, apart from what else the wallet got.
 */
export type StrategyWrapperWithdraw = {
  wrapperAddress: string;
  /** The log's `recipient` is the analyzed wallet. */
  recipientIsWallet: boolean;
  amount0Raw: string;
  amount1Raw: string;
  /** In token units; null when the token's decimals are unknown. */
  amount0: number | null;
  amount1: number | null;
};

export type StrategyBasketEvent = {
  eventType: string;
  txHash: string;
  movements: StrategyBasketMovement[];
  /** Absent: the event was analyzed before these logs were persisted. An empty list: none was found. */
  wrapperWithdraws?: StrategyWrapperWithdraw[];
};
export type StrategyBasketLeg = { tokenAddress: string; amount: number };
export type StrategyExitLeg = StrategyBasketLeg & { valueUsd: number | null };

/** What the strategies read model stores per exposure (FR-003). */
export type StrategyImpermanentLossInputs = AeroBreakEvenInputs & {
  /** USD of every reward the exposure owns, at claim time; null when any of them is unpriced. */
  rewardsUsd: number | null;
  entryBasket: StrategyBasketLeg[] | null;
  exitBasket: StrategyExitLeg[] | null;
  hodlValueUsd: number | null;
  exitValueUsd: number | null;
  coverageStatus: string;
};

export type StrategyBasketsResult = Pick<
  StrategyImpermanentLossInputs,
  "entryBasket" | "exitBasket" | "hodlValueUsd" | "exitValueUsd" | "ilUsd" | "ilReasonCodes"
>;

const lower = (value: string | null) => value?.toLowerCase() ?? null;

/** Net quantity per pool token, signed by `sign`; null when a movement cannot be placed. */
function netByToken(input: {
  movements: StrategyBasketMovement[];
  shareToken: string | null;
  poolTokens: Set<string>;
  /** Tokens paid as the exposure's rewards in this transaction; never basket. */
  rewardTokens: Set<string>;
  sign: { in: 1 | -1; out: 1 | -1 };
}) {
  const totals = new Map<string, { amount: number; valueUsd: number | null }>();
  for (const movement of input.movements) {
    const token = lower(movement.tokenAddress);
    if (movement.direction !== "in" && movement.direction !== "out") continue;
    if (token && token === input.shareToken) continue;
    if (movement.assetType !== "erc20" || !token) return null;
    if (!input.poolTokens.has(token)) {
      if (input.rewardTokens.has(token)) continue;
      return null;
    }
    // The same token as basket and reward in one transaction: no evidence splits them.
    if (input.rewardTokens.has(token)) return null;
    if (movement.amount === null || !Number.isFinite(movement.amount)) return null;
    const sign = input.sign[movement.direction];
    const entry = totals.get(token) ?? { amount: 0, valueUsd: 0 };
    entry.amount += sign * movement.amount;
    entry.valueUsd = entry.valueUsd === null || movement.valueUsd === null ? null : entry.valueUsd + sign * movement.valueUsd;
    totals.set(token, entry);
  }
  return totals;
}

function receivedShares(event: StrategyBasketEvent, shareToken: string | null) {
  if (!shareToken) return false;
  return event.movements.some((movement) => {
    if (lower(movement.tokenAddress) !== shareToken || movement.direction !== "in") return false;
    if (movement.amount !== null) return movement.amount > 0;
    try {
      return movement.amountRaw ? BigInt(movement.amountRaw) > 0n : false;
    } catch {
      return false;
    }
  });
}

/**
 * Exit basket of a pool whose token the exposure also earns as emissions (AERO): the wrapper's `Withdraw`
 * amounts are the principal. Everything the wallet received beyond them must be a reward the exposure owns,
 * so a token that is not a reward in this transaction must match exactly. Prices are the withdrawal's own.
 */
function exitFromWrapperWithdraw(input: {
  exit: StrategyBasketEvent;
  shareToken: string | null;
  poolTokens: string[];
  rewardTokens: Set<string>;
}): { legs: StrategyExitLeg[]; prices: Map<string, number | null> } | { reason: string } {
  const unresolved = { reason: STRATEGY_IL_REASONS.exitBasketUnresolved };
  if (!input.exit.wrapperWithdraws) return { reason: STRATEGY_IL_REASONS.exitAmountsNotMaterialized };
  if (!input.shareToken || input.poolTokens.length !== 2) return unresolved;
  const logs = input.exit.wrapperWithdraws.filter((log) => lower(log.wrapperAddress) === input.shareToken);
  if (logs.length !== 1 || !logs[0]!.recipientIsWallet) return unresolved;
  const log = logs[0]!;
  const tokens = input.poolTokens.map((token) => token.toLowerCase());
  const poolTokens = new Set(tokens);
  // Pool tokens that are rewards here count in full in `net`; the wrapper amounts split them below.
  const net = netByToken({
    movements: input.exit.movements,
    shareToken: input.shareToken,
    poolTokens,
    rewardTokens: new Set([...input.rewardTokens].filter((token) => !poolTokens.has(token))),
    sign: { in: 1, out: -1 },
  });
  if (!net) return unresolved;
  const received = new Map<string, bigint>();
  for (const movement of input.exit.movements) {
    const token = lower(movement.tokenAddress);
    if (!token || !poolTokens.has(token) || movement.direction !== "in" && movement.direction !== "out") continue;
    if (!movement.amountRaw) return unresolved;
    try {
      received.set(token, (received.get(token) ?? 0n) + (movement.direction === "in" ? 1n : -1n) * BigInt(movement.amountRaw));
    } catch {
      return unresolved;
    }
  }
  const announced = [
    { token: tokens[0]!, raw: log.amount0Raw, amount: log.amount0 },
    { token: tokens[1]!, raw: log.amount1Raw, amount: log.amount1 },
  ];
  const legs: StrategyExitLeg[] = [];
  const prices = new Map<string, number | null>();
  for (const { token, raw, amount } of announced) {
    let rawAmount: bigint;
    try {
      rawAmount = BigInt(raw);
    } catch {
      return unresolved;
    }
    if (amount === null || !Number.isFinite(amount) || amount < 0) return unresolved;
    const got = received.get(token) ?? 0n;
    // More than the wallet received cannot be its principal; without a reward in this token, less is unexplained.
    if (rawAmount > got) return unresolved;
    if (rawAmount < got && !input.rewardTokens.has(token)) return unresolved;
    const total = net.get(token);
    const price = total && total.amount > 0 && total.valueUsd !== null ? total.valueUsd / total.amount : null;
    prices.set(token, price);
    const valueUsd = amount === 0 ? 0 : price === null ? null : amount * price;
    legs.push({ tokenAddress: token, amount, valueUsd });
  }
  return { legs, prices };
}

function unavailable(ilReasonCodes: string[], partial: Partial<StrategyBasketsResult> = {}): StrategyBasketsResult {
  return { entryBasket: null, exitBasket: null, hodlValueUsd: null, exitValueUsd: null, ilUsd: null, ilReasonCodes, ...partial };
}

export function strategyBaskets(input: {
  protocol: string;
  /** The exposure still holds shares. */
  open: boolean;
  coverageStatus: string;
  coverageReasonCodes: string[];
  /** The wrapper's share token: its mint and burn are not basket. */
  shareTokenAddress: string | null;
  /** The underlying pool's two tokens; null when the pool is not known. */
  poolTokenAddresses: string[] | null;
  lifecycle: StrategyBasketEvent[];
  /** `${txHash}:${tokenAddress}` of every reward the exposure owns, through `strategy_exposure_id`. */
  rewardTokensByTx: Set<string>;
  /**
   * Tokens a withdrawal can pay as emissions (AERO, legacy and new). When one is also a pool token, the
   * returned quantity mixes principal and emissions; only the wrapper's `Withdraw` amounts could split it.
   */
  exitRewardTokenAddresses: Set<string>;
}): StrategyBasketsResult {
  const adapter = STRATEGY_BASKET_ADAPTERS[input.protocol];
  if (!adapter) return unavailable([STRATEGY_IL_REASONS.providerNotSupported]);
  // Shares moved by plain transfer carry quantities no deposit or withdrawal of this wallet lists.
  if (input.lifecycle.some((event) => event.eventType === SHARE_TRANSFER_IN)) return unavailable([BREAK_EVEN_REASONS.ilTransferIn]);
  if (input.lifecycle.some((event) => event.eventType === SHARE_TRANSFER_OUT)) return unavailable([STRATEGY_IL_REASONS.shareTransferOut]);

  const poolTokens = input.poolTokenAddresses ? new Set(input.poolTokenAddresses.map((token) => token.toLowerCase())) : null;
  const shareToken = lower(input.shareTokenAddress);
  const rewardTokens = (txHash: string) => new Set([...input.rewardTokensByTx]
    .filter((key) => key.startsWith(`${txHash.toLowerCase()}:`))
    .map((key) => key.slice(txHash.length + 1)));

  const entries = input.lifecycle.filter((event) => adapter.entryEventTypes.has(event.eventType));
  const exits = input.lifecycle.filter((event) => adapter.exitEventTypes.has(event.eventType));

  let entryBasket: StrategyBasketLeg[] | null = null;
  if (poolTokens && entries.length > 0) {
    const totals = new Map<string, number>();
    let resolved = true;
    for (const event of entries) {
      // `LpWrapper.mint` takes a recipient: only a deposit whose shares reached this wallet is its entry.
      if (!receivedShares(event, shareToken)) { resolved = false; break; }
      const net = netByToken({ movements: event.movements, shareToken, poolTokens, rewardTokens: rewardTokens(event.txHash), sign: { out: 1, in: -1 } });
      if (!net || net.size === 0) { resolved = false; break; }
      for (const [token, { amount }] of net) totals.set(token, (totals.get(token) ?? 0) + amount);
    }
    if (resolved && [...totals.values()].every((amount) => amount >= 0) && [...totals.values()].some((amount) => amount > 0)) {
      entryBasket = [...totals].map(([tokenAddress, amount]) => ({ tokenAddress, amount }));
    }
  }

  if (input.open) {
    const reasons: string[] = adapter.shareValueReadable ? [] : [STRATEGY_IL_REASONS.shareValueUnreadable];
    if (exits.length > 0) reasons.push(BREAK_EVEN_REASONS.ilPartialWithdrawal);
    return unavailable(reasons, { entryBasket });
  }
  if (exits.length > 1) return unavailable([BREAK_EVEN_REASONS.ilMultipleExits], { entryBasket });

  const gaps = input.coverageReasonCodes.filter((code) => !ACTION_EVIDENCE_GAPS.has(code));
  const coverageOk = COVERED.has(input.coverageStatus) || (input.coverageStatus === "partial" && gaps.length === 0);
  if (!coverageOk || exits.length === 0) return unavailable([BREAK_EVEN_REASONS.ilCoverage, ...gaps], { entryBasket });
  if (!entryBasket) return unavailable([STRATEGY_IL_REASONS.entryBasketUnresolved]);

  const exit = exits[0]!;
  const emissionPoolToken = poolTokens && [...input.exitRewardTokenAddresses].some((token) => poolTokens.has(token.toLowerCase()));
  let exitLegs: StrategyExitLeg[];
  let priceByToken: Map<string, number | null> | null = null;
  if (emissionPoolToken) {
    // Principal and emissions arrive in the same token; only the wrapper's own `Withdraw` amounts split them.
    const split = exitFromWrapperWithdraw({ exit, shareToken, poolTokens: input.poolTokenAddresses!, rewardTokens: rewardTokens(exit.txHash) });
    if ("reason" in split) return unavailable([split.reason], { entryBasket });
    exitLegs = split.legs;
    priceByToken = split.prices;
  } else {
    const net = poolTokens ? netByToken({ movements: exit.movements, shareToken, poolTokens, rewardTokens: rewardTokens(exit.txHash), sign: { in: 1, out: -1 } }) : null;
    exitLegs = net ? [...net].map(([tokenAddress, leg]) => ({ tokenAddress, amount: leg.amount, valueUsd: leg.valueUsd })) : [];
    if (!net || exitLegs.length === 0 || exitLegs.some((leg) => leg.amount < 0)) {
      return unavailable([STRATEGY_IL_REASONS.exitBasketUnresolved], { entryBasket });
    }
  }
  const exitBasket: StrategyExitLeg[] = exitLegs;
  const exitValueUsd = exitBasket.every((leg) => leg.valueUsd !== null) ? exitBasket.reduce((sum, leg) => sum + leg.valueUsd!, 0) : null;
  // Exit-block prices are the ones the withdrawal itself evidences.
  const priceOf = (token: string) => {
    if (priceByToken) return priceByToken.get(token) ?? null;
    const leg = exitBasket.find((item) => item.tokenAddress === token);
    return leg && leg.amount > 0 && leg.valueUsd !== null ? leg.valueUsd / leg.amount : null;
  };
  let hodlValueUsd: number | null = 0;
  for (const leg of entryBasket) {
    if (leg.amount === 0) continue;
    const price = priceOf(leg.tokenAddress);
    if (price === null) { hodlValueUsd = null; break; }
    hodlValueUsd += leg.amount * price;
  }
  if (exitValueUsd === null || hodlValueUsd === null) {
    return unavailable([BREAK_EVEN_REASONS.ilHoldUnpriced], { entryBasket, exitBasket, exitValueUsd, hodlValueUsd });
  }
  return { entryBasket, exitBasket, hodlValueUsd, exitValueUsd, ilUsd: exitValueUsd - hodlValueUsd, ilReasonCodes: [] };
}
