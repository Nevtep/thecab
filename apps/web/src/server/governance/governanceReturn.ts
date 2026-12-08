/**
 * Governance return = liquid rewards (fees, bribes, Relay; never the rebase, which
 * is relocked) over the average value of the locked AERO in the days it was locked.
 * Anything the average needs and lacks makes it unavailable instead of estimated.
 * The one exception, decided by the user (2026-12-08): a bribe without a price is left
 * out and counted, so the screen can say so.
 */
export const MISSING_GOVERNANCE_CAPITAL_REASON = "missingGovernanceCapitalBasis";
export const MISSING_GOVERNANCE_REWARD_PRICE_REASON = "missingPrice";

const LIQUID_REWARD_TYPES = new Set(["fee", "bribe", "relay"]);
const DAY_MS = 86_400_000;

export type LockTokenHistory = {
  /** Locked now; null when it could not be read. */
  lockedNow: number | null;
  changes: Array<{ occurredAt: Date; amount: number }>;
  /** Nothing of this token was locked before this; undefined when history does not say. */
  heldFrom?: Date;
  /** Price per UTC day, keyed YYYY-MM-DD. */
  priceByDay: Map<string, number>;
};

export function governanceReturn(input: {
  rewards: Array<{ rewardType: string; valueUsdAtClaim: string | null; affectsTotals: boolean }>;
  tokens: LockTokenHistory[];
  now: Date;
}) {
  const unavailable = (reason: string) => ({ annualizedPct: null, periodPct: null, days: null, excludedUnpricedBribes: 0, reasonCodes: [reason] });
  const tokens = input.tokens.filter((token) => token.lockedNow !== 0 || token.changes.length > 0);
  if (tokens.length === 0 || tokens.some((token) => token.lockedNow === null || !token.heldFrom)) {
    return unavailable(MISSING_GOVERNANCE_CAPITAL_REASON);
  }

  let rewardsUsd = 0;
  let excludedUnpricedBribes = 0;
  for (const reward of input.rewards) {
    if (!reward.affectsTotals || !LIQUID_REWARD_TYPES.has(reward.rewardType)) continue;
    if (reward.valueUsdAtClaim === null) {
      if (reward.rewardType !== "bribe") return unavailable(MISSING_GOVERNANCE_REWARD_PRICE_REASON);
      excludedUnpricedBribes += 1;
      continue;
    }
    rewardsUsd += Number(reward.valueUsdAtClaim);
  }

  const startDay = Math.floor(Math.min(...tokens.map((token) => token.heldFrom!.getTime())) / DAY_MS);
  const lastDay = Math.floor(input.now.getTime() / DAY_MS);
  let valueSum = 0;
  let days = 0;
  for (let day = startDay; day <= lastDay; day += 1) {
    const end = (day + 1) * DAY_MS;
    const dayUtc = new Date(day * DAY_MS).toISOString().slice(0, 10);
    let value = 0;
    for (const token of tokens) {
      if (token.heldFrom!.getTime() >= end) continue;
      // Walked back from what is locked now, as the Overview series does.
      const quantity = token.changes
        .filter((change) => change.occurredAt.getTime() >= end)
        .reduce((sum, change) => sum - change.amount, token.lockedNow!);
      if (quantity <= 0) continue;
      const price = token.priceByDay.get(dayUtc);
      if (price === undefined) return unavailable(MISSING_GOVERNANCE_CAPITAL_REASON);
      value += quantity * price;
    }
    if (value > 0) {
      valueSum += value;
      days += 1;
    }
  }
  if (days === 0 || valueSum <= 0) return unavailable(MISSING_GOVERNANCE_CAPITAL_REASON);

  const periodPct = (rewardsUsd / (valueSum / days)) * 100;
  return { annualizedPct: (periodPct * 365) / days, periodPct, days, excludedUnpricedBribes, reasonCodes: [] as string[] };
}
