/**
 * What each classified event does to a position's accounts. The table is closed:
 * an event type that is not listed moves nothing, and the test that compares it
 * with the classifiers fails until the type is mapped. Matching by substring is
 * what made `unstake` count as capital entering the position.
 */
export type EventEffect = "capital_in" | "capital_out" | "fee_income" | "reward_income" | "custody_change" | "neutral";

export const EVENT_EFFECTS: Record<string, EventEffect> = {
  manual_position_created: "capital_in",
  manual_position_increase: "capital_in",
  manual_pool_deposit_router: "capital_in",
  manual_position_withdraw: "capital_out",
  manual_pool_withdraw_router: "capital_out",
  manual_gauge_stake: "custody_change",
  manual_gauge_unstake: "custody_change",
  manual_gauge_reward_claim: "reward_income",
  manual_position_fee_claim: "fee_income",
  manual_position_collect: "fee_income",
  manual_pool_fee_claim: "fee_income",
  manual_position_approval: "neutral",
  manual_pool_direct_action: "neutral",
  // Moves basis between two positions; accounted by its own rule.
  lp_migrated: "neutral",
  strategy_deposit: "capital_in",
  strategy_withdraw: "capital_out",
  strategy_share_redeem_transfer: "capital_out",
  strategy_reward_claim: "reward_income",
  // Shares arriving by transfer have no known cost.
  strategy_share_transfer_in: "neutral",
  strategy_share_receive: "neutral",
};

export function eventEffect(eventType: string): EventEffect {
  return EVENT_EFFECTS[eventType] ?? "neutral";
}
