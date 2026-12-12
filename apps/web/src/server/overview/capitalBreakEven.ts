/**
 * Capital break-even price of the Overview (spec 018 FR-016): for each volatile asset the wallet
 * holds, the price at which the whole wallet is worth the net capital the user brought in, with
 * every other asset at its current price. Pure calculation: the wallet's composition comes from
 * the Overview's own idle assets, positions and locks plus the live read; the net capital from the
 * stored cash flows (spec 017 FR-011). Nothing is estimated: a missing input leaves the figure
 * `partial` or `unavailable` with reason codes.
 *
 * The wallet value is piecewise linear in one asset's price (idle assets and positions held as
 * amounts), except for liquidity positions, which follow their exact value curve. It never falls
 * as the asset's price rises, so the price is unique: solved exactly when the value is linear and
 * by bisection on the exact curve otherwise.
 */
import { isUsdStablecoin, usdStablecoinAddresses } from "@/chains/chains";
import { getAmountsForLiquidity } from "@/server/live/clMath";
import { aeroTokenAddresses } from "@/server/deposits/aeroBreakEven";
import { listProtocolContracts } from "@/server/protocols/registry";

import { resolveUnderlyingAsset } from "./wallet-result/underlying-assets";
import type { CashFlowRow, FigureCoverage } from "./wallet-result/wallet-result.calc";

export const CAPITAL_REASONS = {
  stablecoinListUnconfigured: "capital_stablecoin_list_unconfigured",
  notAnalyzed: "capital_net_capital_not_analyzed",
  flowValueMissing: "capital_net_capital_flow_value_missing",
  flowPartial: "capital_net_capital_flow_partial",
  flowUnresolved: "capital_net_capital_unresolved_flow",
  contributionUnsigned: "capital_net_capital_contribution_unsigned",
  bridgeLegs: "capital_net_capital_bridge_legs",
  assetPriceUnavailable: "capital_asset_price_unavailable",
  positionCurveUnavailable: "capital_position_curve_unavailable",
  lockedAeroAtCurrentPrice: "capital_locked_aero_at_current_price",
  walletValueUnpriced: "capital_wallet_value_unpriced_asset",
  walletQuantityUnknown: "capital_wallet_quantity_unknown",
  walletCompositionUnknown: "capital_wallet_composition_unknown",
  liveStale: "capital_live_snapshot_stale",
  liveUnavailable: "capital_live_snapshot_unavailable",
  liveDiscoveryIncomplete: "capital_live_discovery_incomplete",
  walletTokensIncomplete: "capital_wallet_tokens_incomplete",
  pendingUnread: "capital_pending_rewards_unread",
  pendingUnpriced: "capital_pending_rewards_unpriced",
} as const;

const unique = (codes: Iterable<string>) => [...new Set(codes)].sort();

// Net capital -------------------------------------------------------------------------------

export type NetCapital = { usd: number | null; reasonCodes: string[]; unavailable: boolean };

/**
 * Σ cash-in − Σ cash-out in USD at the event prices. Swaps, gas and bridge legs are not capital
 * entering or leaving the wallet. No stored cash flow means no analysis, not zero capital; a flow
 * with no USD value leaves the sum unknown; unresolved, unsigned, partial or bridge flows keep it partial.
 */
export function netCapitalFromFlows(flows: CashFlowRow[]): NetCapital {
  if (flows.length === 0) return { usd: null, reasonCodes: [CAPITAL_REASONS.notAnalyzed], unavailable: true };
  const capitalFlows = flows.filter((flow) => flow.flowKind === "cash_in" || flow.flowKind === "cash_out");
  if (capitalFlows.some((flow) => flow.valueUsd === null || !Number.isFinite(flow.valueUsd))) {
    return { usd: null, reasonCodes: [CAPITAL_REASONS.flowValueMissing], unavailable: true };
  }
  const codes = new Set<string>();
  for (const flow of flows) {
    if (flow.flowKind === "bridge_in" || flow.flowKind === "bridge_out") codes.add(CAPITAL_REASONS.bridgeLegs);
    if (flow.flowKind === "unresolved" || flow.coverageStatus === "unresolved") codes.add(CAPITAL_REASONS.flowUnresolved);
    else if ((flow.flowKind === "cash_in" || flow.flowKind === "cash_out") && flow.coverageStatus !== "full") codes.add(CAPITAL_REASONS.flowPartial);
    if (flow.flowKind === "cash_in" && flow.reasonCodes.includes("third_party_transaction")) codes.add(CAPITAL_REASONS.contributionUnsigned);
  }
  const usd = capitalFlows.reduce((sum, flow) => sum + (flow.flowKind === "cash_in" ? 1 : -1) * (flow.valueUsd ?? 0), 0);
  return { usd, reasonCodes: unique(codes), unavailable: false };
}

// Wallet composition ------------------------------------------------------------------------

/** A liquidity position the wallet holds: its value depends on both prices through the pool. */
export type WalletCurve =
  | {
    kind: "concentrated";
    token0: string;
    token1: string;
    liquidity: bigint;
    tickLower: number;
    tickUpper: number;
    /** Pool square-root price at the live block. */
    sqrtPriceX96: bigint;
    decimals0: number;
    decimals1: number;
  }
  | { kind: "full_range"; token0: string; token1: string; amount0: number; amount1: number };

export type WalletComposition = {
  /** Assets held as amounts: idle balances and positions with no price-dependent split. */
  holdings: Array<{ token: string; quantity: number }>;
  /**
   * Unclaimed emissions and fees: the wallet's own already, valued like held amounts. A reward
   * shared by several positions counts once (each row carries its share).
   */
  pending?: Array<{ token: string; quantity: number }>;
  /** Value that does not move with any price here: locks at the current AERO price. */
  fixedUsd: number;
  curves: WalletCurve[];
  /** Current USD price of each token, lowercase address. */
  prices: ReadonlyMap<string, number>;
  symbols: ReadonlyMap<string, string | null>;
  /** AERO in locks: counted at the current AERO price, whatever price is solved. */
  lockedAero: { quantity: number; usd: number } | null;
  /** Tokens inside a position whose value curve is unknown. */
  unsolvable: string[];
  /** Why the wallet value is not fully covered. */
  reasonCodes: string[];
};

type Group = { key: string; label: string; tokens: Set<string>; refToken: string | null; assumptionCodes: string[] };

/** The asset a token counts as. AERO is one asset (legacy and new); a stablecoin is not an asset to solve for. */
function groupsOf(chainId: number, composition: WalletComposition): Group[] {
  const aero = aeroTokenAddresses(chainId);
  const newAero = listProtocolContracts({ chainId, role: "aero_token" }).find((entry) => entry.protocolVersion === "aero")?.address.toLowerCase() ?? null;
  const tokens = new Set<string>([
    ...composition.holdings.map((holding) => holding.token),
    ...(composition.pending ?? []).map((item) => item.token),
    ...composition.curves.flatMap((curve) => [curve.token0, curve.token1]),
    ...composition.unsolvable,
  ]);
  const groups = new Map<string, Group>();
  // Locked AERO has no token amount here, but its row must exist to say it counts at the current price.
  const newAeroToken = listProtocolContracts({ chainId, role: "aero_token" }).find((entry) => entry.protocolVersion === "aero")?.address.toLowerCase();
  if (composition.lockedAero && newAeroToken) tokens.add(newAeroToken);
  for (const token of tokens) {
    if (isUsdStablecoin(chainId, token)) continue;
    const resolved = aero.has(token)
      ? { assetKey: "AERO", label: "AERO", priceTokenAddress: newAero, assumptionCodes: [] as string[] }
      : resolveUnderlyingAsset(chainId, token, composition.symbols.get(token) ?? null);
    const entry = groups.get(resolved.assetKey) ?? {
      key: resolved.assetKey, label: resolved.label, tokens: new Set<string>(), refToken: resolved.priceTokenAddress?.toLowerCase() ?? null, assumptionCodes: resolved.assumptionCodes,
    };
    entry.tokens.add(token);
    groups.set(resolved.assetKey, entry);
  }
  return [...groups.values()];
}

/** Smallest and largest multiples of the current price the search considers. */
const R_MIN = 1e-18;
const R_MAX = 1e30;

const priceOf = (composition: WalletComposition, token: string) => composition.prices.get(token) ?? null;

/** Wallet value when every token of `group` is priced at `r` times its current price (`null` group: today). */
function valueAtMultiple(composition: WalletComposition, group: Group | null, rawMultiple: number): number {
  // A price of exactly zero has no pool ratio: the smallest multiple stands for it.
  const r = Math.max(rawMultiple, R_MIN);
  const multiple = (token: string) => (group?.tokens.has(token) ? r : 1);
  let total = composition.fixedUsd;
  for (const holding of [...composition.holdings, ...(composition.pending ?? [])]) {
    total += holding.quantity * (priceOf(composition, holding.token) ?? 0) * multiple(holding.token);
  }
  for (const curve of composition.curves) {
    const price0 = priceOf(composition, curve.token0) ?? 0;
    const price1 = priceOf(composition, curve.token1) ?? 0;
    const m0 = multiple(curve.token0);
    const m1 = multiple(curve.token1);
    if (curve.kind === "full_range") {
      // x * y = k anchored at today's pool: the amounts shift by the square root of the price move.
      total += curve.amount0 * Math.sqrt(m1 / m0) * price0 * m0 + curve.amount1 * Math.sqrt(m0 / m1) * price1 * m1;
      continue;
    }
    const scale = BigInt(Math.round(Math.sqrt(m0 / m1) * 1e18));
    const { amount0, amount1 } = getAmountsForLiquidity({
      sqrtRatioX96: (curve.sqrtPriceX96 * scale) / 10n ** 18n,
      tickLower: curve.tickLower,
      tickUpper: curve.tickUpper,
      liquidity: curve.liquidity,
    });
    total += (Number(amount0) / 10 ** curve.decimals0) * price0 * m0 + (Number(amount1) / 10 ** curve.decimals1) * price1 * m1;
  }
  return total;
}

/** Wallet value with one asset at `priceUsd` and the rest at their current price; null for an unknown asset or price. */
export function walletValueAtAssetPrice(composition: WalletComposition, chainId: number, assetKey: string, priceUsd: number): number | null {
  const group = groupsOf(chainId, composition).find((item) => item.key === assetKey);
  const ref = group ? referencePrice(composition, group) : null;
  return group && ref ? valueAtMultiple(composition, group, priceUsd / ref) : null;
}

function referencePrice(composition: WalletComposition, group: Group): number | null {
  const valid = (price: number | null) => (price !== null && price > 0 ? price : null);
  // The configured price token stands for the asset; without a price for it, any token of the group does.
  const own = group.refToken ? valid(priceOf(composition, group.refToken)) : null;
  if (own !== null) return own;
  for (const token of [...group.tokens].sort()) {
    const price = valid(priceOf(composition, token));
    if (price !== null) return price;
  }
  return null;
}

// Figure -----------------------------------------------------------------------------------

export type CapitalBreakEvenStatus = "covered" | "not_covered" | "covered_at_any_price" | "unreachable" | "unavailable";

export type CapitalBreakEvenAssetRow = {
  assetKey: string;
  label: string;
  /** Units held, idle and in positions, at today's prices. */
  quantity: number | null;
  /** What the asset is worth in the wallet today. */
  valueUsd: number | null;
  currentPriceUsd: number | null;
  breakEvenPriceUsd: number | null;
  /** breakEven / current − 1. */
  moveNeededPct: number | null;
  status: CapitalBreakEvenStatus;
  reasonCodes: string[];
  /** AERO row only: locked AERO, counted at the current AERO price at every solved price. */
  lockedAero: { quantity: number; usd: number } | null;
};

/** The same figure without the unclaimed rewards: what the wallet holds and has already claimed. */
export type CapitalBreakEvenWithoutPending = {
  walletValueUsd: number | null;
  resultUsd: number | null;
  rows: Array<Pick<CapitalBreakEvenAssetRow, "assetKey" | "breakEvenPriceUsd" | "moveNeededPct" | "status">>;
};

export type CapitalBreakEvenView = {
  chainId: number;
  netCapitalUsd: number | null;
  /** Includes the unclaimed rewards (`pendingUsd`). */
  walletValueUsd: number | null;
  /** Wallet value minus net capital; null when either is unknown. */
  resultUsd: number | null;
  rows: CapitalBreakEvenAssetRow[];
  coverage: FigureCoverage;
  /** Unclaimed emissions and fees inside `walletValueUsd`; null when the figure is unavailable. */
  pendingUsd: number | null;
  /** The figure without them; null when there is nothing unclaimed to separate. */
  withoutPending: CapitalBreakEvenWithoutPending | null;
};

const close = (value: number, scale: number) => Math.abs(value) <= 1e-12 * Math.max(1, Math.abs(scale));

function solveAsset(composition: WalletComposition, group: Group, target: number): { kind: "price"; r: number } | { kind: "any_price" } | { kind: "unreachable" } {
  const atMin = valueAtMultiple(composition, group, R_MIN);
  if (atMin >= target || close(atMin - target, target)) return { kind: "any_price" };
  const nonlinear = composition.curves.some((curve) => group.tokens.has(curve.token0) !== group.tokens.has(curve.token1));
  if (!nonlinear) {
    // value = a + b r
    const a = valueAtMultiple(composition, group, 0);
    const b = valueAtMultiple(composition, group, 1) - a;
    return b > 0 ? { kind: "price", r: (target - a) / b } : { kind: "unreachable" };
  }
  let high = 1;
  while (valueAtMultiple(composition, group, high) < target) {
    high *= 2;
    if (high > R_MAX) return { kind: "unreachable" };
  }
  let low = high === 1 ? R_MIN : high / 2;
  if (high === 1) {
    // Today's value already reaches the target: it lies between the minimum and today.
    low = R_MIN;
  }
  for (let step = 0; step < 200 && high - low > 1e-13 * high; step += 1) {
    const middle = (low + high) / 2;
    if (valueAtMultiple(composition, group, middle) < target) low = middle;
    else high = middle;
  }
  return { kind: "price", r: (low + high) / 2 };
}

export function buildCapitalBreakEven(input: {
  chainId: number;
  netCapital: NetCapital;
  composition: WalletComposition;
}): CapitalBreakEvenView {
  const main = buildFigure(input);
  if (!input.composition.pending?.length || main.walletValueUsd === null) return { ...main, pendingUsd: main.walletValueUsd === null ? null : 0, withoutPending: null };
  const without = buildFigure({ ...input, composition: { ...input.composition, pending: [] } });
  return {
    ...main,
    pendingUsd: main.walletValueUsd - (without.walletValueUsd ?? 0),
    withoutPending: {
      walletValueUsd: without.walletValueUsd,
      resultUsd: without.resultUsd,
      rows: without.rows.map(({ assetKey, breakEvenPriceUsd, moveNeededPct, status }) => ({ assetKey, breakEvenPriceUsd, moveNeededPct, status })),
    },
  };
}

type Figure = Omit<CapitalBreakEvenView, "pendingUsd" | "withoutPending">;

function buildFigure(input: {
  chainId: number;
  netCapital: NetCapital;
  composition: WalletComposition;
}): Figure {
  const { chainId, netCapital, composition } = input;
  const unavailableFigure = (reasonCodes: string[]): Figure => ({
    chainId, netCapitalUsd: netCapital.usd, walletValueUsd: null, resultUsd: null, rows: [], coverage: { state: "unavailable", reasonCodes: unique(reasonCodes) },
  });
  if (!usdStablecoinAddresses(chainId)) return unavailableFigure([CAPITAL_REASONS.stablecoinListUnconfigured]);

  const walletValueUsd = valueAtMultiple(composition, null, 1);
  const groups = groupsOf(chainId, composition);
  const unsolvable = new Set(composition.unsolvable);
  const rows = groups.flatMap((group): CapitalBreakEvenAssetRow[] => {
    const exposureUsd = valueAtMultiple(composition, group, 1) - valueAtMultiple(composition, group, 0);
    const quantity = [...group.tokens].reduce((sum, token) => sum + assetQuantity(composition, token), 0);
    // What the asset is worth now; `exposureUsd` above is only the scenario delta the solve uses.
    const holdingsUsd = [...group.tokens].reduce((sum, token) => sum + assetQuantity(composition, token) * (priceOf(composition, token) ?? 0), 0);
    const ref = referencePrice(composition, group);
    const locked = group.key === "AERO" ? composition.lockedAero : null;
    const base: CapitalBreakEvenAssetRow = {
      assetKey: group.key, label: group.label, quantity, valueUsd: holdingsUsd, currentPriceUsd: ref, breakEvenPriceUsd: null,
      moveNeededPct: null, status: "unavailable", reasonCodes: [...group.assumptionCodes], lockedAero: locked,
    };
    if (locked) base.reasonCodes.push(CAPITAL_REASONS.lockedAeroAtCurrentPrice);
    if (netCapital.unavailable || netCapital.usd === null) return [{ ...base, reasonCodes: unique(base.reasonCodes) }];
    if (ref === null) return [{ ...base, reasonCodes: unique([...base.reasonCodes, CAPITAL_REASONS.assetPriceUnavailable]) }];
    if ([...group.tokens].some((token) => unsolvable.has(token))) {
      return [{ ...base, reasonCodes: unique([...base.reasonCodes, CAPITAL_REASONS.positionCurveUnavailable]) }];
    }
    if (!(exposureUsd > 0) && !locked) return [];
    const solution = solveAsset(composition, group, netCapital.usd);
    const covered = walletValueUsd >= netCapital.usd || close(walletValueUsd - netCapital.usd, netCapital.usd);
    if (solution.kind === "unreachable") return [{ ...base, status: "unreachable", reasonCodes: unique(base.reasonCodes) }];
    if (solution.kind === "any_price") return [{ ...base, status: "covered_at_any_price", reasonCodes: unique(base.reasonCodes) }];
    const breakEvenPriceUsd = solution.r * ref;
    return [{
      ...base,
      breakEvenPriceUsd,
      moveNeededPct: solution.r - 1,
      status: covered ? "covered" : "not_covered",
      reasonCodes: unique(base.reasonCodes),
    }];
  }).sort((left, right) => (right.valueUsd ?? 0) - (left.valueUsd ?? 0) || left.label.localeCompare(right.label));

  if (netCapital.unavailable) return { ...unavailableFigure(netCapital.reasonCodes), walletValueUsd, rows };
  const reasonCodes = unique([...netCapital.reasonCodes, ...composition.reasonCodes]);
  return {
    chainId,
    netCapitalUsd: netCapital.usd,
    walletValueUsd,
    resultUsd: netCapital.usd === null ? null : walletValueUsd - netCapital.usd,
    rows,
    coverage: { state: reasonCodes.length > 0 ? "partial" : "full", reasonCodes },
  };
}

/** Units of one token in the wallet at today's prices: held amounts plus what its positions hold. */
function assetQuantity(composition: WalletComposition, token: string): number {
  let total = composition.holdings.filter((holding) => holding.token === token).reduce((sum, holding) => sum + holding.quantity, 0);
  for (const curve of composition.curves) {
    if (curve.token0 !== token && curve.token1 !== token) continue;
    if (curve.kind === "full_range") {
      total += curve.token0 === token ? curve.amount0 : curve.amount1;
      continue;
    }
    const { amount0, amount1 } = getAmountsForLiquidity({
      sqrtRatioX96: curve.sqrtPriceX96, tickLower: curve.tickLower, tickUpper: curve.tickUpper, liquidity: curve.liquidity,
    });
    total += curve.token0 === token ? Number(amount0) / 10 ** curve.decimals0 : Number(amount1) / 10 ** curve.decimals1;
  }
  return total;
}

