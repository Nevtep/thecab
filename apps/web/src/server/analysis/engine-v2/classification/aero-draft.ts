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

export type Position = {
  manager: string;
  tokenId: string;
  increase: Amounts | null;
  decrease: Amounts | null;
  collect: Amounts | null;
  /** Decreases and collects in log order: what is owed changes between them. */
  steps: Array<{ kind: "decrease" | "collect"; amounts: Amounts }>;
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
      manager, tokenId, increase: null, decrease: null, collect: null, steps: [], collectRecipients: [],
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
    if (field !== "increase") position.steps.push({ kind: field, amounts: [BigInt(amount0), BigInt(amount1)] });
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

/** The token that moved exactly `amount` in this transaction; null unless only one did. */
export function tokenMoving(movements: Movement[], amount: bigint) {
  const tokens = new Set(movements
    .filter((movement) => movement.assetType === "erc20" && movement.amountRaw === amount.toString())
    .map((movement) => movement.tokenAddress ?? null));
  return tokens.size === 1 ? [...tokens][0]! : null;
}

/** The single contract on the other side of those transfers (the pool), if the logs name only one. */
export function poolOf(input: {
  movements: Movement[];
  tokens: Array<string | null>;
  amounts: Amounts;
  side: "fromAddress" | "toAddress";
  excluded: string[];
}) {
  const candidates = new Set<string>();
  input.amounts.forEach((amount, index) => {
    for (const movement of input.movements) {
      if (movement.tokenAddress !== input.tokens[index] || movement.amountRaw !== amount.toString()) continue;
      const address = movement[input.side];
      if (address && address !== ZERO_ADDRESS && !input.excluded.includes(address)) candidates.add(address);
    }
  });
  return candidates.size === 1 ? [...candidates][0]! : null;
}
