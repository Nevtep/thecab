/** Shared shapes and log readers of the Aero classifiers. */
import { ZERO_ADDRESS, type MoralisDecodedTransaction } from "@/server/analysis/decoded-history";
import { extractCanonicalMovements } from "@/server/analysis/engine-v2/canonicalization/canonical-movements";
import { lookupProtocolContract } from "@/server/protocols/registry";

import type { EngineV2Classification, EngineV2EventMovement } from "./base-classifiers";

export type Movement = ReturnType<typeof extractCanonicalMovements>[number];
export type Amounts = [bigint, bigint];

export type Draft = {
  eventType: string;
  eventFamily: string;
  /** Log index of the evidence, which is the execution order. */
  order: number;
  reasons: string[];
  movements: EngineV2EventMovement[];
  /** Quantities this operation moved that cannot be booked; they still explain wallet flows. */
  unbooked?: EngineV2EventMovement[];
  metadata: Record<string, unknown>;
  unresolved?: boolean;
};

/** One `IncreaseLiquidity` or `Collect` log of a position. */
export type PositionEvent = { amounts: Amounts; order: number };

export type Position = {
  manager: string;
  tokenId: string;
  increase: Amounts | null;
  decrease: Amounts | null;
  collect: Amounts | null;
  /** Liquidity added minus removed here; null when a log does not say how much. */
  liquidityDelta: bigint | null;
  /** Decreases and collects in log order: what is owed changes between them. */
  steps: Array<{ kind: "decrease" | "collect"; amounts: Amounts }>;
  /** Increases and collects one by one: each has its own token transfers. */
  increases: PositionEvent[];
  collects: PositionEvent[];
  /** Recipients named by the `Collect` logs. */
  collectRecipients: string[];
  increaseOrder: number;
  decreaseOrder: number;
  collectOrder: number;
  minted: Movement | null;
  burned: Movement | null;
  /** Last recipient of the NFT inside this transaction. */
  owner: string | null;
};

export const logIndexOf = (movement: Movement) => Number((movement.evidenceJson as { logIndex?: unknown })?.logIndex ?? 0);

export function toEventMovement(movement: Movement): EngineV2EventMovement {
  return {
    direction: movement.direction ?? undefined,
    tokenAddress: movement.tokenAddress ?? null,
    tokenId: movement.tokenId ?? null,
    amountRaw: movement.amountRaw ?? null,
    valueUsdAtEvent: null,
    movementKind: movement.movementKind!,
    assetType: movement.assetType,
  };
}

/** A quantity of an operation, read from protocol logs, seen from the wallet. */
export function quantity(direction: "in" | "out", tokenAddress: string, amount: bigint): EngineV2EventMovement {
  return {
    direction,
    tokenAddress,
    tokenId: null,
    amountRaw: amount.toString(),
    valueUsdAtEvent: null,
    movementKind: "transfer",
    assetType: "erc20",
  };
}

export function toClassification(draft: Draft, evidence: Record<string, unknown>): EngineV2Classification {
  const reasons = [...new Set(draft.reasons)];
  const coverageStatus = draft.unresolved ? "unresolved" : reasons.length > 0 ? "partial" : "full";
  return {
    eventType: draft.eventType,
    eventFamily: draft.eventFamily,
    coverageStatus,
    confidence: coverageStatus === "full" ? "high" : coverageStatus === "partial" ? "medium" : "none",
    reasonCodes: reasons,
    evidence: { ...evidence, ...(draft.metadata.tokenId ? { tokenId: draft.metadata.tokenId } : {}) },
    metadataJson: draft.metadata,
    movements: draft.movements,
  };
}

export function readPositions(input: { tx: MoralisDecodedTransaction; chainId: number; movements: Movement[] }) {
  const positions = new Map<string, Position>();
  const positionOf = (manager: string, tokenId: string) => {
    const key = `${manager}:${tokenId}`;
    const position = positions.get(key) ?? {
      manager, tokenId, increase: null, decrease: null, collect: null, liquidityDelta: 0n, steps: [], increases: [], collects: [], collectRecipients: [],
      increaseOrder: 0, decreaseOrder: 0, collectOrder: 0, minted: null, burned: null, owner: null,
    };
    positions.set(key, position);
    return position;
  };
  const isManager = (address: string | null | undefined) =>
    lookupProtocolContract(input.chainId, address)?.role === "position_manager";

  for (const [index, log] of (input.tx.logs ?? []).entries()) {
    const manager = log.address?.toLowerCase();
    const label = log.decoded_event?.label;
    if (!manager || !isManager(manager)) continue;
    if (label !== "IncreaseLiquidity" && label !== "DecreaseLiquidity" && label !== "Collect") continue;
    const params = new Map((log.decoded_event?.params ?? []).map((param) => [param.name, param.value]));
    const tokenId = params.get("tokenId");
    const amount0 = params.get("amount0");
    const amount1 = params.get("amount1");
    if (!tokenId || !amount0 || !amount1) continue;
    const position = positionOf(manager, tokenId);
    const field = label === "IncreaseLiquidity" ? "increase" : label === "DecreaseLiquidity" ? "decrease" : "collect";
    const previous = position[field] ?? [0n, 0n];
    position[field] = [previous[0] + BigInt(amount0), previous[1] + BigInt(amount1)];
    position[`${field}Order`] = Number(log.log_index ?? index);
    if (field !== "collect") {
      const liquidity = params.get("liquidity");
      position.liquidityDelta = position.liquidityDelta === null || !liquidity
        ? null
        : position.liquidityDelta + (field === "increase" ? BigInt(liquidity) : -BigInt(liquidity));
    }
    const event: PositionEvent = { amounts: [BigInt(amount0), BigInt(amount1)], order: Number(log.log_index ?? index) };
    if (field !== "increase") position.steps.push({ kind: field, amounts: event.amounts });
    if (field !== "decrease") position[`${field}s`].push(event);
    const recipient = params.get("recipient");
    if (field === "collect" && recipient) position.collectRecipients.push(String(recipient).toLowerCase());
  }
  for (const movement of input.movements) {
    if (movement.assetType !== "erc721" || !movement.tokenId || !isManager(movement.tokenAddress)) continue;
    const position = positionOf(movement.tokenAddress!, movement.tokenId);
    if (movement.movementKind === "mint") position.minted = movement;
    if (movement.movementKind === "burn") position.burned = movement;
    position.owner = movement.toAddress ?? null;
  }
  return [...positions.values()];
}

/**
 * `EmissionsClaimed(address,uint256,address,uint256)` of a CL gauge: topics are
 * account, token id and recipient, data is the amount. The gauges are not source
 * verified, so only this exact layout, observed in real claims where the amount
 * is the AERO minted to the wallet and the id is the claimed position, is read.
 */
const CL_EMISSIONS_CLAIMED_TOPIC = "0x7b6bd720815adbeaaaed4fc759e1a535705901f33709fbb33e62ee9a89427bb1";

export type GaugeClaim = { gauge: string; tokenId: string; amount: bigint; order: number };

/** Non-zero claims that registered gauges logged for this wallet. */
export function readGaugeClaims(input: {
  tx: MoralisDecodedTransaction;
  wallet: string;
  /** Every gauge of the Aero catalog. */
  gauges: ReadonlyMap<string, string>;
}): GaugeClaim[] {
  const walletTopic = `0x${input.wallet.slice(2).padStart(64, "0")}`;
  return (input.tx.logs ?? []).flatMap((log, index) => {
    const gauge = log.address?.toLowerCase();
    const data = log.data ?? "0x";
    if (!gauge || log.topic0?.toLowerCase() !== CL_EMISSIONS_CLAIMED_TOPIC || !log.topic2 || data.length !== 66
      || log.topic1?.toLowerCase() !== walletTopic || log.topic3?.toLowerCase() !== walletTopic
      || !input.gauges.has(gauge)) return [];
    const amount = BigInt(data);
    return amount > 0n ? [{ gauge, tokenId: BigInt(log.topic2).toString(), amount, order: Number(log.log_index ?? index) }] : [];
  });
}

export type PositionFlow = {
  /** Token of `amount0` and of `amount1`; null when the logs do not identify it. */
  tokens: [string | null, string | null];
  /** The contract on the other side of those transfers. */
  pool: string | null;
  transfers: Movement[];
  /** Units `amount0` and `amount1` announced beyond what the pool transferred. */
  short: [bigint, bigint];
};

/**
 * The transfers of one position event. The manager emits `IncreaseLiquidity` and
 * `Collect` right after the pool call that moved the tokens, so they are the last
 * ERC-20 transfers before it, one per non-zero amount, all with the same pool.
 * A pool's `token0` is the lower address. Anything else identifies nothing: a
 * transfer is never picked only because its amount matches.
 */
function eventTransfers(movements: Movement[], event: PositionEvent, side: "fromAddress" | "toAddress", excluded: string[], tolerance: bigint) {
  const amounts = event.amounts.filter((amount) => amount > 0n);
  const transfers = movements
    .filter((movement) => movement.assetType === "erc20" && movement.tokenAddress && logIndexOf(movement) < event.order)
    .sort((left, right) => logIndexOf(left) - logIndexOf(right))
    .slice(-amounts.length);
  const pool = transfers[0]?.[side] ?? null;
  if (transfers.length !== amounts.length || !pool || pool === ZERO_ADDRESS || excluded.includes(pool)
    || transfers.some((movement) => movement[side] !== pool)) return null;
  const ordered = [...transfers].sort((left, right) => (left.tokenAddress! < right.tokenAddress! ? -1 : 1));
  if (ordered.length === 2 && ordered[0]!.tokenAddress === ordered[1]!.tokenAddress) return null;
  const byIndex = event.amounts.map((amount) => (amount > 0n ? ordered.shift()! : null));
  const short = byIndex.map((movement, index) => (movement ? event.amounts[index]! - BigInt(movement.amountRaw ?? 0) : 0n));
  if (short.some((difference) => difference < 0n || difference > tolerance)) return null;
  return { pool, tokens: byIndex.map((movement) => movement?.tokenAddress ?? null), transfers, short };
}

/** Tokens and pool of all the events of one kind of a position, each read from its own transfers. */
export function positionFlow(input: {
  movements: Movement[];
  events: PositionEvent[];
  side: "fromAddress" | "toAddress";
  excluded: string[];
  /**
   * Units a transfer may fall short of the logged amount. Only the position manager's
   * `Collect` needs it: it logs what it asked the pool for, and the pool rounds down.
   */
  tolerance?: bigint;
}): PositionFlow {
  const found = input.events
    .filter((event) => event.amounts.some((amount) => amount > 0n))
    .map((event) => ({ event, flow: eventTransfers(input.movements, event, input.side, input.excluded, input.tolerance ?? 0n) }));
  const pools = new Set(found.map(({ flow }) => flow?.pool ?? null));
  const pool = pools.size === 1 ? [...pools][0]! : null;
  const tokenAt = (index: 0 | 1) => {
    // One event without evidence, or a second pool, leaves the total of that side unidentified.
    const tokens = new Set(found.filter(({ event }) => event.amounts[index] > 0n).map(({ flow }) => flow?.tokens[index] ?? null));
    return tokens.size === 1 && pools.size <= 1 ? [...tokens][0]! : null;
  };
  const shortAt = (index: 0 | 1) => found.reduce((sum, { flow }) => sum + (flow?.short[index] ?? 0n), 0n);
  return {
    tokens: [tokenAt(0), tokenAt(1)],
    pool,
    transfers: found.flatMap(({ flow }) => flow?.transfers ?? []),
    short: [shortAt(0), shortAt(1)],
  };
}
