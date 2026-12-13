import { accountCashAndResidualInventory, type EngineV2TransactionFee } from "./cash-residual-accounting";
import { accountManualDeposits } from "./deposit-accounting";
import { accountGovernance } from "./governance-accounting";
import { accountPools } from "./pool-accounting";
import { MISSING_PRICE_REASON, accountRewards, owningDeposit } from "./reward-accounting";
import { accountStrategies } from "./strategy-accounting";
import { earnedAeroArrivals } from "./earned-aero";

export type EngineV2DomainEventLike = {
  id?: string | null;
  chainId: number;
  walletAddress: string;
  canonicalTransactionId?: string | null;
  eventType: string;
  eventFamily: string;
  occurredAt: Date;
  txHash: string;
  sequenceIndex: number;
  coverageStatus: string;
  confidence: string;
  reasonCodes: string[];
  valueEffectJson?: Record<string, unknown> | null;
  evidenceJson?: Record<string, unknown> | null;
  metadataJson?: Record<string, unknown> | null;
};

export type EngineV2EntityLinkLike = {
  domainEventId: string;
  entityType: string;
  entityId: string;
  linkKind?: string;
  confidence?: string;
  evidenceJson?: Record<string, unknown> | null;
};

export type EngineV2AccountingInput = {
  events: EngineV2DomainEventLike[];
  links?: EngineV2EntityLinkLike[];
  gaugePoolIdByGaugeAddress?: Map<string, string>;
  /** Pair of each pool, so a swap of idle balance can tell a rebalance step from a liquidation. */
  poolTokensByPoolId?: Map<string, string[]>;
  /** Fees of the transactions the wallet sent, reverted ones included. */
  transactionFees?: EngineV2TransactionFee[];
};

export type EngineV2AccountingOutput = {
  events: EngineV2DomainEventLike[];
  cashFlows: ReturnType<typeof accountCashAndResidualInventory>["cashFlows"];
  residualInventory: ReturnType<typeof accountCashAndResidualInventory>["residualInventory"];
  residualLots: ReturnType<typeof accountCashAndResidualInventory>["residualLots"];
  /** Open idle lots of pools and their place in the order each token is spent. */
  idleLots?: ReturnType<typeof accountCashAndResidualInventory>["idleLots"];
  rebalances: ReturnType<typeof accountCashAndResidualInventory>["rebalances"];
  residualValueChanges?: ReturnType<typeof accountCashAndResidualInventory>["residualValueChanges"];
  /** AERO earned by manual deposits, followed after its claim (spec 018 FR-012). */
  earnedAero?: ReturnType<typeof accountCashAndResidualInventory>["earnedAero"];
  deposits: ReturnType<typeof accountManualDeposits>;
  strategies: ReturnType<typeof accountStrategies>;
  pools: ReturnType<typeof accountPools>;
  rewards: ReturnType<typeof accountRewards>;
  governance: ReturnType<typeof accountGovernance>;
};

export function sortDomainEventsChronologically(events: EngineV2DomainEventLike[]) {
  return [...events].sort((left, right) => {
    const timeDelta = left.occurredAt.getTime() - right.occurredAt.getTime();
    if (timeDelta !== 0) return timeDelta;
    return left.sequenceIndex - right.sequenceIndex;
  });
}

export function runChronologicalAccounting(input: EngineV2AccountingInput): EngineV2AccountingOutput {
  const events = sortDomainEventsChronologically(input.events);
  const links = input.links ?? [];
  const deposits = accountManualDeposits({ events, links });
  const strategies = accountStrategies({ events, links });
  const rewards = accountRewards({
    events,
    links,
    deposits,
    strategies,
    gaugePoolIdByGaugeAddress: input.gaugePoolIdByGaugeAddress,
  });
  // Rewards come first so the books can follow the AERO deposits earned (spec 018 FR-012).
  const cash = accountCashAndResidualInventory({
    events,
    links,
    poolTokensByPoolId: input.poolTokensByPoolId,
    transactionFees: input.transactionFees,
    earnedArrivals: earnedAeroArrivals(rewards, events[0]?.chainId ?? 0),
  });
  const depositsById = new Map(deposits.map((deposit) => [deposit.depositId, deposit] as const));
  for (const reward of rewards) {
    if (!reward.priceUnavailable || reward.ownerStatus !== "manual_deposit" || !reward.linkedEntityId) continue;
    const deposit = owningDeposit(depositsById, reward.linkedEntityId);
    if (!deposit) continue;
    if (deposit.coverageStatus === "full") deposit.coverageStatus = "partial";
    deposit.reasonCodes = [...new Set([...deposit.reasonCodes, MISSING_PRICE_REASON])];
  }
  const governance = accountGovernance({ events, links });
  const pools = accountPools({
    events,
    links,
    deposits,
    strategies,
    rewards,
    residualInventory: cash.residualInventory,
  });

  return {
    events,
    cashFlows: cash.cashFlows,
    residualInventory: cash.residualInventory,
    residualLots: cash.residualLots,
    idleLots: cash.idleLots,
    rebalances: cash.rebalances,
    residualValueChanges: cash.residualValueChanges,
    earnedAero: cash.earnedAero,
    deposits,
    strategies,
    pools,
    rewards,
    governance,
  };
}
