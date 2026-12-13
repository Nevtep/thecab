/**
 * FR-005: the shadow portfolio. The wallet's token quantities at the start of the range, held
 * without providing liquidity, with the same external flows on the same dates: a contribution
 * adds the token that entered the wallet, a withdrawal removes the token that left it, each in the
 * quantity the cash flow row records. Pure and never estimated: a missing start quantity, flow
 * token or price makes the comparison `unavailable` with its reason (spec 022 FR-005, FR-007).
 */
import { dayOf, dailyPriceIndex, flowReasonCodes, REASON, toUnits, type CashFlowRow, type FigureCoverage, type ReferenceUnit } from "./wallet-result.calc";
import { quantityAtDay, type StoredQuantityHistory } from "./asset-quantity-history";

export const SHADOW_REASON = {
  startMissing: "shadow_start_quantities_missing",
  flowTokenMissing: "shadow_flow_token_missing",
  withdrawalExceeds: "shadow_withdrawal_exceeds_holdings",
  tokenPriceMissing: "shadow_token_price_missing",
  walletValueMissing: "shadow_wallet_value_missing",
} as const;

export type ShadowPortfolio = {
  walletValueUsd: number | null;
  walletUnits: number | null;
  shadowValueUsd: number | null;
  shadowUnits: number | null;
  differenceUsd: number | null;
  differenceUnits: number | null;
  coverage: FigureCoverage;
};

type Price = { tokenAddress: string; pricedAt: Date; priceUsd: string };

const sorted = (codes: Iterable<string>) => [...new Set(codes)].sort();
const EPSILON = 1e-12;

/** Token amount of a cash flow in whole units, from its raw amount and the token's decimals. */
function wholeAmount(raw: string, decimals: number): number | null {
  if (!/^\d+$/.test(raw)) return null;
  const value = Number(raw) / 10 ** decimals;
  return Number.isFinite(value) ? value : null;
}

export function buildShadowPortfolio(input: {
  history: StoredQuantityHistory | null;
  startDay: string | null;
  endDay: string | null;
  /** Wallet value of the last day of the daily series; null when that day is not a full valuation. */
  walletValueUsd: number | null;
  walletUnpriced: boolean;
  flows: CashFlowRow[];
  /** Stored prices of the tokens held or moved, around the end day. */
  prices: Price[];
  reference: ReferenceUnit;
}): ShadowPortfolio {
  const empty = { walletValueUsd: input.walletValueUsd, walletUnits: null, shadowValueUsd: null, shadowUnits: null, differenceUsd: null, differenceUnits: null };
  const unavailable = (...codes: string[]): ShadowPortfolio => ({ ...empty, coverage: { state: "unavailable", reasonCodes: sorted(codes) } });
  const { history, startDay, endDay } = input;
  if (!history || history.tokens.length === 0 || !startDay || !endDay) return unavailable(SHADOW_REASON.startMissing);

  const decimals = new Map(history.tokens.map((token) => [token.tokenAddress, token.decimals]));
  const quantities = new Map<string, number>();
  const codes = new Set<string>();
  const inheritedReasons = (token: string) => history.tokens.find((item) => item.tokenAddress === token)?.reasonCodes ?? [];
  const carried = new Set<string>();
  for (const token of history.tokens) {
    const quantity = quantityAtDay(token.points, startDay);
    if (quantity > EPSILON) {
      quantities.set(token.tokenAddress, quantity);
      carried.add(token.tokenAddress);
    }
  }

  const flows = input.flows
    .filter((flow) => flow.flowKind === "cash_in" || flow.flowKind === "cash_out")
    .filter((flow) => dayOf(flow.occurredAt) > startDay && dayOf(flow.occurredAt) <= endDay)
    .sort((left, right) => left.occurredAt.getTime() - right.occurredAt.getTime());
  for (const code of flowReasonCodes(flows)) codes.add(code);
  const blocking = new Set<string>();
  for (const flow of flows) {
    const token = flow.tokenAddress?.toLowerCase() ?? null;
    const tokenDecimals = token ? decimals.get(token) : undefined;
    const amount = token && flow.amountRaw && tokenDecimals !== undefined ? wholeAmount(flow.amountRaw, tokenDecimals) : null;
    if (!token || amount === null) {
      blocking.add(SHADOW_REASON.flowTokenMissing);
      continue;
    }
    const next = (quantities.get(token) ?? 0) + (flow.flowKind === "cash_in" ? amount : -amount);
    if (next < -EPSILON) {
      // The wallet paid out a token the shadow does not hold: choosing what it sells would be a rule nobody specified.
      blocking.add(SHADOW_REASON.withdrawalExceeds);
      continue;
    }
    quantities.set(token, next);
    carried.add(token);
  }

  const priceByToken = new Map<string, Map<string, number>>();
  for (const [token, rows] of Object.entries(Object.groupBy(input.prices, (price) => price.tokenAddress.toLowerCase()))) {
    priceByToken.set(token, dailyPriceIndex(rows ?? []));
  }
  let shadowValueUsd = 0;
  for (const [token, quantity] of quantities) {
    if (quantity <= EPSILON) continue;
    const price = priceByToken.get(token)?.get(endDay);
    if (price === undefined) {
      blocking.add(SHADOW_REASON.tokenPriceMissing);
      continue;
    }
    shadowValueUsd += quantity * price;
    for (const code of inheritedReasons(token)) codes.add(code);
  }

  const walletValueUsd = input.walletValueUsd;
  if (walletValueUsd === null || input.walletUnpriced) blocking.add(input.walletUnpriced ? REASON.snapshotUnpriced : SHADOW_REASON.walletValueMissing);
  const walletUnits = walletValueUsd === null || input.walletUnpriced ? null : toUnits(walletValueUsd, endDay, input.reference);
  const shadowUnits = toUnits(shadowValueUsd, endDay, input.reference);
  if ((walletValueUsd !== null && !input.walletUnpriced && walletUnits === null) || shadowUnits === null) blocking.add(REASON.priceMissing);
  if (blocking.size > 0) {
    return { ...empty, walletUnits, coverage: { state: "unavailable", reasonCodes: sorted([...blocking, ...codes]) } };
  }
  return {
    walletValueUsd,
    walletUnits,
    shadowValueUsd,
    shadowUnits,
    differenceUsd: (walletValueUsd as number) - shadowValueUsd,
    differenceUnits: (walletUnits as number) - (shadowUnits as number),
    coverage: { state: codes.size > 0 ? "partial" : "full", reasonCodes: sorted(codes) },
  };
}
