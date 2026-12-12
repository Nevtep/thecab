/**
 * Asset and capital break-even prices of a deposit in a pair with one USD-stablecoin leg and one
 * volatile leg (spec 018 FR-014, FR-015). Pure calculation: the baskets and capital come from the
 * deposits read model, the current prices and an open position's liquidity from the live read.
 *
 * - FR-014 (closed deposits): the volatile price at which the withdrawn basket plus the rewards
 *   equals the basket of what was deposited. Forward looking; it never changes the accounting IL.
 * - FR-015: the volatile price at which the position plus its rewards equals the capital put in.
 *   An open position follows its own concentrated-liquidity value curve in exact bigint math.
 */
import { isUsdStablecoin, usdStablecoinAddresses } from "@/chains/chains";
import { aeroTokenAddresses, BREAK_EVEN_REASONS } from "@/server/deposits/aeroBreakEven";
import { exitPrices, hasWithdrawal, type DepositReturnLifecycle } from "@/server/deposits/depositReturn";
import { getAmount0ForLiquidity, getAmount1ForLiquidity, getAmountsForLiquidity, getSqrtRatioAtTick, Q96 } from "@/server/live/clMath";
import type { LiveSnapshot, LiveSnapshotResult } from "@/server/live/snapshot";
import type { DepositEarnedAeroFate } from "@/server/analysis/engine-v2/accounting/earned-aero";

/** What the deposits read model stores for these figures. */
export type PositionBreakEvenInputs = {
  stableAddress: string | null;
  volatileAddress: string | null;
  /** Net capital put in, in USD at the deposit events. */
  entryUsd: number | null;
  /** Closed deposits: what came out. Stable in USD at each exit's price, volatile in units. */
  withdrawn: { stableUsd: number; volatile: number } | null;
  /** FR-014: what was deposited, valued at the exit-implied prices. Null where the engine has no IL. */
  hodl: { stableUsd: number; volatile: number } | null;
  /** Every claim counted in the deposit's rewards has a claim-time value; absent on rows stored before it. */
  rewardsPriced?: boolean;
  /** Why the capital break-even (FR-015) cannot be built. */
  reasonCodes: string[];
  /** Why the asset break-even (FR-014) cannot be built. */
  assetReasonCodes: string[];
  /** What happened to the AERO the deposit claimed; null when its claims are not known. */
  earnedAero: DepositEarnedAeroFate | null;
};

export const POSITION_BREAK_EVEN_REASONS = {
  stablecoinListUnconfigured: "stablecoin_list_unconfigured",
  pairNotStableVolatile: "pair_not_stable_volatile",
  basketTokensUnexpected: "basket_tokens_unexpected",
  basketUnpriced: "basket_unpriced",
  migratedPosition: "break_even_migrated_position",
  volatileIsAero: "volatile_asset_is_aero",
  assetPriceUnavailable: "asset_price_unavailable",
  liquidityUnavailable: "position_liquidity_unavailable",
  saleUnresolved: "earned_aero_sale_unresolved",
  inputsNotMaterialized: "break_even_inputs_not_materialized",
  coveredAtAnyPrice: "break_even_covered_at_any_price",
  notPriceDependent: "break_even_not_price_dependent",
  unreachable: "break_even_unreachable",
  assetOpenDeposit: "asset_break_even_open_deposit",
  rewardsUnpriced: "rewards_unpriced",
} as const;

const unique = (codes: string[]) => [...new Set(codes)];
const isZero = (value: number, scale: number) => Math.abs(value) <= 1e-12 * Math.max(1, Math.abs(scale));

// FR-014 -----------------------------------------------------------------------------------

export type AssetBreakEvenStatus = "ahead" | "behind" | "not_price_dependent" | "unreachable" | "unavailable";

export type AssetBreakEvenComponents = {
  hodlStableUsd: number;
  hodlVolatile: number;
  withdrawnStableUsd: number;
  withdrawnVolatile: number;
  rewardsUsd: number;
};

export type AssetBreakEvenView = {
  volatileAddress: string | null;
  /** Symbol of the volatile asset, for the screen. */
  volatileSymbol?: string | null;
  /** `p* = (hodlStable − withdrawnStable − rewards) / (withdrawnVolatile − hodlVolatile)`. */
  breakEvenPriceUsd: number | null;
  currentPriceUsd: number | null;
  /** Withdrawn basket plus rewards, minus the HODL basket, at the current price. */
  differenceAtCurrentUsd: number | null;
  /** currentPrice / p* − 1. */
  marginPct: number | null;
  /** Above `p*` the LP is ahead when it holds more volatile than HODL; below it when it holds less. */
  direction: "ahead_above" | "ahead_below" | null;
  status: AssetBreakEvenStatus;
  reasonCodes: string[];
  components: AssetBreakEvenComponents | null;
};

function assetFromComponents(input: {
  volatileAddress: string | null;
  components: AssetBreakEvenComponents;
  currentPriceUsd: number | null;
  reasonCodes: string[];
}): AssetBreakEvenView {
  const { components: c, currentPriceUsd } = input;
  const denominator = c.withdrawnVolatile - c.hodlVolatile;
  const base: AssetBreakEvenView = {
    volatileAddress: input.volatileAddress,
    breakEvenPriceUsd: null,
    currentPriceUsd,
    differenceAtCurrentUsd: currentPriceUsd === null ? null
      : c.withdrawnStableUsd + c.withdrawnVolatile * currentPriceUsd + c.rewardsUsd - c.hodlStableUsd - c.hodlVolatile * currentPriceUsd,
    marginPct: null,
    direction: null,
    status: "unavailable",
    reasonCodes: unique(input.reasonCodes),
    components: c,
  };
  if (isZero(denominator, c.withdrawnVolatile + c.hodlVolatile)) {
    // Both baskets hold the same volatile quantity: the difference is the same at every price.
    return { ...base, status: "not_price_dependent" };
  }
  const breakEvenPriceUsd = (c.hodlStableUsd - c.withdrawnStableUsd - c.rewardsUsd) / denominator;
  // A price at or below zero is no price the asset can have.
  if (!(breakEvenPriceUsd > 0)) return { ...base, status: "unreachable" };
  const direction = denominator > 0 ? "ahead_above" : "ahead_below";
  const withPrice = { ...base, breakEvenPriceUsd, direction } as const;
  if (currentPriceUsd === null || base.differenceAtCurrentUsd === null) return withPrice;
  return {
    ...withPrice,
    marginPct: currentPriceUsd / breakEvenPriceUsd - 1,
    status: base.differenceAtCurrentUsd >= 0 ? "ahead" : "behind",
  };
}

/** Asset break-even of one closed deposit (FR-014). `rewardsUsd` is what the deposit's rewards show (FR-013). */
export function computeAssetBreakEven(input: {
  inputs: PositionBreakEvenInputs;
  rewardsUsd: number | null;
  currentPriceUsd: number | null;
  priceReasonCodes: string[];
}): AssetBreakEvenView {
  const { inputs, rewardsUsd, currentPriceUsd } = input;
  const unavailable = (reasonCodes: string[]): AssetBreakEvenView => ({
    volatileAddress: inputs.volatileAddress, breakEvenPriceUsd: null, currentPriceUsd, differenceAtCurrentUsd: null,
    marginPct: null, direction: null, status: "unavailable", reasonCodes: unique(reasonCodes), components: null,
  });
  if (!inputs.hodl || !inputs.withdrawn) {
    return unavailable(inputs.assetReasonCodes.length > 0 ? inputs.assetReasonCodes : [POSITION_BREAK_EVEN_REASONS.inputsNotMaterialized]);
  }
  if (rewardsUsd === null) return unavailable([POSITION_BREAK_EVEN_REASONS.inputsNotMaterialized]);
  // A claim without a claim-time value would count as zero in the rewards: no figure instead.
  if (inputs.rewardsPriced === false) return unavailable([POSITION_BREAK_EVEN_REASONS.rewardsUnpriced]);
  return assetFromComponents({
    volatileAddress: inputs.volatileAddress,
    components: {
      hodlStableUsd: inputs.hodl.stableUsd, hodlVolatile: inputs.hodl.volatile,
      withdrawnStableUsd: inputs.withdrawn.stableUsd, withdrawnVolatile: inputs.withdrawn.volatile, rewardsUsd,
    },
    currentPriceUsd,
    reasonCodes: input.priceReasonCodes,
  });
}

export type PortfolioAssetBreakEvenView = AssetBreakEvenView & {
  chainId: number;
  includedCount: number;
  excludedCount: number;
  /** `partial` when deposits of this asset were left out. */
  coverage: "full" | "partial";
};

/**
 * The same figure over the closed deposits that share one volatile asset on one chain. A deposit
 * with no figure is left out and counted; the group is then partial, never a confident total.
 */
export function aggregateAssetBreakEven(views: AssetBreakEvenView[], chainId: number): PortfolioAssetBreakEvenView[] {
  const groups = new Map<string, AssetBreakEvenView[]>();
  for (const view of views) {
    if (!view.volatileAddress) continue;
    groups.set(view.volatileAddress, [...(groups.get(view.volatileAddress) ?? []), view]);
  }
  return [...groups].flatMap(([volatileAddress, group]): PortfolioAssetBreakEvenView[] => {
    const included = group.filter((view) => view.components !== null);
    if (included.length === 0) {
      return [{
        ...group[0]!, breakEvenPriceUsd: null, differenceAtCurrentUsd: null, marginPct: null, direction: null, status: "unavailable" as const,
        reasonCodes: unique(group.flatMap((view) => view.reasonCodes)), components: null,
        chainId, includedCount: 0, excludedCount: group.length, coverage: "partial" as const,
      }];
    }
    const sum = (pick: (c: AssetBreakEvenComponents) => number) => included.reduce((total, view) => total + pick(view.components!), 0);
    // The deposits of one asset are priced from the same read, so any of them carries its price.
    const currentPriceUsd = included[0]!.currentPriceUsd;
    const view = assetFromComponents({
      volatileAddress,
      components: {
        hodlStableUsd: sum((c) => c.hodlStableUsd), hodlVolatile: sum((c) => c.hodlVolatile),
        withdrawnStableUsd: sum((c) => c.withdrawnStableUsd), withdrawnVolatile: sum((c) => c.withdrawnVolatile),
        rewardsUsd: sum((c) => c.rewardsUsd),
      },
      currentPriceUsd,
      reasonCodes: [...included.flatMap((item) => item.reasonCodes), ...group.filter((item) => item.components === null).flatMap((item) => item.reasonCodes)],
    });
    const excludedCount = group.length - included.length;
    return [{ ...view, volatileSymbol: included[0]!.volatileSymbol ?? null, chainId, includedCount: included.length, excludedCount, coverage: excludedCount > 0 ? "partial" as const : "full" as const }];
  });
}

// FR-015 -----------------------------------------------------------------------------------

export type CapitalBreakEvenStatus =
  | "covered" | "not_covered" | "covered_at_any_price" | "not_price_dependent" | "unreachable" | "unavailable";

export type CapitalBreakEvenView = {
  basis: "realized" | "current";
  volatileAddress: string | null;
  volatileSymbol?: string | null;
  entryUsd: number | null;
  rewardsUsd: number | null;
  breakEvenPriceUsd: number | null;
  currentPriceUsd: number | null;
  /** Move from the current price to the break-even: `p / current − 1`. */
  moveNeededPct: number | null;
  /** Closed deposits: position plus rewards minus capital at the current price (no volatile withdrawn: at any price). */
  resultUsd: number | null;
  status: CapitalBreakEvenStatus;
  reasonCodes: string[];
};

/**
 * A break-even price as every screen shows it (deposit, Positions, decision panel): the price when there
 * is one, else why not. A status that has no price (no dependence on the price, recovered at any price,
 * unreachable) is the reason itself, never a made-up number.
 */
export function breakEvenPriceFigure(view: { breakEvenPriceUsd: number | null; status: string; reasonCodes: string[] } | undefined): { value: number | null; reasonCodes: string[] } {
  if (!view) return { value: null, reasonCodes: [POSITION_BREAK_EVEN_REASONS.inputsNotMaterialized] };
  if (view.breakEvenPriceUsd !== null) return { value: view.breakEvenPriceUsd, reasonCodes: [] };
  if (view.reasonCodes.length > 0) return { value: null, reasonCodes: view.reasonCodes };
  const byStatus: Record<string, string> = {
    covered_at_any_price: POSITION_BREAK_EVEN_REASONS.coveredAtAnyPrice,
    not_price_dependent: POSITION_BREAK_EVEN_REASONS.notPriceDependent,
    unreachable: POSITION_BREAK_EVEN_REASONS.unreachable,
  };
  return { value: null, reasonCodes: [byStatus[view.status] ?? POSITION_BREAK_EVEN_REASONS.inputsNotMaterialized] };
}

/**
 * Rewards of a deposit as spec 018 FR-012 values them (decision 3 of the product owner): other income
 * at claim time, sold AERO at its swap proceeds, held and pending AERO at the current price. AERO whose
 * sale the books cannot attribute leaves the rewards unknown.
 */
export function capitalRewardsUsd(input: {
  otherIncomeUsd: number | null;
  aeroClaimed: number | null;
  /** Pending AERO of an open deposit; 0 for a closed one. */
  pendingAero: number | null;
  currentAeroPriceUsd: number | null;
  fate: DepositEarnedAeroFate | null;
  reasonCodes: string[];
}): { usd: number | null; reasonCodes: string[] } {
  const { fate } = input;
  if (input.otherIncomeUsd === null || input.aeroClaimed === null || fate === null || input.pendingAero === null) {
    const reasonCodes = unique([...input.reasonCodes, ...(fate?.reasonCodes ?? [])]);
    return { usd: null, reasonCodes: reasonCodes.length > 0 ? reasonCodes : [POSITION_BREAK_EVEN_REASONS.inputsNotMaterialized] };
  }
  if (fate.unresolvedAero > 0) {
    return { usd: null, reasonCodes: unique([...fate.reasonCodes, POSITION_BREAK_EVEN_REASONS.saleUnresolved]) };
  }
  // Locked AERO is still the deposit's AERO with its own basis: it counts at the current price, like the held one.
  const aeroAtCurrent = fate.heldAero + (fate.lockedAero ?? 0) + input.pendingAero;
  if (aeroAtCurrent > 0 && input.currentAeroPriceUsd === null) return { usd: null, reasonCodes: unique(input.reasonCodes) };
  return { usd: input.otherIncomeUsd + fate.soldProceedsUsd + aeroAtCurrent * (input.currentAeroPriceUsd ?? 0), reasonCodes: [] };
}

/** Closed deposit (FR-015): `p = (entry − withdrawn stable − rewards) / withdrawn volatile`. */
export function computeClosedCapitalBreakEven(input: {
  inputs: PositionBreakEvenInputs;
  rewardsUsd: number | null;
  rewardReasonCodes: string[];
  currentPriceUsd: number | null;
  priceReasonCodes: string[];
}): CapitalBreakEvenView {
  const { inputs, rewardsUsd, currentPriceUsd } = input;
  const view: CapitalBreakEvenView = {
    basis: "realized", volatileAddress: inputs.volatileAddress, entryUsd: inputs.entryUsd, rewardsUsd,
    breakEvenPriceUsd: null, currentPriceUsd, moveNeededPct: null, resultUsd: null, status: "unavailable", reasonCodes: [],
  };
  if (inputs.entryUsd === null || !inputs.withdrawn) {
    return { ...view, reasonCodes: unique(inputs.reasonCodes.length > 0 ? inputs.reasonCodes : [POSITION_BREAK_EVEN_REASONS.inputsNotMaterialized]) };
  }
  if (rewardsUsd === null) return { ...view, reasonCodes: unique(input.rewardReasonCodes) };
  const { stableUsd, volatile } = inputs.withdrawn;
  const toCover = inputs.entryUsd - stableUsd - rewardsUsd;
  if (isZero(volatile, 1)) {
    // No volatile asset came out: its price no longer changes the result.
    return { ...view, status: "not_price_dependent", resultUsd: stableUsd + rewardsUsd - inputs.entryUsd };
  }
  const resultUsd = currentPriceUsd === null ? null : stableUsd + volatile * currentPriceUsd + rewardsUsd - inputs.entryUsd;
  if (toCover <= 0) return { ...view, status: "covered_at_any_price", resultUsd };
  const breakEvenPriceUsd = toCover / volatile;
  if (currentPriceUsd === null) {
    return { ...view, breakEvenPriceUsd, reasonCodes: unique(input.priceReasonCodes) };
  }
  return {
    ...view,
    breakEvenPriceUsd,
    moveNeededPct: breakEvenPriceUsd / currentPriceUsd - 1,
    resultUsd,
    status: currentPriceUsd >= breakEvenPriceUsd ? "covered" : "not_covered",
  };
}

// Open position curve ----------------------------------------------------------------------

export type PositionCurve = {
  liquidity: bigint;
  tickLower: number;
  tickUpper: number;
  decimals0: number;
  decimals1: number;
  volatileIsToken0: boolean;
  /** Current USD price of the stablecoin leg: a depeg shows. */
  stablePriceUsd: number;
};

export type PositionPriceSolution = { kind: "price"; priceUsd: number } | { kind: "any_price" } | { kind: "unreachable" };

const Q96_NUMBER = Number(Q96);

/**
 * The volatile price at which a concentrated-liquidity position is worth `targetUsd`, from its
 * liquidity and ticks (exact bigint token amounts, Uniswap v3 / Slipstream math). The value never
 * falls as the volatile price rises. Below the range the position is all volatile asset (linear
 * in the price); above it, all stablecoin, which caps its value: a target above that cap has no price.
 */
export function solveOpenPositionPrice(input: PositionCurve & { targetUsd: number }): PositionPriceSolution {
  if (!(input.targetUsd > 0)) return { kind: "any_price" };
  const { liquidity, tickLower, tickUpper, volatileIsToken0, stablePriceUsd } = input;
  if (!(liquidity > 0n) || !(stablePriceUsd > 0)) return { kind: "unreachable" };
  const sqrtLower = getSqrtRatioAtTick(tickLower);
  const sqrtUpper = getSqrtRatioAtTick(tickUpper);
  const unit0 = 10 ** input.decimals0;
  const unit1 = 10 ** input.decimals1;
  const amount0Max = Number(getAmount0ForLiquidity(sqrtLower, sqrtUpper, liquidity)) / unit0;
  const amount1Max = Number(getAmount1ForLiquidity(sqrtLower, sqrtUpper, liquidity)) / unit1;
  const volatileMax = volatileIsToken0 ? amount0Max : amount1Max;
  const ceilingUsd = (volatileIsToken0 ? amount1Max : amount0Max) * stablePriceUsd;

  const priceAt = (sqrt: bigint) => {
    const ratio = (Number(sqrt) / Q96_NUMBER) ** 2 * 10 ** (input.decimals0 - input.decimals1);
    return volatileIsToken0 ? stablePriceUsd * ratio : stablePriceUsd / ratio;
  };
  const valueAt = (sqrt: bigint) => {
    const { amount0, amount1 } = getAmountsForLiquidity({ sqrtRatioX96: sqrt, tickLower, tickUpper, liquidity });
    const price = priceAt(sqrt);
    const a0 = Number(amount0) / unit0;
    const a1 = Number(amount1) / unit1;
    return volatileIsToken0 ? a0 * price + a1 * stablePriceUsd : a0 * stablePriceUsd + a1 * price;
  };

  if (input.targetUsd > ceilingUsd * (1 + 1e-12)) return { kind: "unreachable" };
  const volatileEdge = volatileIsToken0 ? sqrtLower : sqrtUpper;
  const stableEdge = volatileIsToken0 ? sqrtUpper : sqrtLower;
  // At and beyond the range edge where it is all volatile asset, value = amount × price.
  if (input.targetUsd <= volatileMax * priceAt(volatileEdge)) return { kind: "price", priceUsd: input.targetUsd / volatileMax };
  if (input.targetUsd >= ceilingUsd) return { kind: "price", priceUsd: priceAt(stableEdge) };
  // Inside the range the value moves one way with the square-root price: bisect on the exact value.
  let low = sqrtLower;
  let high = sqrtUpper;
  while (high - low > 1n) {
    const middle = (low + high) / 2n;
    const below = valueAt(middle) < input.targetUsd;
    if (below === volatileIsToken0) low = middle;
    else high = middle;
  }
  return { kind: "price", priceUsd: priceAt(low) };
}

/** Open deposit (FR-015): `p` solves `positionValue(p) + rewards = entry` on the position's own curve. */
export function computeOpenCapitalBreakEven(input: {
  inputs: PositionBreakEvenInputs;
  rewardsUsd: number | null;
  rewardReasonCodes: string[];
  currentPriceUsd: number | null;
  priceReasonCodes: string[];
  curve: PositionCurve | null;
}): CapitalBreakEvenView {
  const { inputs, rewardsUsd, currentPriceUsd } = input;
  const view: CapitalBreakEvenView = {
    basis: "current", volatileAddress: inputs.volatileAddress, entryUsd: inputs.entryUsd, rewardsUsd,
    breakEvenPriceUsd: null, currentPriceUsd, moveNeededPct: null, resultUsd: null, status: "unavailable", reasonCodes: [],
  };
  if (inputs.entryUsd === null) {
    return { ...view, reasonCodes: unique(inputs.reasonCodes.length > 0 ? inputs.reasonCodes : [POSITION_BREAK_EVEN_REASONS.inputsNotMaterialized]) };
  }
  if (rewardsUsd === null) return { ...view, reasonCodes: unique(input.rewardReasonCodes) };
  if (!input.curve) return { ...view, reasonCodes: [POSITION_BREAK_EVEN_REASONS.liquidityUnavailable] };
  const solution = solveOpenPositionPrice({ ...input.curve, targetUsd: inputs.entryUsd - rewardsUsd });
  if (solution.kind === "unreachable") return { ...view, status: "unreachable" };
  if (solution.kind === "any_price") return { ...view, status: "covered_at_any_price" };
  if (currentPriceUsd === null) return { ...view, breakEvenPriceUsd: solution.priceUsd, reasonCodes: unique(input.priceReasonCodes) };
  return {
    ...view,
    breakEvenPriceUsd: solution.priceUsd,
    moveNeededPct: solution.priceUsd / currentPriceUsd - 1,
    status: currentPriceUsd >= solution.priceUsd ? "covered" : "not_covered",
  };
}

/**
 * Capital break-even of a new range (spec 020 FR-006): the volatile price at which the new position, on its own
 * value curve, plus the rewards the deposit already earned equals the capital put in. It reads the deposit's own
 * FR-015 view for the capital and the rewards, so every reason code of that figure carries over unchanged.
 */
export function computeNewRangeCapitalBreakEven(input: {
  current: CapitalBreakEvenView | undefined;
  curve: PositionCurve | null;
  currentPriceUsd: number | null;
  /** Why there is no curve when the caller knows (default: the position's liquidity is unavailable). */
  curveReasonCode?: string;
}): CapitalBreakEvenView {
  const { current } = input;
  if (!current) {
    return {
      basis: "current", volatileAddress: null, entryUsd: null, rewardsUsd: null, breakEvenPriceUsd: null, currentPriceUsd: input.currentPriceUsd,
      moveNeededPct: null, resultUsd: null, status: "unavailable", reasonCodes: [POSITION_BREAK_EVEN_REASONS.inputsNotMaterialized],
    };
  }
  const stub: PositionBreakEvenInputs = {
    stableAddress: null, volatileAddress: current.volatileAddress, entryUsd: current.entryUsd, withdrawn: null, hodl: null,
    reasonCodes: current.reasonCodes, assetReasonCodes: [], earnedAero: null,
  };
  const priceReasonCodes = input.currentPriceUsd === null ? [POSITION_BREAK_EVEN_REASONS.assetPriceUnavailable] : [];
  const view = computeOpenCapitalBreakEven({
    inputs: stub, rewardsUsd: current.rewardsUsd, rewardReasonCodes: current.reasonCodes,
    currentPriceUsd: input.currentPriceUsd, priceReasonCodes, curve: input.curve,
  });
  const noCurve = !input.curve && input.curveReasonCode && view.reasonCodes.length === 1 && view.reasonCodes[0] === POSITION_BREAK_EVEN_REASONS.liquidityUnavailable;
  return { ...view, ...(noCurve ? { reasonCodes: [input.curveReasonCode!] } : {}), volatileSymbol: current.volatileSymbol };
}

// Inputs from the deposit's own history ----------------------------------------------------

/**
 * What the deposits read model keeps for FR-014 and FR-015: the pair's stable and volatile legs
 * (chain-scoped configuration only), the capital put in and the baskets that went in and out. Any
 * token outside the pair, an unpriced stable leg, partial coverage or a migration leaves it
 * unavailable with a reason code; nothing is estimated.
 */
type BasketInput = {
  chainId: number;
  token0Address: string | null;
  token1Address: string | null;
  status: "open" | "closed";
  /** Full coverage, capital entered and no migration source: the engine's own gate for a return. */
  evidenced: boolean;
  migrated: boolean;
  /** Why the engine has no exit-priced IL (empty when it has one). */
  ilReasonCodes: string[];
  coverageReasonCodes: string[];
  lifecycle: DepositReturnLifecycle;
  capitalEnteredUsd: number;
  /** The engine has an IL at the exit's prices: FR-014 can use the same prices. */
  exitHoldAvailable: boolean;
  earnedAero: DepositEarnedAeroFate | null;
  /** Every claim counted in the deposit's rewards has a claim-time value. */
  rewardsPriced?: boolean;
};

export function buildPositionBreakEvenInputs(input: BasketInput): PositionBreakEvenInputs {
  const result = { ...basketInputs(input), ...(input.rewardsPriced === undefined ? {} : { rewardsPriced: input.rewardsPriced }) };
  // The rewards of a deposit in an AERO pair would move with the volatile price itself, and no rule says how to solve that.
  if (result.volatileAddress && aeroTokenAddresses(input.chainId).has(result.volatileAddress)) {
    return { ...result, entryUsd: null, reasonCodes: unique([...result.reasonCodes, POSITION_BREAK_EVEN_REASONS.volatileIsAero]) };
  }
  return result;
}

function basketInputs(input: BasketInput): PositionBreakEvenInputs {
  const closed = input.status === "closed";
  const none = (reasonCodes: string[], assetReasonCodes = reasonCodes, pair: Pick<PositionBreakEvenInputs, "stableAddress" | "volatileAddress"> = { stableAddress: null, volatileAddress: null }): PositionBreakEvenInputs => ({
    ...pair, entryUsd: null, withdrawn: null, hodl: null, reasonCodes: unique(reasonCodes), assetReasonCodes: unique(assetReasonCodes), earnedAero: input.earnedAero,
  });

  if (!usdStablecoinAddresses(input.chainId)) return none([POSITION_BREAK_EVEN_REASONS.stablecoinListUnconfigured]);
  const token0 = input.token0Address?.toLowerCase() ?? null;
  const token1 = input.token1Address?.toLowerCase() ?? null;
  if (!token0 || !token1 || isUsdStablecoin(input.chainId, token0) === isUsdStablecoin(input.chainId, token1)) {
    return none([POSITION_BREAK_EVEN_REASONS.pairNotStableVolatile]);
  }
  const stable = isUsdStablecoin(input.chainId, token0) ? token0 : token1;
  const volatile = stable === token0 ? token1 : token0;
  const pair = { stableAddress: stable, volatileAddress: volatile };

  const reasons: string[] = [];
  if (input.migrated) reasons.push(POSITION_BREAK_EVEN_REASONS.migratedPosition);
  else if (!input.evidenced) reasons.push(BREAK_EVEN_REASONS.ilCoverage, ...input.coverageReasonCodes);
  else if (input.lifecycle.some((event) => event.eventType === "transfer_in")) reasons.push(BREAK_EVEN_REASONS.ilTransferIn);
  else if (!closed && hasWithdrawal(input.lifecycle)) reasons.push(BREAK_EVEN_REASONS.ilPartialWithdrawal);
  if (reasons.length > 0) return none(reasons, reasons, pair);

  const legs = (types: Set<string>, direction: "in" | "out") => input.lifecycle
    .filter((event) => types.has(event.eventType))
    .flatMap((event) => (event.signedTokenDeltas ?? []).filter((delta) => delta.direction === direction));
  const deposited = legs(new Set(["mint_position", "increase_liquidity"]), "out");
  const withdrawnLegs = legs(new Set(["withdraw", "decrease_liquidity"]), "in");
  const inPair = (delta: { tokenAddress: string | null }) => delta.tokenAddress !== null && [stable, volatile].includes(delta.tokenAddress.toLowerCase());
  if (deposited.length === 0 || ![...deposited, ...withdrawnLegs].every(inPair)) {
    return none([POSITION_BREAK_EVEN_REASONS.basketTokensUnexpected], [POSITION_BREAK_EVEN_REASONS.basketTokensUnexpected], pair);
  }
  const quantity = (items: typeof deposited, token: string) => items
    .filter((delta) => delta.tokenAddress!.toLowerCase() === token)
    .reduce((total, delta) => total + Number(delta.amountFormatted ?? Number.NaN), 0);
  const amounts = [...deposited, ...withdrawnLegs].map((delta) => Number(delta.amountFormatted ?? Number.NaN));
  const stableLegs = withdrawnLegs.filter((delta) => delta.tokenAddress!.toLowerCase() === stable);
  if (amounts.some((amount) => !Number.isFinite(amount)) || stableLegs.some((delta) => typeof delta.usdValue !== "number")) {
    return none([POSITION_BREAK_EVEN_REASONS.basketUnpriced], [POSITION_BREAK_EVEN_REASONS.basketUnpriced], pair);
  }
  const entryUsd = input.capitalEnteredUsd;
  if (!closed) {
    return { ...pair, entryUsd, withdrawn: null, hodl: null, reasonCodes: [], assetReasonCodes: [POSITION_BREAK_EVEN_REASONS.assetOpenDeposit], earnedAero: input.earnedAero };
  }
  const withdrawn = {
    stableUsd: stableLegs.reduce((total, delta) => total + (delta.usdValue as number), 0),
    volatile: quantity(withdrawnLegs, volatile),
  };
  // FR-014 uses the exit-implied prices the engine's IL already uses; with no IL there are none.
  const exitStablePrice = exitPrices(input.lifecycle)(stable);
  const hodl = input.exitHoldAvailable && exitStablePrice !== null
    ? { stableUsd: quantity(deposited, stable) * exitStablePrice, volatile: quantity(deposited, volatile) }
    : null;
  return {
    ...pair, entryUsd, withdrawn, hodl, reasonCodes: [],
    assetReasonCodes: hodl ? [] : input.ilReasonCodes.length > 0 ? input.ilReasonCodes : [BREAK_EVEN_REASONS.ilHoldUnpriced],
    earnedAero: input.earnedAero,
  };
}

// Request time -----------------------------------------------------------------------------

type BreakEvenRow = {
  depositId: string;
  status: string;
  totalRewardsUsd: number;
  token0Address?: string | null;
  token1Address?: string | null;
  token0Symbol?: string | null;
  token1Symbol?: string | null;
  positionBreakEvenInputs?: PositionBreakEvenInputs | null;
  aeroBreakEvenInputs?: { aeroClaimed: number | null; otherIncomeUsd: number | null; reasonCodes: string[] } | null;
  aeroBreakEven?: {
    aeroEarned: { pending: number | null };
    currentAeroPriceUsd: number | null;
    reasonCodes: string[];
  };
};

/** Reasons of the AERO block that also stop the rewards of the capital break-even. */
const REWARD_REASONS = new Set<string>([
  BREAK_EVEN_REASONS.pendingUnavailable, BREAK_EVEN_REASONS.pendingShared, BREAK_EVEN_REASONS.priceUnavailable,
  BREAK_EVEN_REASONS.priceStale,
]);

const NOT_MATERIALIZED: PositionBreakEvenInputs = {
  stableAddress: null, volatileAddress: null, entryUsd: null, withdrawn: null, hodl: null,
  reasonCodes: [POSITION_BREAK_EVEN_REASONS.inputsNotMaterialized], assetReasonCodes: [POSITION_BREAK_EVEN_REASONS.inputsNotMaterialized], earnedAero: null,
};

/** Tokens whose current price the asset and capital break-even need for these rows. */
export function positionBreakEvenTokens(rows: BreakEvenRow[]) {
  return rows.flatMap((row) => [row.positionBreakEvenInputs?.volatileAddress ?? null, row.positionBreakEvenInputs?.stableAddress ?? null]);
}

/**
 * Adds the asset (FR-014) and capital (FR-015) break-even blocks to deposit rows that already carry
 * the AERO block. An open deposit's value curve comes from its live liquidity and ticks; with none
 * the block is unavailable, never estimated. Nothing is written back.
 */
export function applyPositionBreakEven<T extends BreakEvenRow>(
  rows: T[],
  input: { result: LiveSnapshotResult | null; prices: ReadonlyMap<string, number> },
): Array<T & { assetBreakEven: AssetBreakEvenView; capitalBreakEven: CapitalBreakEvenView }> {
  const snapshot = input.result && input.result.status !== "unavailable" ? input.result.snapshot : null;
  return rows.map((row) => {
    const inputs = row.positionBreakEvenInputs ?? NOT_MATERIALIZED;
    const closed = row.status === "closed";
    const volatile = inputs.volatileAddress;
    const currentPriceUsd = volatile ? input.prices.get(volatile) ?? null : null;
    const priceReasonCodes = currentPriceUsd === null ? [POSITION_BREAK_EVEN_REASONS.assetPriceUnavailable] : [];
    const block = row.aeroBreakEven;
    const persisted = row.aeroBreakEvenInputs;
    const rewards = capitalRewardsUsd({
      otherIncomeUsd: persisted?.otherIncomeUsd ?? null,
      aeroClaimed: persisted?.aeroClaimed ?? null,
      pendingAero: closed ? 0 : block?.aeroEarned.pending ?? null,
      currentAeroPriceUsd: block?.currentAeroPriceUsd ?? null,
      fate: inputs.earnedAero,
      reasonCodes: [...(persisted?.reasonCodes ?? []), ...(block?.reasonCodes ?? []).filter((code) => REWARD_REASONS.has(code))],
    });
    const assetBreakEven = closed
      ? computeAssetBreakEven({ inputs, rewardsUsd: row.totalRewardsUsd, currentPriceUsd, priceReasonCodes })
      : computeAssetBreakEven({ inputs: { ...inputs, hodl: null, assetReasonCodes: unique([...inputs.assetReasonCodes, POSITION_BREAK_EVEN_REASONS.assetOpenDeposit]) }, rewardsUsd: row.totalRewardsUsd, currentPriceUsd, priceReasonCodes });
    const capitalBreakEven = closed
      ? computeClosedCapitalBreakEven({ inputs, rewardsUsd: rewards.usd, rewardReasonCodes: rewards.reasonCodes, currentPriceUsd, priceReasonCodes })
      : computeOpenCapitalBreakEven({
        inputs, rewardsUsd: rewards.usd, rewardReasonCodes: rewards.reasonCodes, currentPriceUsd, priceReasonCodes,
        curve: openPositionCurve({ row, inputs, snapshot, prices: input.prices }),
      });
    const volatileSymbol = volatile === row.token0Address?.toLowerCase() ? row.token0Symbol ?? null
      : volatile === row.token1Address?.toLowerCase() ? row.token1Symbol ?? null : null;
    return { ...row, assetBreakEven: { ...assetBreakEven, volatileSymbol }, capitalBreakEven: { ...capitalBreakEven, volatileSymbol } };
  });
}

/** The live position behind an open deposit, as the curve the capital break-even solves on. */
function openPositionCurve(input: {
  row: BreakEvenRow;
  inputs: PositionBreakEvenInputs;
  snapshot: LiveSnapshot | null;
  prices: ReadonlyMap<string, number>;
}): PositionCurve | null {
  const { snapshot, inputs } = input;
  if (!snapshot || !inputs.stableAddress || !inputs.volatileAddress) return null;
  const key = input.row.depositId.toLowerCase();
  const position = snapshot.positions.find((item) => `${item.chainId}:${item.positionManager}:${item.tokenId}`.toLowerCase() === key);
  if (!position) return null;
  const token0 = position.token0.toLowerCase();
  const token1 = position.token1.toLowerCase();
  // The live position must be the pair the history evidenced.
  if (![token0, token1].every((token) => token === inputs.stableAddress || token === inputs.volatileAddress)) return null;
  const decimals0 = snapshot.tokenInfo?.[token0]?.decimals ?? null;
  const decimals1 = snapshot.tokenInfo?.[token1]?.decimals ?? null;
  const stablePriceUsd = input.prices.get(inputs.stableAddress) ?? null;
  if (decimals0 === null || decimals1 === null || stablePriceUsd === null || position.closed) return null;
  let liquidity: bigint;
  try {
    liquidity = BigInt(position.liquidity);
  } catch {
    return null;
  }
  return {
    liquidity, tickLower: position.tickLower, tickUpper: position.tickUpper, decimals0, decimals1,
    volatileIsToken0: token0 === inputs.volatileAddress, stablePriceUsd,
  };
}
