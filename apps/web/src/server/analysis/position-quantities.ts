/**
 * Principal held inside Aero positions, per token and day, rebuilt from the deposit and strategy
 * read models (spec 017 FR-012). Pure: shared by the overview history builder and the stored daily
 * asset quantities, so both count a position in one way.
 */
import type { DepositDetailView } from "@/server/deposits/deposits.types";
import type { StrategyDetailView } from "@/server/strategies/strategies.types";

function asString(value: unknown) {
  return typeof value === "string" && value.trim().length > 0 ? value : null;
}

function asNumber(value: unknown) {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim().length > 0) {
    const parsed = Number(value.replaceAll(",", ""));
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

export type OverviewDepositHistoryRow = Pick<DepositDetailView, "token0Address" | "token1Address" | "lifecycle">
  & Partial<Pick<DepositDetailView, "status" | "closedAt" | "tokenId" | "poolId">>;
export type OverviewStrategyHistoryRow = Pick<StrategyDetailView, "wrapperAddress" | "lifecycle">
  & Partial<Pick<StrategyDetailView, "status">>;

// Events that bring a position what it already held: a migration or shares received by transfer.
const HELD_ON_ARRIVAL_EVENTS = new Set(["transfer_in", "strategy_baseline_transfer_in"]);
// Only these events move a position's principal; fee and reward claims do not.
const DEPOSIT_PRINCIPAL_EVENTS = new Set(["mint_position", "increase_liquidity", "decrease_liquidity", "withdraw", "close", "burn", "transfer_in"]);
const STRATEGY_PRINCIPAL_EVENTS = new Set(["strategy_deposit", "strategy_withdraw", "strategy_share_redeem", "strategy_baseline_transfer_in"]);

export type PositionHistory = {
  closedDayUtc: string | null;
  events: Array<{ occurredAt: Date; dayUtc: string; tokenAddress: string; signedAmount: number }>;
};

/**
 * Principal held at the end of a day, adding up the positions still open. Each
 * position keeps its own balances: a pool returns a different token mix than the
 * one deposited, so netting all positions together would leave phantom balances.
 */
export function heldByOpenPositions(positions: PositionHistory[], dayUtc: string) {
  const total = new Map<string, number>();
  for (const position of positions) {
    if (position.closedDayUtc !== null && position.closedDayUtc <= dayUtc) {
      continue;
    }

    const held = new Map<string, number>();
    for (const event of position.events) {
      if (event.dayUtc > dayUtc) {
        break;
      }
      held.set(event.tokenAddress, Math.max(0, (held.get(event.tokenAddress) ?? 0) + event.signedAmount));
    }
    for (const [tokenAddress, amount] of held) {
      total.set(tokenAddress, (total.get(tokenAddress) ?? 0) + amount);
    }
  }

  return total;
}

// "out" of the wallet is into the position.
function asArrival(held: Array<{ tokenAddress: string | null; amountFormatted: string | null }> | undefined) {
  return (held ?? []).map((delta) => ({ ...delta, direction: "out" }));
}

// "in" to the wallet is out of the position.
function asDeparture(held: Array<{ tokenAddress: string | null; amountFormatted: string | null }>) {
  return held.map((delta) => ({ ...delta, direction: "in" }));
}

/** The positions of the deposit and strategy rows, and every token they move. */
export function buildPositionHistories(input: {
  depositRows: OverviewDepositHistoryRow[];
  strategyRows: OverviewStrategyHistoryRow[];
}) {
  const positions: PositionHistory[] = [];
  const relevantTokenAddresses = new Set<string>();

  function addPosition(
    lifecycle: Array<{ eventType: string; occurredAt: string }>,
    principalEvents: Set<string>,
    closedDayUtc: string | null,
    deltasOf: (index: number) => Array<{ tokenAddress?: unknown; amountFormatted?: unknown; direction?: unknown }>,
    accepts: (tokenAddress: string) => boolean,
  ) {
    const position: PositionHistory = { closedDayUtc, events: [] };
    lifecycle.forEach((event, index) => {
      const occurredAt = new Date(event.occurredAt);
      if (Number.isNaN(occurredAt.getTime()) || !principalEvents.has(event.eventType)) {
        return;
      }

      for (const delta of deltasOf(index)) {
        const tokenAddress = asString(delta.tokenAddress)?.toLowerCase() ?? null;
        const amount = asNumber(delta.amountFormatted as string | number | null | undefined);
        if (!tokenAddress || amount === null || amount <= 0 || !accepts(tokenAddress)) {
          continue;
        }

        relevantTokenAddresses.add(tokenAddress);
        position.events.push({
          occurredAt,
          dayUtc: occurredAt.toISOString().slice(0, 10),
          tokenAddress,
          signedAmount: delta.direction === "out" ? amount : -amount,
        });
      }
    });
    position.events.sort((left, right) => left.occurredAt.getTime() - right.occurredAt.getTime());
    positions.push(position);
  }

  for (const row of input.depositRows) {
    const allowedTokenAddresses = new Set(
      [row.token0Address, row.token1Address]
        .map((value) => asString(value)?.toLowerCase() ?? null)
        .filter((value): value is string => Boolean(value)),
    );
    const closedDayUtc = row.status === "closed" && row.closedAt ? row.closedAt.slice(0, 10) : null;

    addPosition(
      row.lifecycle,
      DEPOSIT_PRINCIPAL_EVENTS,
      closedDayUtc,
      (index) => HELD_ON_ARRIVAL_EVENTS.has(row.lifecycle[index].eventType)
        ? asArrival(row.lifecycle[index].heldTokenDeltas)
        : row.lifecycle[index].signedTokenDeltas,
      (tokenAddress) => allowedTokenAddresses.has(tokenAddress),
    );
  }

  for (const row of input.strategyRows) {
    const wrapperAddress = asString(row.wrapperAddress)?.toLowerCase() ?? null;
    // A closed exposure ends with its last redemption.
    const lastExit = row.status === "closed"
      ? row.lifecycle
        .filter((event) => event.eventType === "strategy_withdraw" || event.eventType === "strategy_share_redeem")
        .map((event) => event.occurredAt)
        .sort()
        .at(-1)
      : undefined;

    addPosition(
      row.lifecycle,
      STRATEGY_PRINCIPAL_EVENTS,
      lastExit ? lastExit.slice(0, 10) : null,
      (index) => {
        const event = row.lifecycle[index];
        if (HELD_ON_ARRIVAL_EVENTS.has(event.eventType)) return asArrival(event.heldTokenDeltas);
        // Only a plain transfer out carries held quantities on a redemption.
        if (event.eventType === "strategy_share_redeem" && event.heldTokenDeltas) return asDeparture(event.heldTokenDeltas);
        return event.tokenDeltas;
      },
      (tokenAddress) => tokenAddress !== wrapperAddress,
    );
  }

  return { positions, relevantTokenAddresses };
}
