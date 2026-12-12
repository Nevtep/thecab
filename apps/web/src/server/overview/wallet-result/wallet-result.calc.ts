/**
 * Pure figures of the wallet result in underlying assets (spec 022). Inputs are stored rows only;
 * every figure carries a coverage state and reason codes (FR-007) and nothing is estimated.
 */
import { USD_REFERENCE } from "./underlying-assets";

export type CoverageState = "full" | "partial" | "unavailable";
export type FigureCoverage = { state: CoverageState; reasonCodes: string[] };

/** One `engine_v2_cash_flows` row, as the figures need it. */
export type CashFlowRow = {
  flowKind: string;
  /** Token that moved and its raw amount, when the row records them. */
  tokenAddress?: string | null;
  amountRaw?: string | null;
  valueUsd: number | null;
  occurredAt: Date;
  coverageStatus: string;
  reasonCodes: string[];
};

/**
 * A day of the daily historical series of `portfolio_snapshots`. `unpriced` marks a day whose
 * stored metadata shows a balance without a price, so its total is not a full valuation.
 */
export type DailyValue = { day: string; valueUsd: number; unpriced?: boolean };

/** A reward of the rewards read model, valued at claim, with its owner and coverage. */
export type RewardValue = { occurredAt: Date; usd: number | null; ownerStatus: string; coverageState: string };

/** The unit figures are measured in; USD has no price series. */
export type ReferenceUnit = { key: string; priceByDay: Map<string, number> | null };

export const REASON = {
  priceMissing: "wallet_result_reference_price_missing",
  historyMissing: "wallet_result_daily_history_missing",
  contributionUnsigned: "wallet_result_contribution_unsigned",
  unresolvedFlow: "wallet_result_unresolved_cash_flow",
  bridgePending: "wallet_result_bridge_pending",
  flowValueMissing: "wallet_result_flow_value_missing",
  rewardValueMissing: "wallet_result_reward_value_missing",
  rewardOwnerUnresolved: "wallet_result_reward_owner_unresolved",
  rewardPartial: "wallet_result_reward_partial",
  rewardsUnavailable: "wallet_result_rewards_unavailable",
  snapshotUnpriced: "wallet_result_snapshot_unpriced",
  stablecoinListUnconfigured: "stablecoin_list_unconfigured",
} as const;

export const dayOf = (date: Date) => date.toISOString().slice(0, 10);
const monthOf = (date: Date) => date.toISOString().slice(0, 7);
const sorted = (codes: Iterable<string>) => [...new Set(codes)].sort();

function coverage(codes: Iterable<string>, unavailable = false): FigureCoverage {
  const reasonCodes = sorted(codes);
  return { state: unavailable ? "unavailable" : reasonCodes.length > 0 ? "partial" : "full", reasonCodes };
}

/** The last stored price of each UTC day, from `engine_v2_price_points` rows (oldest first). */
export function dailyPriceIndex(rows: Array<{ pricedAt: Date; priceUsd: string }>): Map<string, number> {
  const index = new Map<string, number>();
  for (const row of [...rows].sort((left, right) => left.pricedAt.getTime() - right.pricedAt.getTime())) {
    const price = Number(row.priceUsd);
    if (Number.isFinite(price) && price > 0) index.set(dayOf(row.pricedAt), price);
  }
  return index;
}

/** A USD value in reference units at a day's stored price; null when that day has no price. */
export function toUnits(valueUsd: number, day: string, reference: ReferenceUnit): number | null {
  if (reference.key === USD_REFERENCE || !reference.priceByDay) return valueUsd;
  const price = reference.priceByDay.get(day);
  return price === undefined ? null : valueUsd / price;
}

/** A daily value in units; null when the day is not fully priced or has no reference price. */
const valueUnits = (value: DailyValue, reference: ReferenceUnit) =>
  (value.unpriced ? null : toUnits(value.valueUsd, value.day, reference));

const isUnsignedContribution = (flow: CashFlowRow) =>
  flow.flowKind === "cash_in" && flow.reasonCodes.includes("third_party_transaction");

/**
 * FR-007 flags of a set of cash flows: a `cash_in` the wallet did not sign, an unresolved flow, and
 * a bridge leg that is not fully linked (the known bridge distortion while F6-T5 is open).
 */
export function flowReasonCodes(flows: CashFlowRow[]): string[] {
  const codes = new Set<string>();
  for (const flow of flows) {
    if (isUnsignedContribution(flow)) codes.add(REASON.contributionUnsigned);
    else if (flow.flowKind === "unresolved" || flow.coverageStatus === "unresolved") codes.add(REASON.unresolvedFlow);
    if ((flow.flowKind === "bridge_in" || flow.flowKind === "bridge_out") && flow.coverageStatus !== "full") {
      codes.add(REASON.bridgePending);
    }
  }
  return sorted(codes);
}

export type UnitPoint = { day: string; valueUsd: number; units: number | null };

/** FR-002: the daily historical wallet value in reference units; the last day stands for today. */
export function buildUnitSeries(values: DailyValue[], reference: ReferenceUnit) {
  const points: UnitPoint[] = values.map((value) => ({ day: value.day, valueUsd: value.valueUsd, units: valueUnits(value, reference) }));
  const codes = new Set<string>();
  values.forEach((value, index) => {
    if (value.unpriced) codes.add(REASON.snapshotUnpriced);
    else if (points[index].units === null) codes.add(REASON.priceMissing);
  });
  return {
    points,
    today: points.at(-1) ?? null,
    coverage: points.length === 0
      ? coverage([REASON.historyMissing], true)
      : coverage(codes, points.every((point) => point.units === null)),
  };
}

export type MonthlyRow = {
  month: string;
  /** Rewards with a resolved owner; null when the rewards source is unavailable. */
  rewardsUsd: number | null;
  rewardsUnits: number | null;
  /** Rewards the read model excludes (for example airdrops); shown apart, never counted. */
  excludedRewardsUsd: number | null;
  /** Rewards whose owner is unresolved or unavailable; they leave the comparison open. */
  unresolvedRewardsUsd: number | null;
  withdrawalsUsd: number;
  withdrawalsUnits: number | null;
  /** "retiro de capital": withdrawals above rewards; null when an unpriced amount leaves it open. */
  capitalWithdrawal: boolean | null;
  coverage: FigureCoverage;
};

/** Sum of values in units; null when any value has no price that day. */
function sumUnits(items: Array<{ usd: number; day: string }>, reference: ReferenceUnit): number | null {
  let total = 0;
  for (const item of items) {
    const units = toUnits(item.usd, item.day, reference);
    if (units === null) return null;
    total += units;
  }
  return total;
}

const sumUsd = (items: Array<{ usd: number }>) => items.reduce((total, item) => total + item.usd, 0);
const priced = <T extends { usd: number | null }>(items: T[], dayOfItem: (item: T) => string) =>
  items.flatMap((item) => (item.usd === null ? [] : [{ usd: item.usd, day: dayOfItem(item) }]));
const UNRESOLVED_OWNERS = new Set(["unresolved", "unavailable"]);

/**
 * FR-003: rewards earned against `cash_out` withdrawals, per UTC month, in USD and units. Owner and
 * coverage come from the rewards read model: excluded rewards are shown apart and not counted;
 * unresolved ones and unpriced amounts leave the "retiro de capital" mark open. A null rewards
 * source (read models not published) is unknown, not zero.
 */
export function buildMonthlyRewardsVsWithdrawals(input: {
  months: string[];
  rewards: RewardValue[] | null;
  flows: CashFlowRow[];
  reference: ReferenceUnit;
}): MonthlyRow[] {
  return input.months.map((month) => {
    const flows = input.flows.filter((flow) => monthOf(flow.occurredAt) === month);
    const withdrawals = flows.filter((flow) => flow.flowKind === "cash_out");
    const codes = new Set(flowReasonCodes(flows));

    const pricedWithdrawals = priced(withdrawals.map((flow) => ({ usd: flow.valueUsd, occurredAt: flow.occurredAt })), (item) => dayOf(item.occurredAt));
    const unpricedWithdrawals = pricedWithdrawals.length < withdrawals.length;
    if (unpricedWithdrawals) codes.add(REASON.flowValueMissing);
    const withdrawalsUnits = unpricedWithdrawals ? null : sumUnits(pricedWithdrawals, input.reference);
    if (!unpricedWithdrawals && withdrawalsUnits === null) codes.add(REASON.priceMissing);
    const withdrawalsUsd = sumUsd(pricedWithdrawals);

    if (input.rewards === null) {
      codes.add(REASON.rewardsUnavailable);
      return {
        month, rewardsUsd: null, rewardsUnits: null, excludedRewardsUsd: null, unresolvedRewardsUsd: null,
        withdrawalsUsd, withdrawalsUnits, capitalWithdrawal: null, coverage: coverage(codes),
      };
    }

    const rewards = input.rewards.filter((reward) => monthOf(reward.occurredAt) === month);
    const excluded = rewards.filter((reward) => reward.ownerStatus === "excluded");
    const unresolved = rewards.filter((reward) => UNRESOLVED_OWNERS.has(reward.ownerStatus));
    const counted = rewards.filter((reward) => reward.ownerStatus !== "excluded" && !UNRESOLVED_OWNERS.has(reward.ownerStatus));
    if (unresolved.length > 0) codes.add(REASON.rewardOwnerUnresolved);
    if (counted.some((reward) => reward.coverageState !== "full")) codes.add(REASON.rewardPartial);

    const byDay = (reward: RewardValue) => dayOf(reward.occurredAt);
    const pricedRewards = priced(counted, byDay);
    const unpricedRewards = pricedRewards.length < counted.length;
    if (unpricedRewards || unresolved.some((reward) => reward.usd === null)) codes.add(REASON.rewardValueMissing);
    const rewardsUnits = sumUnits(pricedRewards, input.reference);
    if (rewardsUnits === null) codes.add(REASON.priceMissing);
    const rewardsUsd = sumUsd(pricedRewards);

    // Withdrawals above the counted rewards are only certain when no counted reward is unpriced
    // and no reward has an unresolved owner; below them only when no withdrawal is unpriced.
    const above = withdrawalsUsd > rewardsUsd;
    const capitalWithdrawal = above
      ? (unpricedRewards || unresolved.length > 0 ? null : true)
      : (unpricedWithdrawals ? null : false);

    return {
      month,
      rewardsUsd,
      rewardsUnits,
      excludedRewardsUsd: sumUsd(priced(excluded, byDay)),
      unresolvedRewardsUsd: sumUsd(priced(unresolved, byDay)),
      withdrawalsUsd,
      withdrawalsUnits,
      capitalWithdrawal,
      coverage: coverage(codes),
    };
  });
}

export type StrategyResult = {
  startDay: string | null;
  endDay: string | null;
  startUnits: number | null;
  endUnits: number | null;
  contributedUnits: number | null;
  /** Part of the contribution from transactions the wallet did not sign (FR-007). */
  unsignedContributedUnits: number | null;
  withdrawnUnits: number | null;
  resultUnits: number | null;
  startUsd: number | null;
  endUsd: number | null;
  contributedUsd: number | null;
  withdrawnUsd: number | null;
  coverage: FigureCoverage;
};

/**
 * FR-004: units at the end + units withdrawn − units contributed − units at the start. The first and
 * last days of the daily series bound the range; a flow belongs to it when its UTC day is after the
 * start day and up to the end day (a flow on the start day is already inside the start value).
 */
export function buildStrategyResult(input: { values: DailyValue[]; flows: CashFlowRow[]; reference: ReferenceUnit }): StrategyResult {
  const first = input.values[0];
  const last = input.values.at(-1);
  if (!first || !last) {
    return {
      startDay: null, endDay: null, startUnits: null, endUnits: null, contributedUnits: null, unsignedContributedUnits: null,
      withdrawnUnits: null, resultUnits: null, startUsd: null, endUsd: null, contributedUsd: null, withdrawnUsd: null,
      coverage: coverage([REASON.historyMissing], true),
    };
  }
  const flows = input.flows.filter((flow) => {
    const day = dayOf(flow.occurredAt);
    return day > first.day && day <= last.day;
  });
  const contributions = flows.filter((flow) => flow.flowKind === "cash_in");
  const withdrawals = flows.filter((flow) => flow.flowKind === "cash_out");
  const codes = new Set(flowReasonCodes(flows));
  const blocking = new Set<string>();

  const valued = (items: CashFlowRow[]) => {
    if (items.some((flow) => flow.valueUsd === null)) {
      blocking.add(REASON.flowValueMissing);
      return { usd: null, units: null };
    }
    const entries = items.map((flow) => ({ usd: flow.valueUsd as number, day: dayOf(flow.occurredAt) }));
    const units = sumUnits(entries, input.reference);
    if (units === null) blocking.add(REASON.priceMissing);
    return { usd: entries.reduce((total, entry) => total + entry.usd, 0), units };
  };
  const contributed = valued(contributions);
  const unsigned = valued(contributions.filter(isUnsignedContribution));
  const withdrawn = valued(withdrawals);
  const startUnits = valueUnits(first, input.reference);
  const endUnits = valueUnits(last, input.reference);
  if (first.unpriced || last.unpriced) blocking.add(REASON.snapshotUnpriced);
  if ((startUnits === null && !first.unpriced) || (endUnits === null && !last.unpriced)) blocking.add(REASON.priceMissing);

  const resultUnits = blocking.size === 0
    ? (endUnits as number) + (withdrawn.units as number) - (contributed.units as number) - (startUnits as number)
    : null;

  return {
    startDay: first.day,
    endDay: last.day,
    startUnits,
    endUnits,
    contributedUnits: contributed.units,
    unsignedContributedUnits: unsigned.units,
    withdrawnUnits: withdrawn.units,
    resultUnits,
    startUsd: first.valueUsd,
    endUsd: last.valueUsd,
    contributedUsd: contributed.usd,
    withdrawnUsd: withdrawn.usd,
    coverage: blocking.size > 0 ? coverage([...blocking, ...codes], true) : coverage(codes),
  };
}

export type ReferenceChoice = { key: string; source: "stored" | "default"; reasonCodes: string[] };

/**
 * The reference asset (spec 022 Definitions): the stored choice when it can still be priced;
 * otherwise the volatile asset with the largest current value. Telling stablecoins apart needs a
 * chain-scoped list; without one (`null`) the default rule cannot run and USD is used, flagged.
 */
export function chooseReferenceAsset(input: {
  storedKey: string | null;
  priceable: (key: string) => boolean;
  assets: Array<{ assetKey: string; valueUsd: number | null }>;
  stablecoinAssetKeys: ReadonlySet<string> | null;
}): ReferenceChoice {
  if (input.storedKey && (input.storedKey === USD_REFERENCE || input.priceable(input.storedKey))) {
    return { key: input.storedKey, source: "stored", reasonCodes: [] };
  }
  if (!input.stablecoinAssetKeys) {
    return { key: USD_REFERENCE, source: "default", reasonCodes: [REASON.stablecoinListUnconfigured] };
  }
  const stable = input.stablecoinAssetKeys;
  const largest = input.assets
    .filter((asset) => !stable.has(asset.assetKey) && asset.valueUsd !== null && input.priceable(asset.assetKey))
    .sort((left, right) => (right.valueUsd as number) - (left.valueUsd as number))[0];
  return { key: largest?.assetKey ?? USD_REFERENCE, source: "default", reasonCodes: [] };
}
