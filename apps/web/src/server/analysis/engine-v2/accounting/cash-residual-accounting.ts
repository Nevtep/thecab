import { NATIVE_TOKEN_ADDRESS } from "@/chains/chains";
import { lookupProtocolContract } from "@/server/protocols/registry";

import type { EngineV2DomainEventLike, EngineV2EntityLinkLike } from "./chronological-accounting";
import { eventEffect } from "./event-effects";
import { addDecimal, subtractDecimal } from "./money";
import { MIGRATION_EVENT_TYPES, MIGRATION_SOURCE_HISTORY_MISSING_REASON } from "./migration-links";
import { governanceLockIdentity } from "./governance-lock-identity";
import { earnedAeroReasonCodes, type EarnedAeroOutflow, type EarnedAeroProjection, type EarnedAeroPurpose } from "./earned-aero";

export type EngineV2CashFlowProjection = {
  eventId: string | null;
  /** `bridge_in` and `bridge_out` move the wallet's own funds between chains: never capital. */
  flowKind: "cash_in" | "cash_out" | "bridge_in" | "bridge_out" | "swap_in" | "swap_out" | "gas_fee" | "unresolved";
  tokenAddress: string | null;
  amountRaw: string | null;
  valueUsdAtEvent: string | null;
  txHash: string;
  occurredAt: Date;
  coverageStatus: string;
  reasonCodes: string[];
};

export type EngineV2ResidualInventoryProjection = {
  tokenAddress: string;
  amountRaw: string;
  poolId: string | null;
  sourceWithdrawalId: string | null;
  sourceEventId: string | null;
  status: "open";
  consumedByEventIds: string[];
  valueUsdAtEvent: string | null;
  coverageStatus: string;
  reasonCodes: string[];
};

/**
 * An open idle lot of a pool and its place in the order its token is spent (first in, first
 * out): how much of the token arrived before it, free funds and other pools' lots included,
 * and how much the books say the wallet holds of that token. A live balance below the books
 * spends that difference from the oldest amounts first.
 */
export type EngineV2IdleLotProjection = {
  poolId: string;
  tokenAddress: string;
  amountRaw: string;
  aheadRaw: string;
  walletBookedRaw: string;
  valueUsd: string | null;
};

export type EngineV2ResidualLotProjection = {
  residualId: string;
  poolId: string | null;
  sourceWithdrawalId: string | null;
  sourceEventId: string | null;
  tokenAddress: string;
  originalAmountRaw: string;
  openAmountRaw: string;
  originalValueUsdAtEvent: string | null;
  openValueUsdAtEvent: string | null;
  status: "open" | "consumed";
  openedAt: Date;
  consumedAt: Date | null;
  consumedByEventIds: string[];
  coverageStatus: string;
  reasonCodes: string[];
};

/** A pool's idle value going up or down, at the value of the event that moved it. */
export type EngineV2ResidualValueChange = {
  poolId: string;
  occurredAt: Date;
  /** Null when the event has no value for the amount that moved. */
  valueUsdDelta: number | null;
};

export type EngineV2RebalanceProjection = {
  rebalanceId: string;
  poolId: string;
  sourceWithdrawalId: string;
  withdrawalEventId: string | null;
  swapEventIds: string[];
  depositEventId: string;
  withdrawnCapitalUsd: string | null;
  redeployedCapitalUsd: string | null;
  capitalDeltaUsd: string | null;
  occurredAt: Date;
  txHash: string;
  coverageStatus: string;
  confidence: string;
  reasonCodes: string[];
};

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function asString(value: unknown) {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function asStringArray(value: unknown) {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string" && item.length > 0) : [];
}

function asSignedBigInt(value: string | null, direction: "in" | "out") {
  if (!value) return 0n;
  try {
    const parsed = BigInt(value);
    return direction === "in" ? parsed : -parsed;
  } catch {
    return 0n;
  }
}

function movementDirection(item: Record<string, unknown>): "in" | "out" | null {
  if (item.direction === "in" || item.direction === "out") return item.direction;
  if (item.direction === undefined && typeof item.directionIn === "boolean") return item.directionIn ? "in" : "out";
  return null;
}

/** Aero contracts only: Aerodrome history keeps its accounting. */
function isAeroPositionOrLock(chainId: number, tokenAddress: string | null) {
  const contract = lookupProtocolContract(chainId, tokenAddress);
  return contract?.protocolVersion === "aero" && (contract.role === "position_manager" || contract.role === "voting_escrow");
}

const UNCLASSIFIED_EVENT_TYPE = "unclassified_transaction";
const UNMAPPED_CALL_EVENT_TYPE = "protocol_contract_call_unmapped";
/** A router call with no recognised swap: what it did is not known. */
const ROUTER_EXECUTE_EVENT_TYPE = "router_execute";
/** Someone else's transaction that moved known assets both into and out of the wallet. */
const RELAYED_EVENT_TYPE = "third_party_transaction_unattributed";
const RELAYED_BOTH_WAYS_REASON = "mixed_wallet_flows";

/** Classification writes `protocolVersion: null` only when no registry contract took part. */
function hasNoProtocolEvidence(event: EngineV2DomainEventLike) {
  const metadata = asRecord(event.metadataJson);
  return "protocolVersion" in metadata && metadata.protocolVersion === null
    && asStringArray(metadata.protocolVersions).length === 0;
}

/**
 * Moves balances without a label: an unclassified transaction; a call no rule maps
 * on a contract outside every protocol (its ABI alone, like WETH's, proves
 * nothing), or a router `execute` there without a recognised swap; or a relayed transaction that moved only known assets both ways for
 * the wallet, outside every protocol. Unresolved protocol calls, unknown assets
 * and excluded transfers keep their movements out of the books.
 */
function isBalanceOnlyEvent(event: EngineV2DomainEventLike) {
  if (event.eventType === UNCLASSIFIED_EVENT_TYPE) return true;
  if (event.eventType === UNMAPPED_CALL_EVENT_TYPE || event.eventType === ROUTER_EXECUTE_EVENT_TYPE) {
    return hasNoProtocolEvidence(event);
  }
  if (event.eventType === RELAYED_EVENT_TYPE) {
    return event.reasonCodes.includes(RELAYED_BOTH_WAYS_REASON) && hasNoProtocolEvidence(event);
  }
  return false;
}

const EXCLUDED_COVERAGE = "excluded";
/** A reverted transaction: its value and transfers never happened. */
const FAILED_EVENT_TYPE = "failed_transaction";
/** Marks a balance that moved through a transaction no rule recognised. */
export const UNCLASSIFIED_MOVEMENT_REASON = "unclassified_movement";

function movementEntries(event: EngineV2DomainEventLike): Array<{
  direction: "in" | "out";
  tokenAddress: string | null;
  amountRaw: string | null;
  valueUsdAtEvent: string | null;
  /** The value came from a quote outside the match window around the transfer: shown, never proceeds. */
  priceStale?: boolean;
  /** An identity, not an amount of a token: never residual inventory. */
  positionOrLockNft?: boolean;
  /** Any NFT (ERC721 or ERC1155): never a token balance. */
  nft?: boolean;
}> {
  if (event.eventType === FAILED_EVENT_TYPE) return [];
  const evidence = asRecord(event.evidenceJson);
  const metadata = asRecord(event.metadataJson);
  const movements = Array.isArray(evidence.movements) ? evidence.movements : Array.isArray(metadata.movements) ? metadata.movements : [];
  return movements
    .filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === "object" && !Array.isArray(item))
    .flatMap((item) => {
      const direction = movementDirection(item);
      // `internal` (value moving between two other addresses) and unknown
      // directions are evidence only; they never count as wallet flows.
      if (!direction) return [];
      // A reverted internal transfer moved nothing.
      if (item.movementKind === "failed_internal_transfer") return [];
      return [{
        direction,
        // The native coin has no contract; it is keyed like the rest so its balance is kept.
        tokenAddress: item.assetType === "native" ? NATIVE_TOKEN_ADDRESS : asString(item.tokenAddress),
        amountRaw: asString(item.amountRaw) ?? asString(item.amount),
        valueUsdAtEvent: asString(item.valueUsdAtEvent) ?? asString(item.amountUsd),
        ...(item.priceStale === true ? { priceStale: true } : {}),
        ...(item.assetType === "erc721" && isAeroPositionOrLock(event.chainId, asString(item.tokenAddress))
          ? { positionOrLockNft: true }
          : {}),
        ...(item.assetType === "erc721" || item.assetType === "erc1155" ? { nft: true } : {}),
      }];
    });
}

function metadataPoolId(event: EngineV2DomainEventLike) {
  const metadata = asRecord(event.metadataJson);
  return asString(metadata.poolId) ?? asString(metadata.primaryPoolId) ?? asString(metadata.resolvedPoolId);
}

function poolIdsForEvent(links: EngineV2EntityLinkLike[], event: EngineV2DomainEventLike) {
  const ids = new Set<string>();
  const explicit = metadataPoolId(event);
  if (explicit) ids.add(explicit);
  if (event.id) {
    for (const link of links) {
      if (link.domainEventId === event.id && link.entityType === "pool") {
        ids.add(link.entityId);
      }
    }
  }
  return [...ids];
}

function isProtocolWithdrawal(event: EngineV2DomainEventLike) {
  return eventEffect(event.eventType) === "capital_out";
}

function isProtocolDeployment(event: EngineV2DomainEventLike) {
  return eventEffect(event.eventType) === "capital_in";
}

function subtractStringNumbers(left: string | null, right: string | null) {
  return left && right ? subtractDecimal(right, left) : null;
}

type ResidualLotState = {
  residualId: string;
  poolId: string | null;
  sourceWithdrawalId: string | null;
  sourceEventId: string | null;
  tokenAddress: string;
  originalAmount: bigint;
  openAmount: bigint;
  originalValueUsdAtEvent: string | null;
  openValueUsdAtEvent: string | null;
  /** Amount this lot was opened with; `originalAmount` is the withdrawal's on swap proceeds. */
  lotAmount: bigint;
  /** Position in the order balances arrived in the wallet. */
  arrival: number;
  openedAt: Date;
  consumedAt: Date | null;
  consumedByEventIds: string[];
  consumedBySwapEventIds: string[];
  coverageStatus: string;
  reasonCodes: Set<string>;
  /** Holds only AERO earned by manual deposits (spec 018 FR-012). */
  earned?: boolean;
  /** The claim event that paid this earned AERO; null when the books lost it (spec 018 FR-015). */
  earnedOrigin?: string | null;
};

/** Balance that belongs to no pool: cash-ins, income and liquidation proceeds. */
type FreeFunds = {
  tokenAddress: string;
  openAmount: bigint;
  arrival: number;
  /** Also counted in its token's balance, so spending it debits that balance. */
  balanceBacked: boolean;
  /** Holds only AERO earned by manual deposits (spec 018 FR-012). */
  earned?: boolean;
  /** The claim event that paid this earned AERO; null when the books lost it (spec 018 FR-015). */
  earnedOrigin?: string | null;
};

type Consumption =
  | { lot: ResidualLotState; amount: bigint; valueUsdAtEvent: string | null; earned: boolean }
  | { lot: null; amount: bigint; valueUsdAtEvent: string | null; earned: boolean };

function parseAmount(amountRaw: string | null | undefined) {
  if (!amountRaw) return 0n;
  try {
    const parsed = BigInt(amountRaw);
    return parsed > 0n ? parsed : 0n;
  } catch {
    return 0n;
  }
}

function shareOfUsd(valueUsd: string | null, part: bigint, whole: bigint) {
  if (valueUsd === null || whole <= 0n) return null;
  if (part === whole) return valueUsd;
  const share = (Number(valueUsd) * Number(part)) / Number(whole);
  return Number.isFinite(share) ? String(share) : null;
}

/** Only the stored pool definition says which tokens a pool has: an exit can also pay other tokens. */
function poolTokens(input: AccountingResidualInput) {
  return new Map([...(input.poolTokensByPoolId ?? [])].map(([poolId, addresses]) =>
    [poolId, new Set(addresses.map((address) => address.toLowerCase()))] as const));
}

/** The fee a wallet-paid transaction cost, reverted ones included, in native base units. */
export type EngineV2TransactionFee = { txHash: string; occurredAt: Date; feeRaw: string };

/** The wallet paid more gas than its free ETH held: the rest is shown, never taken from a pool. */
export const GAS_FEE_EXCEEDS_FREE_NATIVE_REASON = "gas_fee_exceeds_free_native";

type AccountingResidualInput = {
  events: EngineV2DomainEventLike[];
  transactionFees?: readonly EngineV2TransactionFee[];
  links?: EngineV2EntityLinkLike[];
  poolTokensByPoolId?: ReadonlyMap<string, readonly string[]>;
  /** AERO each claim event paid to manual deposits, by event id and token (`earnedAeroArrivals`). */
  earnedArrivals?: ReadonlyMap<string, ReadonlyMap<string, bigint>>;
};

const LOCK_FUNDING_EVENT_TYPES = new Set(["governance_lock_created", "governance_lock_increase"]);
/** Lock events after which the earned AERO a lock holds can no longer be told apart. */
const LOCK_PROVENANCE_BREAKS = /merge|split|managed|lock_migrated|transfer/;

export function accountCashAndResidualInventory(input: AccountingResidualInput) {
  const cashFlows: EngineV2CashFlowProjection[] = [];
  const residualByToken = new Map<string, { amount: bigint; reasonCodes: Set<string> }>();
  const residualLots: ResidualLotState[] = [];
  const rebalances = new Map<string, EngineV2RebalanceProjection>();
  const freeFunds: FreeFunds[] = [];
  const residualValueChanges: EngineV2ResidualValueChange[] = [];
  let arrivals = 0;
  const tokensByPoolId = poolTokens(input);
  const earnedOutflows: EarnedAeroOutflow[] = [];
  let earnedClaimed = 0n;
  // Earned AERO each lock holds, by lock identity. A lock is a holding state (spec 018 decision 8): each
  // piece keeps its claim and its place in the arrival order, and gives both back on withdrawal.
  type LockedPiece = { tokenAddress: string; amount: bigint; claim: string | null; arrival: number };
  const earnedInLock = new Map<string, LockedPiece[]>();
  // Earned AERO whose lock cannot be resolved, by claim; it keeps its claim but no further trace.
  const earnedLockLost: LockedPiece[] = [];
  let earnedLockUnresolved = false;
  const loseLockedPieces = (pieces: LockedPiece[]) => {
    if (pieces.length === 0) return;
    earnedLockLost.push(...pieces);
    earnedLockUnresolved = true;
  };
  const lockKeyOf = (event: EngineV2DomainEventLike) => governanceLockIdentity(input.links ?? [], event).lockKey;
  let earnedExpected = 0n;
  // What each claim still owes to earned funds; a working copy, the input stays untouched.
  const earnedOwed = new Map([...(input.earnedArrivals ?? new Map<string, ReadonlyMap<string, bigint>>()).entries()]
    .map(([eventId, tokens]) => [eventId, new Map(tokens)] as const));
  for (const tokens of earnedOwed.values()) for (const amount of tokens.values()) earnedExpected += amount;

  const addFreeFunds = (tokenAddress: string | null, amount: bigint, balanceBacked: boolean, earned?: { origin: string | null; arrival?: number }) => {
    if (!tokenAddress || amount <= 0n) return;
    freeFunds.push({
      // AERO a lock gives back keeps the place it had, so sales still follow the order of arrival.
      tokenAddress: tokenAddress.toLowerCase(), openAmount: amount, arrival: earned?.arrival ?? arrivals++, balanceBacked,
      ...(earned ? { earned: true, earnedOrigin: earned.origin } : {}),
    });
  };
  /** An arrival whose AERO a manual deposit earned is split off, so its outflows can be followed. */
  const addArrival = (event: EngineV2DomainEventLike, tokenAddress: string | null, amount: bigint, balanceBacked: boolean) => {
    const token = tokenAddress?.toLowerCase() ?? null;
    const owedTokens = event.id ? earnedOwed.get(event.id) : undefined;
    const owed = token ? owedTokens?.get(token) ?? 0n : 0n;
    const earned = owed < amount ? owed : amount;
    if (earned > 0n) {
      addFreeFunds(token, earned, balanceBacked, { origin: event.id ?? null });
      earnedClaimed += earned;
      // Each claim is credited once, even if a token arrives in several movements.
      owedTokens!.set(token!, owed - earned);
    }
    addFreeFunds(token, amount - earned, balanceBacked);
  };

  const changePoolValue = (lot: ResidualLotState, amount: bigint, occurredAt: Date, sign: 1 | -1) => {
    if (!lot.poolId || amount <= 0n) return;
    const value = shareOfUsd(lot.openValueUsdAtEvent, amount, lot.lotAmount);
    residualValueChanges.push({ poolId: lot.poolId, occurredAt, valueUsdDelta: value === null ? null : sign * Number(value) });
  };
  // Swap proceeds that are lots and also part of their token's balance. Withdrawal
  // lots and migrated amounts are not: they are recorded once, as lots.
  const balanceBackedLots = new Set<ResidualLotState>();

  const addResidual = (tokenAddress: string | null, amountRaw: string | null, direction: "in" | "out", reasonCodes: string[]) => {
    const chainId = input.events[0]?.chainId;
    if (!tokenAddress || (chainId !== undefined && isAeroPositionOrLock(chainId, tokenAddress))) return;
    const key = tokenAddress.toLowerCase();
    const current = residualByToken.get(key) ?? { amount: 0n, reasonCodes: new Set<string>() };
    current.amount += asSignedBigInt(amountRaw, direction);
    for (const code of reasonCodes) current.reasonCodes.add(code);
    residualByToken.set(key, current);
  };

  const addResidualLot = (inputLot: {
    event: EngineV2DomainEventLike;
    movement: ReturnType<typeof movementEntries>[number];
    poolId: string | null;
    sourceWithdrawalId: string | null;
    inheritedConsumedByEventIds?: string[];
    inheritedSwapEventIds?: string[];
    inheritedReasonCodes?: string[];
    inheritedOriginalAmount?: bigint;
    inheritedOriginalValueUsdAtEvent?: string | null;
  }) => {
    if (!inputLot.movement.tokenAddress || !inputLot.movement.amountRaw || inputLot.movement.positionOrLockNft) return;
    let amount: bigint;
    try {
      amount = BigInt(inputLot.movement.amountRaw);
    } catch {
      return;
    }
    if (amount <= 0n) return;
    const sourceWithdrawalId = inputLot.sourceWithdrawalId ?? inputLot.event.id ?? null;
    const lot: ResidualLotState = {
      residualId: [
        "residual",
        sourceWithdrawalId ?? inputLot.event.txHash,
        inputLot.poolId ?? "unresolved",
        inputLot.movement.tokenAddress.toLowerCase(),
        residualLots.length,
      ].join(":"),
      poolId: inputLot.poolId,
      sourceWithdrawalId,
      sourceEventId: inputLot.event.id ?? null,
      tokenAddress: inputLot.movement.tokenAddress.toLowerCase(),
      originalAmount: inputLot.inheritedOriginalAmount ?? amount,
      openAmount: amount,
      originalValueUsdAtEvent: inputLot.inheritedOriginalValueUsdAtEvent === undefined
        ? inputLot.movement.valueUsdAtEvent
        : inputLot.inheritedOriginalValueUsdAtEvent,
      openValueUsdAtEvent: inputLot.movement.valueUsdAtEvent,
      lotAmount: amount,
      arrival: arrivals++,
      openedAt: inputLot.event.occurredAt,
      consumedAt: null,
      consumedByEventIds: [...(inputLot.inheritedConsumedByEventIds ?? [])],
      consumedBySwapEventIds: [...(inputLot.inheritedSwapEventIds ?? [])],
      coverageStatus: inputLot.event.coverageStatus,
      reasonCodes: new Set([...(inputLot.inheritedReasonCodes ?? []), ...inputLot.event.reasonCodes]),
    };
    residualLots.push(lot);
    changePoolValue(lot, amount, lot.openedAt, 1);
    return lot;
  };

  /** Spends a token in the order its balances arrived; a deposit spends its own pool's first. */
  const consumeResidualLots = (inputConsumption: {
    event: EngineV2DomainEventLike;
    movement: ReturnType<typeof movementEntries>[number];
    preferredPoolId?: string | null;
    markSwap: boolean;
    /** The event also debits the token balance itself. */
    debitsBalance: boolean;
    /** What the outflow is, for earned AERO (spec 018 FR-012). */
    purpose: EarnedAeroPurpose;
  }): Consumption[] => {
    if (!inputConsumption.movement.tokenAddress) return [];
    let remaining = parseAmount(inputConsumption.movement.amountRaw);
    if (remaining <= 0n) return [];
    const movementTotal = remaining;
    const tokenAddress = inputConsumption.movement.tokenAddress.toLowerCase();
    const preferred = inputConsumption.preferredPoolId ?? null;
    const queue = [
      ...residualLots.map((lot) => ({ lot, funds: null, arrival: lot.arrival })),
      ...freeFunds.map((funds) => ({ lot: null, funds, arrival: funds.arrival })),
    ]
      .filter((entry) => (entry.lot ?? entry.funds).tokenAddress === tokenAddress && (entry.lot ?? entry.funds).openAmount > 0n)
      .sort((left, right) =>
        Number(Boolean(preferred) && right.lot?.poolId === preferred) - Number(Boolean(preferred) && left.lot?.poolId === preferred)
        || left.arrival - right.arrival);

    const consumed: Consumption[] = [];
    for (const entry of queue) {
      if (remaining <= 0n) break;
      const source = entry.lot ?? entry.funds;
      const amount = source.openAmount < remaining ? source.openAmount : remaining;
      source.openAmount -= amount;
      remaining -= amount;
      const lot = entry.lot;
      const earned = Boolean(source.earned);
      consumed.push({ lot, amount, valueUsdAtEvent: inputConsumption.movement.valueUsdAtEvent, earned } as Consumption);
      if (earned) {
        earnedOutflows.push({
          eventId: inputConsumption.event.id ?? null,
          txHash: inputConsumption.event.txHash,
          occurredAt: inputConsumption.event.occurredAt,
          purpose: inputConsumption.purpose,
          tokenAddress,
          amountRaw: amount.toString(),
          // A plain transfer out is a withdrawal, sold at the price stored for the transfer time: the
          // movement's own value, already priced from the price store. No stored price, no proceeds.
          proceedsUsd: inputConsumption.purpose === "cash_out" && !inputConsumption.movement.priceStale
            ? shareOfUsd(inputConsumption.movement.valueUsdAtEvent, amount, movementTotal)
            : null,
          claimEventId: source.earnedOrigin ?? null,
          arrival: entry.arrival,
        });
      }
      // The token balance holds only balance-backed sources: spending one debits it once,
      // spending what it never held (a withdrawal lot, a migration, income) leaves it as it was.
      const backed = lot ? balanceBackedLots.has(lot) : entry.funds!.balanceBacked;
      if (backed !== inputConsumption.debitsBalance) addResidual(tokenAddress, amount.toString(), backed ? "out" : "in", []);
      if (!lot) continue;
      changePoolValue(lot, amount, inputConsumption.event.occurredAt, -1);
      if (inputConsumption.event.id && !lot.consumedByEventIds.includes(inputConsumption.event.id)) {
        lot.consumedByEventIds.push(inputConsumption.event.id);
      }
      if (inputConsumption.markSwap && inputConsumption.event.id && !lot.consumedBySwapEventIds.includes(inputConsumption.event.id)) {
        lot.consumedBySwapEventIds.push(inputConsumption.event.id);
      }
      if (lot.openAmount === 0n) lot.consumedAt = inputConsumption.event.occurredAt;
    }
    return consumed;
  };

  /**
   * A swap only reassigns balances: what came from a pool's idle balance stays with
   * that pool when the received token is one of its pair, and leaves it otherwise.
   */
  const assignSwapProceeds = (
    event: EngineV2DomainEventLike,
    movements: ReturnType<typeof movementEntries>,
    spent: Array<{ movement: ReturnType<typeof movementEntries>[number]; consumed: Consumption[] }>,
  ) => {
    // One source per withdrawal, so each keeps its own capital when the proceeds are redeployed.
    const sources = new Map<string, { lot: ResidualLotState; amount: bigint; originValueUsd: string | null }>();
    for (const { consumed } of spent) {
      for (const entry of consumed) {
        if (!entry.lot?.poolId || !entry.lot.sourceWithdrawalId) continue;
        const key = `${entry.lot.poolId}|${entry.lot.sourceWithdrawalId}`;
        const current = sources.get(key);
        // Withdrawal value of the part this swap spent, unknown once any part is unpriced.
        const spentValue = shareOfUsd(entry.lot.originalValueUsdAtEvent, entry.amount, entry.lot.lotAmount);
        sources.set(key, {
          lot: current?.lot ?? entry.lot,
          amount: (current?.amount ?? 0n) + entry.amount,
          originValueUsd: spentValue === null || (current && current.originValueUsd === null)
            ? null
            : addDecimal(current?.originValueUsd ?? "0", spentValue),
        });
      }
    }

    // Different spent tokens have no common unit to split by: only a swap fed
    // entirely by one pool keeps that pool. Several transfers of one token are one spend.
    const spentTokens = new Set(spent.map(({ movement }) => movement.tokenAddress?.toLowerCase()));
    let total = spentTokens.size === 1 ? spent.reduce((sum, { movement }) => sum + parseAmount(movement.amountRaw), 0n) : 0n;
    if (spentTokens.size > 1) {
      const pools = new Set([...sources.values()].map((source) => source.lot.poolId));
      const wholly = pools.size === 1 && spent.every(({ movement, consumed }) =>
        consumed.every((entry) => entry.lot?.poolId && pools.has(entry.lot.poolId) && entry.lot.sourceWithdrawalId)
        && consumed.reduce((sum, entry) => sum + entry.amount, 0n) === parseAmount(movement.amountRaw));
      if (wholly) {
        // Amounts of different tokens cannot be weighed against each other, so their
        // proceeds stay together under the first withdrawal.
        const [first, ...rest] = [...sources.entries()];
        if (rest.some(([, source]) => source.lot.tokenAddress !== first![1].lot.tokenAddress)) {
          for (const [key, source] of rest) {
            first![1].amount += source.amount;
            first![1].originValueUsd = first![1].originValueUsd === null || source.originValueUsd === null
              ? null
              : addDecimal(first![1].originValueUsd, source.originValueUsd);
            sources.delete(key);
          }
        }
        total = [...sources.values()].reduce((sum, source) => sum + source.amount, 0n);
      }
    }

    // One entry per received token, however many transfers delivered it.
    const received = new Map<string, (typeof movements)[number]>();
    for (const item of movements) {
      if (item.direction !== "in" || parseAmount(item.amountRaw) <= 0n || !item.tokenAddress || item.positionOrLockNft) continue;
      const key = item.tokenAddress.toLowerCase();
      const current = received.get(key);
      received.set(key, !current ? item : {
        ...current,
        amountRaw: (parseAmount(current.amountRaw) + parseAmount(item.amountRaw)).toString(),
        valueUsdAtEvent: current.valueUsdAtEvent === null || item.valueUsdAtEvent === null
          ? null
          : addDecimal(current.valueUsdAtEvent, item.valueUsdAtEvent),
      });
    }
    const proceeds = [...received.values()];
    for (const movement of proceeds) {
      const amountIn = parseAmount(movement.amountRaw);
      let kept = 0n;
      for (const source of total > 0n ? sources.values() : []) {
        const poolId = source.lot.poolId!;
        if (!tokensByPoolId.get(poolId)?.has(movement.tokenAddress!.toLowerCase())) continue;
        const amount = (amountIn * source.amount) / total;
        const lot = addResidualLot({
          event,
          movement: { ...movement, amountRaw: amount.toString(), valueUsdAtEvent: shareOfUsd(movement.valueUsdAtEvent, amount, amountIn) },
          poolId,
          sourceWithdrawalId: source.lot.sourceWithdrawalId,
          inheritedConsumedByEventIds: source.lot.consumedByEventIds,
          inheritedSwapEventIds: source.lot.consumedBySwapEventIds,
          inheritedReasonCodes: [...source.lot.reasonCodes],
          inheritedOriginalAmount: source.lot.originalAmount,
          // Nothing says how the withdrawal's value splits across several received tokens.
          inheritedOriginalValueUsdAtEvent: proceeds.length === 1 ? source.originValueUsd : null,
        });
        if (!lot) continue;
        balanceBackedLots.add(lot);
        kept += amount;
      }
      addFreeFunds(movement.tokenAddress!, amountIn - kept, true);
    }
  };

  /**
   * Earned AERO a swap spent counts at its share of what the swap received (spec 018 FR-012).
   * Only a swap that spent one token and received one priced token can be split that way;
   * several received tokens leave the proceeds unknown (spec 018 Open decision 3).
   */
  const priceEarnedSwap = (
    event: EngineV2DomainEventLike,
    movements: ReturnType<typeof movementEntries>,
    spent: Array<{ movement: ReturnType<typeof movementEntries>[number]; consumed: Consumption[] }>,
  ) => {
    const flows = earnedOutflows.filter((flow) => flow.purpose === "swap" && flow.eventId === (event.id ?? null) && flow.txHash === event.txHash);
    if (flows.length === 0) return;
    const received = movements.filter((movement) => movement.direction === "in");
    const spentTotal = spent.length === 1 ? parseAmount(spent[0]!.movement.amountRaw) : 0n;
    if (spentTotal <= 0n || received.length !== 1 || received[0]!.valueUsdAtEvent === null) return;
    const proceedsUsd = received[0]!.valueUsdAtEvent;
    for (const flow of flows) flow.proceedsUsd = shareOfUsd(proceedsUsd, BigInt(flow.amountRaw), spentTotal);
  };

  /**
   * Legacy AERO and AERO are one economic asset only from an evidenced 1:1
   * `liquid_migrated` event: open lots change token and keep their origin.
   */
  const migrateResidualToken = (event: EngineV2DomainEventLike, movements: ReturnType<typeof movementEntries>) => {
    const metadata = asRecord(event.metadataJson);
    const from = asString(metadata.fromTokenAddress)?.toLowerCase();
    const to = asString(metadata.toTokenAddress)?.toLowerCase();
    const spent = movements.find((movement) => movement.direction === "out" && movement.tokenAddress?.toLowerCase() === from);
    if (event.coverageStatus !== "full" || !from || !to || !spent?.amountRaw) return;
    const migrated = BigInt(spent.amountRaw);
    const balance = residualByToken.get(from)?.amount ?? 0n;
    const held = balance > 0n ? balance : 0n;
    let remaining = migrated;
    // The part of the migrated lots that the balance also holds.
    let fromBackedLots = 0n;
    for (const lot of [...residualLots]) {
      if (remaining <= 0n) break;
      if (lot.openAmount <= 0n || lot.tokenAddress !== from) continue;
      if (balanceBackedLots.has(lot)) fromBackedLots += lot.openAmount < remaining ? lot.openAmount : remaining;
      if (lot.openAmount === lot.originalAmount && lot.openAmount <= remaining) {
        remaining -= lot.openAmount;
        lot.tokenAddress = to;
        balanceBackedLots.delete(lot);
        continue;
      }
      // Part of a lot has no basis of its own, so none is prorated.
      const amount = lot.openAmount < remaining ? lot.openAmount : remaining;
      changePoolValue(lot, amount, event.occurredAt, -1);
      lot.openAmount -= amount;
      remaining -= amount;
      if (lot.openAmount === 0n) lot.consumedAt = event.occurredAt;
      if (event.id) lot.consumedByEventIds.push(event.id);
      residualLots.push({
        ...lot,
        residualId: `${lot.residualId}:migrated:${residualLots.length}`,
        tokenAddress: to,
        originalAmount: amount,
        openAmount: amount,
        lotAmount: amount,
        originalValueUsdAtEvent: null,
        openValueUsdAtEvent: null,
        consumedAt: null,
        consumedByEventIds: [],
        consumedBySwapEventIds: [...lot.consumedBySwapEventIds],
        reasonCodes: new Set(lot.reasonCodes),
      });
      changePoolValue(residualLots.at(-1)!, amount, event.occurredAt, 1);
    }
    // Free funds supply only what the pool lots did not.
    let freeRemaining = remaining;
    // What free funds supplied, in their arrival order: earned AERO stays earned in the new
    // token, and its place in that order is kept (spec 018 FR-012).
    const supplied: Array<{ amount: bigint; earned: boolean; origin: string | null }> = [];
    for (const funds of [...freeFunds].sort((left, right) => left.arrival - right.arrival)) {
      if (freeRemaining <= 0n) break;
      if (funds.openAmount <= 0n || funds.tokenAddress !== from) continue;
      const amount = funds.openAmount < freeRemaining ? funds.openAmount : freeRemaining;
      funds.openAmount -= amount;
      freeRemaining -= amount;
      const earned = Boolean(funds.earned);
      const origin = earned ? funds.earnedOrigin ?? null : null;
      const last = supplied.at(-1);
      if (last && last.earned === earned && last.origin === origin) last.amount += amount;
      else supplied.push({ amount, earned, origin });
    }
    // What no lot supplied comes from the balance that is not already one of those lots.
    const fromLots = migrated - remaining;
    const unlotted = held > fromBackedLots ? held - fromBackedLots : 0n;
    const balanceOnly = unlotted < remaining ? unlotted : remaining;
    // Only what existed moves: the old token never goes negative.
    const debit = fromBackedLots + balanceOnly;
    const balanceReasons = [...(residualByToken.get(from)?.reasonCodes ?? [])];
    addResidual(from, (debit < held ? debit : held).toString(), "out", event.reasonCodes);
    const addLot = (amount: bigint, reasonCodes: string[], coverageStatus: string, earned: boolean, origin: string | null) => {
      if (amount <= 0n) return;
      addResidualLot({
        event,
        movement: { direction: "in", tokenAddress: to, amountRaw: amount.toString(), valueUsdAtEvent: null },
        poolId: null,
        sourceWithdrawalId: event.id ?? null,
        inheritedReasonCodes: reasonCodes,
      });
      const lot = residualLots.at(-1)!;
      lot.coverageStatus = coverageStatus;
      if (earned) {
        lot.earned = true;
        lot.earnedOrigin = origin;
      }
    };
    // New lots follow what was supplied, in order; what free funds did not supply is not earned.
    const addMigrationLot = (amount: bigint, reasonCodes: string[], coverageStatus: string) => {
      const parts: Array<{ amount: bigint; earned: boolean; origin: string | null }> = [];
      const take = (part: bigint, earned: boolean, origin: string | null) => {
        const last = parts.at(-1);
        if (last && last.earned === earned && last.origin === origin) last.amount += part;
        else parts.push({ amount: part, earned, origin });
      };
      let left = amount;
      while (left > 0n && supplied.length > 0) {
        const segment = supplied[0]!;
        const part = segment.amount < left ? segment.amount : left;
        take(part, segment.earned, segment.origin);
        segment.amount -= part;
        left -= part;
        if (segment.amount === 0n) supplied.shift();
      }
      if (left > 0n) take(left, false, null);
      for (const part of parts) addLot(part.amount, reasonCodes, coverageStatus, part.earned, part.origin);
    };
    addMigrationLot(
      balanceOnly,
      [...balanceReasons, "missing_explicit_pool_evidence"],
      balanceReasons.length > 0 ? "partial" : "full",
    );
    addMigrationLot(migrated - fromLots - balanceOnly, [MIGRATION_SOURCE_HISTORY_MISSING_REASON], "partial");
  };

  /**
   * Gas comes out of the wallet's free ETH, newest arrival first, and never out of a
   * pool's idle ETH (user decision 2026-12-11). What free ETH cannot cover still
   * leaves the balance, with a visible reason.
   */
  const payTransactionFee = (fee: EngineV2TransactionFee) => {
    let remaining = parseAmount(fee.feeRaw);
    if (remaining <= 0n) return;
    const newestFirst = freeFunds
      .filter((funds) => funds.tokenAddress === NATIVE_TOKEN_ADDRESS && funds.openAmount > 0n)
      .sort((left, right) => right.arrival - left.arrival);
    for (const funds of newestFirst) {
      if (remaining <= 0n) break;
      const amount = funds.openAmount < remaining ? funds.openAmount : remaining;
      funds.openAmount -= amount;
      remaining -= amount;
      if (funds.balanceBacked) addResidual(NATIVE_TOKEN_ADDRESS, amount.toString(), "out", []);
    }
    const reasonCodes = remaining > 0n ? [GAS_FEE_EXCEEDS_FREE_NATIVE_REASON] : [];
    if (remaining > 0n) addResidual(NATIVE_TOKEN_ADDRESS, remaining.toString(), "out", reasonCodes);
    cashFlows.push({
      eventId: null,
      flowKind: "gas_fee",
      tokenAddress: NATIVE_TOKEN_ADDRESS,
      amountRaw: fee.feeRaw,
      valueUsdAtEvent: null,
      txHash: fee.txHash,
      occurredAt: fee.occurredAt,
      coverageStatus: remaining > 0n ? "partial" : "full",
      reasonCodes,
    });
  };
  // Each transaction's fee is paid once, before its own events and after earlier ones:
  // a cursor walks the fees in time order and a lookup finds the event's own fee.
  const feesByTx = new Map((input.transactionFees ?? []).map((fee) => [fee.txHash.toLowerCase(), fee] as const));
  const feesInOrder = [...feesByTx.values()].sort((left, right) => left.occurredAt.getTime() - right.occurredAt.getTime());
  const paidFees = new Set<EngineV2TransactionFee>();
  let feeCursor = 0;
  const payOnce = (fee: EngineV2TransactionFee | undefined) => {
    if (!fee || paidFees.has(fee)) return;
    paidFees.add(fee);
    payTransactionFee(fee);
  };
  const payFeesDueBefore = (event: EngineV2DomainEventLike | null) => {
    while (feeCursor < feesInOrder.length
      && (!event || feesInOrder[feeCursor]!.occurredAt.getTime() < event.occurredAt.getTime())) {
      payOnce(feesInOrder[feeCursor]);
      feeCursor += 1;
    }
    if (event) payOnce(feesByTx.get(event.txHash.toLowerCase()));
  };

  for (const event of input.events) {
    payFeesDueBefore(event);
    // Excluded transfers (spam, unrecognised assets, no economic effect) stay out of
    // the books; only the gas their transaction cost was paid, above.
    if (event.coverageStatus === EXCLUDED_COVERAGE) continue;
    if (earnedInLock.size > 0 && LOCK_PROVENANCE_BREAKS.test(event.eventType)) {
      const { lockKey, votingEscrowAddress } = governanceLockIdentity(input.links ?? [], event);
      // A merge names its destination as the event's lock and its source as `mergedLockTokenId`.
      const mergedTokenId = asString(asRecord(event.metadataJson).mergedLockTokenId);
      const mergedKey = mergedTokenId && votingEscrowAddress ? `${event.chainId}:${votingEscrowAddress.toLowerCase()}:${mergedTokenId}` : null;
      for (const key of [lockKey, mergedKey]) {
        const pieces = key ? earnedInLock.get(key) : undefined;
        if (key && pieces) {
          earnedInLock.delete(key);
          loseLockedPieces(pieces);
        }
      }
    }
    // A Relay join consumes its source stake, and a reallocation moves AERO between the stakes it names:
    // the earned AERO those locks held can no longer be told apart.
    if (earnedInLock.size > 0 && (event.eventType === "governance_relay_join" || event.eventType === "governance_stake_reallocation")) {
      const metadata = asRecord(event.metadataJson);
      const escrow = governanceLockIdentity(input.links ?? [], event).votingEscrowAddress;
      const keyOf = (tokenId: unknown) => (typeof tokenId === "string" && tokenId && escrow ? `${event.chainId}:${escrow.toLowerCase()}:${tokenId}` : null);
      const keys = event.eventType === "governance_relay_join"
        ? [governanceLockIdentity(input.links ?? [], event).lockKey, keyOf(metadata.relaySourceTokenId)]
        : (Array.isArray(metadata.sourceStakes) ? metadata.sourceStakes : []).map((stake) => keyOf(asRecord(stake).tokenId));
      for (const key of keys) {
        const pieces = key ? earnedInLock.get(key) : undefined;
        if (key && pieces) {
          earnedInLock.delete(key);
          loseLockedPieces(pieces);
        }
      }
    }
    const movements = movementEntries(event);
    if (MIGRATION_EVENT_TYPES.has(event.eventType)) {
      if (event.eventType === "liquid_migrated") migrateResidualToken(event, movements);
      continue;
    }
    const eventPoolIds = poolIdsForEvent(input.links ?? [], event);
    const bridgeIn = event.eventType === "bridge_transfer_in";
    if (bridgeIn || event.eventType.startsWith("cash_in") || event.eventType === "native_transfer_in") {
      // A cash-in only credits inbound movements; an outbound leg in the same
      // transaction is never turned into an inflow.
      const inbound = movements.length
        ? movements.filter((movement) => movement.direction === "in")
        : [{ direction: "in" as const, tokenAddress: null, amountRaw: null, valueUsdAtEvent: null }];
      for (const movement of inbound) {
        cashFlows.push({
          eventId: event.id ?? null,
          flowKind: bridgeIn ? "bridge_in" : "cash_in",
          tokenAddress: movement.tokenAddress,
          amountRaw: movement.amountRaw,
          valueUsdAtEvent: movement.valueUsdAtEvent,
          txHash: event.txHash,
          occurredAt: event.occurredAt,
          coverageStatus: event.coverageStatus,
          reasonCodes: event.reasonCodes,
        });
        addResidual(movement.tokenAddress, movement.amountRaw, "in", event.reasonCodes);
        addFreeFunds(movement.tokenAddress, parseAmount(movement.amountRaw), true);
      }
      continue;
    }
    // The message fee of the wallet's own cross-chain call leaves with its bridge flow.
    const bridgeOut = event.eventType === "bridge_transfer_out" || event.eventType === "bridge_remote_call";
    if (bridgeOut || event.eventType.startsWith("cash_out") || event.eventType === "native_transfer_out") {
      const outbound = movements.length
        ? movements.filter((movement) => movement.direction === "out")
        : [{ direction: "out" as const, tokenAddress: null, amountRaw: null, valueUsdAtEvent: null }];
      for (const movement of outbound) {
        cashFlows.push({
          eventId: event.id ?? null,
          flowKind: bridgeOut ? "bridge_out" : "cash_out",
          tokenAddress: movement.tokenAddress,
          amountRaw: movement.amountRaw,
          valueUsdAtEvent: movement.valueUsdAtEvent,
          txHash: event.txHash,
          occurredAt: event.occurredAt,
          coverageStatus: event.coverageStatus,
          reasonCodes: event.reasonCodes,
        });
        addResidual(movement.tokenAddress, movement.amountRaw, "out", event.reasonCodes);
        consumeResidualLots({ event, movement, markSwap: false, debitsBalance: true, purpose: bridgeOut ? "bridge_out" : "cash_out" });
      }
      continue;
    }
    if (event.eventFamily === "swap" || event.eventType.startsWith("swap")) {
      const spent = movements
        .filter((movement) => movement.direction === "out")
        .map((movement) => ({
          movement,
          consumed: consumeResidualLots({ event, movement, markSwap: true, debitsBalance: true, purpose: "swap" }),
        }));
      priceEarnedSwap(event, movements, spent);
      for (const movement of movements) {
        const flowKind = movement.direction === "in" ? "swap_in" : "swap_out";
        cashFlows.push({
          eventId: event.id ?? null,
          flowKind,
          tokenAddress: movement.tokenAddress,
          amountRaw: movement.amountRaw,
          valueUsdAtEvent: movement.valueUsdAtEvent,
          txHash: event.txHash,
          occurredAt: event.occurredAt,
          coverageStatus: event.coverageStatus,
          reasonCodes: event.reasonCodes,
        });
        addResidual(movement.tokenAddress, movement.amountRaw, movement.direction, event.reasonCodes);
      }
      assignSwapProceeds(event, movements, spent);
      if (movements.length === 0) {
        cashFlows.push({
          eventId: event.id ?? null,
          flowKind: "unresolved",
          tokenAddress: null,
          amountRaw: null,
          valueUsdAtEvent: null,
          txHash: event.txHash,
          occurredAt: event.occurredAt,
          coverageStatus: "unresolved",
          reasonCodes: [...new Set([...event.reasonCodes, "missing_asset_movements"])],
        });
      }
      continue;
    }

    if (isProtocolWithdrawal(event)) {
      const poolId = eventPoolIds.length === 1 ? eventPoolIds[0]! : null;
      for (const movement of movements.filter((item) => item.direction === "in")) {
        addResidualLot({
          event,
          movement,
          poolId,
          sourceWithdrawalId: event.id ?? null,
        });
      }
      continue;
    }

    if (isProtocolDeployment(event)) {
      const poolId = eventPoolIds.length === 1 ? eventPoolIds[0]! : null;
      for (const movement of movements.filter((item) => item.direction === "out")) {
        const consumed = consumeResidualLots({ event, movement, preferredPoolId: poolId, markSwap: false, debitsBalance: false, purpose: "deployment" });
        for (const entry of consumed) {
          if (!entry.lot?.poolId || !poolId || entry.lot.poolId !== poolId || !entry.lot.sourceWithdrawalId || !event.id) {
            continue;
          }
          const rebalanceId = `rebalance:${entry.lot.sourceWithdrawalId}:${event.id}`;
          const current = rebalances.get(rebalanceId);
          // Every token leg adds up; only the part redeployed counts on both sides.
          const plus = (total: string | null | undefined, value: string | null) =>
            total === null || value === null ? null : addDecimal(total ?? "0", value);
          const withdrawnCapitalUsd = plus(current?.withdrawnCapitalUsd,
            shareOfUsd(entry.lot.originalValueUsdAtEvent, entry.amount, entry.lot.lotAmount));
          const redeployedCapitalUsd = plus(current?.redeployedCapitalUsd,
            shareOfUsd(entry.valueUsdAtEvent, entry.amount, parseAmount(movement.amountRaw)));
          rebalances.set(rebalanceId, {
            rebalanceId,
            poolId,
            sourceWithdrawalId: entry.lot.sourceWithdrawalId,
            withdrawalEventId: entry.lot.sourceEventId,
            swapEventIds: [...new Set([...(current?.swapEventIds ?? []), ...entry.lot.consumedBySwapEventIds])],
            depositEventId: event.id,
            withdrawnCapitalUsd,
            redeployedCapitalUsd,
            capitalDeltaUsd: subtractStringNumbers(withdrawnCapitalUsd, redeployedCapitalUsd),
            occurredAt: event.occurredAt,
            txHash: event.txHash,
            coverageStatus: event.coverageStatus === "full" && entry.lot.coverageStatus === "full" ? "full" : "partial",
            confidence: event.confidence,
            reasonCodes: [...new Set([...entry.lot.reasonCodes, ...event.reasonCodes])],
          });
        }
      }
      continue;
    }

    if (LOCK_FUNDING_EVENT_TYPES.has(event.eventType)) {
      const before = earnedOutflows.length;
      for (const movement of movements.filter((item) => item.direction === "out")) {
        consumeResidualLots({ event, movement, markSwap: false, debitsBalance: false, purpose: "lock" });
      }
      const pieces = earnedOutflows.slice(before).map((flow): LockedPiece => ({
        tokenAddress: flow.tokenAddress, amount: BigInt(flow.amountRaw), claim: flow.claimEventId, arrival: flow.arrival ?? 0,
      }));
      if (pieces.length > 0) {
        const lockKey = lockKeyOf(event);
        if (!lockKey) loseLockedPieces(pieces);
        else earnedInLock.set(lockKey, [...(earnedInLock.get(lockKey) ?? []), ...pieces]);
      }
      continue;
    }

    // A transaction no rule recognised still moves the balances it was seen to move
    // (F7-T3). It is not income, expense or a swap, and never capital contributed.
    if (isBalanceOnlyEvent(event)) {
      const reasons = [...event.reasonCodes, UNCLASSIFIED_MOVEMENT_REASON];
      for (const movement of movements.filter((item) => !item.positionOrLockNft && !item.nft)) {
        addResidual(movement.tokenAddress, movement.amountRaw, movement.direction, reasons);
        if (movement.direction === "out") consumeResidualLots({ event, movement, markSwap: false, debitsBalance: true, purpose: "unclassified" });
        else addArrival(event, movement.tokenAddress, parseAmount(movement.amountRaw), true);
      }
      continue;
    }

    // Whatever left the wallet in any other way is spent too, in the same order.
    for (const movement of movements.filter((item) => item.direction === "out" && !item.positionOrLockNft)) {
      consumeResidualLots({ event, movement, markSwap: false, debitsBalance: false, purpose: "other" });
    }

    // A withdrawn lock gives back the earned AERO it holds, still earned and still from the same claims.
    const withdrawing = event.eventType === "governance_lock_withdraw" && earnedInLock.size > 0;
    const withdrawnLock = withdrawing ? lockKeyOf(event) : null;
    // Pieces in the order they arrived: what a lock gives back is its oldest AERO first.
    const lockedEarned = withdrawnLock ? [...(earnedInLock.get(withdrawnLock) ?? [])].sort((left, right) => left.arrival - right.arrival) : [];
    if (withdrawnLock) earnedInLock.delete(withdrawnLock);
    // A withdrawal whose lock is not identified cannot say which lock gave the AERO back.
    if (withdrawing && !withdrawnLock) {
      for (const pieces of earnedInLock.values()) loseLockedPieces(pieces);
      earnedInLock.clear();
    }

    // Income and every other arrival belong to no pool.
    for (const movement of movements.filter((item) => item.direction === "in" && !item.positionOrLockNft)) {
      const amount = parseAmount(movement.amountRaw);
      const token = movement.tokenAddress?.toLowerCase() ?? null;
      let unrestored = amount;
      for (const piece of lockedEarned) {
        if (unrestored <= 0n) break;
        if (!token || piece.tokenAddress !== token || piece.amount <= 0n) continue;
        const restored = piece.amount < unrestored ? piece.amount : unrestored;
        piece.amount -= restored;
        unrestored -= restored;
        addFreeFunds(token, restored, false, { origin: piece.claim, arrival: piece.arrival });
        earnedOutflows.push({
          eventId: event.id ?? null,
          txHash: event.txHash,
          occurredAt: event.occurredAt,
          purpose: "unlock",
          tokenAddress: token,
          amountRaw: restored.toString(),
          proceedsUsd: null,
          claimEventId: piece.claim,
          arrival: piece.arrival,
        });
      }
      addArrival(event, movement.tokenAddress, unrestored, false);
    }
    // Earned AERO the withdrawal did not give back left the lock some other way: no trace.
    loseLockedPieces(lockedEarned.filter((piece) => piece.amount > 0n));
  }

  payFeesDueBefore(null);

  const residualLotProjections = residualLots
    .map((lot): EngineV2ResidualLotProjection => ({
      residualId: lot.residualId,
      poolId: lot.poolId,
      sourceWithdrawalId: lot.sourceWithdrawalId,
      sourceEventId: lot.sourceEventId,
      tokenAddress: lot.tokenAddress,
      originalAmountRaw: lot.originalAmount.toString(),
      openAmountRaw: lot.openAmount.toString(),
      originalValueUsdAtEvent: lot.originalValueUsdAtEvent,
      openValueUsdAtEvent: shareOfUsd(lot.openValueUsdAtEvent, lot.openAmount, lot.lotAmount),
      status: lot.openAmount === 0n ? "consumed" : "open",
      openedAt: lot.openedAt,
      consumedAt: lot.consumedAt,
      consumedByEventIds: asStringArray(lot.consumedByEventIds),
      coverageStatus: lot.coverageStatus,
      reasonCodes: [...lot.reasonCodes],
    }));

  const residualInventory = residualLotProjections
    .filter((lot) => lot.status === "open" && lot.openAmountRaw !== "0")
    .map((lot): EngineV2ResidualInventoryProjection => ({
      tokenAddress: lot.tokenAddress,
      amountRaw: lot.openAmountRaw,
      poolId: lot.poolId,
      sourceWithdrawalId: lot.sourceWithdrawalId,
      sourceEventId: lot.sourceEventId,
      status: "open",
      consumedByEventIds: lot.consumedByEventIds,
      valueUsdAtEvent: lot.openValueUsdAtEvent,
      coverageStatus: lot.coverageStatus,
      reasonCodes: lot.reasonCodes,
    }));

  // What the token balance holds beyond its balance-backed open lots belongs to no
  // pool: it is published beside the lots, never inside them (F7-T3).
  const backedOpenByToken = new Map<string, bigint>();
  for (const lot of balanceBackedLots) {
    if (lot.openAmount > 0n) backedOpenByToken.set(lot.tokenAddress, (backedOpenByToken.get(lot.tokenAddress) ?? 0n) + lot.openAmount);
  }
  for (const [tokenAddress, item] of residualByToken.entries()) {
    const unallocated = item.amount - (backedOpenByToken.get(tokenAddress) ?? 0n);
    if (unallocated === 0n) continue;
    residualInventory.push({
      tokenAddress,
      amountRaw: unallocated.toString(),
      poolId: null,
      sourceWithdrawalId: null,
      sourceEventId: null,
      status: "open",
      consumedByEventIds: [],
      valueUsdAtEvent: null,
      coverageStatus: item.reasonCodes.size > 0 ? "partial" : "full",
      reasonCodes: [...item.reasonCodes, "missing_explicit_pool_evidence"],
    });
  }

  // Everything of each token still held by the books, in the order it arrived.
  const held = [
    ...residualLots.filter((lot) => lot.openAmount > 0n).map((lot) => ({ lot, tokenAddress: lot.tokenAddress, amount: lot.openAmount, arrival: lot.arrival })),
    ...freeFunds.filter((funds) => funds.openAmount > 0n).map((funds) => ({ lot: null, tokenAddress: funds.tokenAddress, amount: funds.openAmount, arrival: funds.arrival })),
  ].sort((left, right) => left.arrival - right.arrival);
  const bookedByToken = new Map<string, bigint>();
  for (const item of held) bookedByToken.set(item.tokenAddress, (bookedByToken.get(item.tokenAddress) ?? 0n) + item.amount);
  const aheadByToken = new Map<string, bigint>();
  const idleLots: EngineV2IdleLotProjection[] = [];
  for (const item of held) {
    const ahead = aheadByToken.get(item.tokenAddress) ?? 0n;
    aheadByToken.set(item.tokenAddress, ahead + item.amount);
    if (!item.lot?.poolId) continue;
    idleLots.push({
      poolId: item.lot.poolId,
      tokenAddress: item.tokenAddress,
      amountRaw: item.amount.toString(),
      aheadRaw: ahead.toString(),
      walletBookedRaw: bookedByToken.get(item.tokenAddress)!.toString(),
      valueUsd: shareOfUsd(item.lot.openValueUsdAtEvent, item.lot.openAmount, item.lot.lotAmount),
    });
  }

  const heldByToken = new Map<string, bigint>();
  for (const source of [...residualLots, ...freeFunds]) {
    if (source.earned && source.openAmount > 0n) heldByToken.set(source.tokenAddress, (heldByToken.get(source.tokenAddress) ?? 0n) + source.openAmount);
  }
  const heldByClaim = new Map<string, { claimEventId: string | null; tokenAddress: string; amount: bigint }>();
  for (const source of [...residualLots, ...freeFunds]) {
    if (!source.earned || source.openAmount <= 0n) continue;
    const claimEventId = source.earnedOrigin ?? null;
    const key = `${claimEventId ?? ""}|${source.tokenAddress}`;
    const entry = heldByClaim.get(key) ?? { claimEventId, tokenAddress: source.tokenAddress, amount: 0n };
    entry.amount += source.openAmount;
    heldByClaim.set(key, entry);
  }
  const groupByClaim = (groups: Iterable<LockedPiece[]>) => {
    const byClaim = new Map<string, { claimEventId: string | null; tokenAddress: string; amountRaw: bigint }>();
    for (const pieces of groups) {
      for (const piece of pieces) {
        if (piece.amount <= 0n) continue;
        const key = `${piece.claim ?? ""}|${piece.tokenAddress}`;
        const entry = byClaim.get(key) ?? { claimEventId: piece.claim, tokenAddress: piece.tokenAddress, amountRaw: 0n };
        entry.amountRaw += piece.amount;
        byClaim.set(key, entry);
      }
    }
    return [...byClaim.values()].map((entry) => ({ ...entry, amountRaw: entry.amountRaw.toString() }));
  };
  const earnedHeld = [...heldByToken.values()].reduce((total, amount) => total + amount, 0n);
  const earnedAero: EarnedAeroProjection = {
    claimedRaw: earnedClaimed.toString(),
    heldRaw: earnedHeld.toString(),
    heldByTokenRaw: Object.fromEntries([...heldByToken].map(([token, amount]) => [token, amount.toString()])),
    heldClaims: [...heldByClaim.values()].map((entry) => ({ claimEventId: entry.claimEventId, tokenAddress: entry.tokenAddress, amountRaw: entry.amount.toString() })),
    lockedClaims: groupByClaim(earnedInLock.values()),
    lockUnresolvedClaims: groupByClaim([earnedLockLost]),
    outflows: earnedOutflows,
    reasonCodes: earnedAeroReasonCodes({
      outflows: earnedOutflows,
      untracked: earnedClaimed < earnedExpected,
      lockUnresolved: earnedLockUnresolved,
    }),
  };

  return {
    earnedAero,
    idleLots,
    cashFlows,
    residualInventory,
    residualLots: residualLotProjections,
    residualValueChanges,
    rebalances: [...rebalances.values()],
  };
}
