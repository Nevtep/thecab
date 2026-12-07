/**
 * Aero operations (odd/tasks/aero-fase-2-protocolo-aero.md S3, S4).
 *
 * The Metarouter command table says what a batch asked for; the receipt logs say
 * what happened. One batch yields one domain event per evidenced operation, and
 * each event carries only its own quantities:
 * - positions: NonfungiblePositionManager events (fees are Collect minus Decrease);
 * - claims: new AERO that reached the wallet (xAERO is an intermediate step and
 *   the Splitter share is not the wallet's);
 * - swaps: what is left of the wallet's net flows after the other operations.
 * Anything without that evidence stays partial or unresolved. A rebalance is a
 * user procedure over several operations, so it is never an event here.
 */
import { decodeFunctionData, parseAbi, type Hex } from "viem";

import { ZERO_ADDRESS, type Address, type MoralisDecodedTransaction } from "@/server/analysis/decoded-history";
import { extractCanonicalMovements } from "@/server/analysis/engine-v2/canonicalization/canonical-movements";
import { METAROUTER_ADDRESS } from "@/server/protocols/aero/metarouterCommands";
import {
  decodeMetarouterExecute,
  flattenMetarouterOperations,
  type MetarouterOperation,
} from "@/server/protocols/aero/metarouterDecoder";
import { listProtocolContracts, lookupProtocolContract } from "@/server/protocols/registry";

import type { EngineV2Classification, EngineV2EventMovement } from "./base-classifiers";

const EXECUTE_SELECTOR = "0x3593564c";
const CLAIM_EMISSIONS_ABI = parseAbi(["function claimEmissions(address, address, uint256[])"]);
/** `claimEmissions(address,address,uint256[])` (CL gauges) and `claimEmissions(address,address)` (V2). */
const CL_CLAIM_SELECTOR = "0x09902477";
const CLAIM_SELECTORS = new Set([CL_CLAIM_SELECTOR, "0x8ed86282"]);
const SUPPORTED_CLASSES = new Set(["swap", "payment", "assertion", "sub_plan", "cl_position", "gauge_stake", "claim"]);

type Movement = ReturnType<typeof extractCanonicalMovements>[number];
type Amounts = [bigint, bigint];

type Draft = {
  eventType: string;
  eventFamily: string;
  /** Log index of the evidence, which is the execution order. */
  order: number;
  reasons: string[];
  movements: EngineV2EventMovement[];
  metadata: Record<string, unknown>;
  unresolved?: boolean;
};

type Position = {
  manager: string;
  tokenId: string;
  increase: Amounts | null;
  decrease: Amounts | null;
  collect: Amounts | null;
  increaseOrder: number;
  decreaseOrder: number;
  collectOrder: number;
  minted: Movement | null;
  burned: Movement | null;
  /** Last recipient of the NFT inside this transaction. */
  owner: string | null;
};

const logIndexOf = (movement: Movement) => Number((movement.evidenceJson as { logIndex?: unknown })?.logIndex ?? 0);

function toEventMovement(movement: Movement): EngineV2EventMovement {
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
function quantity(direction: "in" | "out", tokenAddress: string, amount: bigint): EngineV2EventMovement {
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

function toClassification(draft: Draft, evidence: Record<string, unknown>): EngineV2Classification {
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

const newAeroAddress = (chainId: number) =>
  listProtocolContracts({ chainId, role: "aero_token", protocolVersion: "aero" })[0]?.address ?? null;

function claimDraft(input: {
  tx: MoralisDecodedTransaction;
  received: Movement[];
  aero: string | null;
  gauges: string[];
  tokenIds: string[];
}): Draft {
  const amount = input.received.reduce((total, movement) => total + BigInt(movement.amountRaw ?? "0"), 0n);
  const gauge = input.gauges.length === 1 ? input.gauges[0]! : null;
  return {
    eventType: "manual_gauge_reward_claim",
    eventFamily: "deposit",
    order: input.received.length ? logIndexOf(input.received[0]!) : Number.MAX_SAFE_INTEGER,
    reasons: [
      ...(amount === 0n ? ["no_aero_received_by_wallet"] : []),
      ...(gauge ? [] : ["multiple_claims_not_separable"]),
    ],
    movements: amount > 0n && input.aero ? [quantity("in", input.aero, amount)] : [],
    metadata: {
      sourceSurface: "deposit",
      rewardId: `${input.tx.hash.toLowerCase()}:manual_gauge_reward_claim`,
      claimGauges: input.gauges,
      claimTokenIds: input.tokenIds,
      ...(gauge ? { claimContract: gauge, toAddress: gauge, gaugeAddress: gauge } : {}),
      ...(amount > 0n && input.aero ? { tokenAddress: input.aero, amountRaw: amount.toString() } : {}),
    },
  };
}

function classifyClaimEmissions(input: {
  tx: MoralisDecodedTransaction;
  wallet: string;
  chainId: number;
  gauge: string;
}): EngineV2Classification[] {
  const data = (input.tx.input ?? "0x") as Hex;
  let tokenIds: string[] = [];
  if (data.toLowerCase().startsWith(CL_CLAIM_SELECTOR)) {
    try {
      tokenIds = (decodeFunctionData({ abi: CLAIM_EMISSIONS_ABI, data }).args[2] ?? []).map(String);
    } catch {
      tokenIds = [];
    }
  }
  const aero = newAeroAddress(input.chainId);
  const received = extractCanonicalMovements({ walletAddress: input.wallet, transaction: input.tx })
    .filter((movement) => movement.direction === "in" && movement.assetType === "erc20" && movement.tokenAddress === aero);
  return [toClassification(
    claimDraft({ tx: input.tx, received, aero, gauges: [input.gauge], tokenIds }),
    { sourceClassifier: "aero-claim-emissions", selector: data.slice(0, 10).toLowerCase() },
  )];
}

function readPositions(input: { tx: MoralisDecodedTransaction; chainId: number; movements: Movement[] }) {
  const positions = new Map<string, Position>();
  const positionOf = (manager: string, tokenId: string) => {
    const key = `${manager}:${tokenId}`;
    const position = positions.get(key) ?? {
      manager, tokenId, increase: null, decrease: null, collect: null,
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
function tokenMoving(movements: Movement[], amount: bigint) {
  const tokens = new Set(movements
    .filter((movement) => movement.assetType === "erc20" && movement.amountRaw === amount.toString())
    .map((movement) => movement.tokenAddress ?? null));
  return tokens.size === 1 ? [...tokens][0]! : null;
}

/** The single contract on the other side of those transfers (the pool), if the logs name only one. */
function poolOf(input: {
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

function positionDrafts(input: {
  chainId: number;
  wallet: string;
  movements: Movement[];
  positions: Position[];
  mintOperations: MetarouterOperation[];
  stakeGauges: Set<string>;
}) {
  const drafts: Draft[] = [];
  const excluded = [input.wallet, METAROUTER_ADDRESS];
  const mintedCount = input.positions.filter((position) => position.minted).length;

  for (const position of input.positions) {
    const identity: Record<string, unknown> = {
      sourceSurface: "deposit",
      tokenId: position.tokenId,
      positionManagerAddress: position.manager,
      depositId: `${input.chainId}:${position.manager}:${position.tokenId}`,
    };
    const withPool = (pool: string | null) => (pool
      ? { ...identity, poolAddress: pool, poolId: `${input.chainId}:${pool}`, primaryPoolId: `${input.chainId}:${pool}` }
      : identity);
    const nftMovements = [position.minted, position.burned]
      .filter((movement): movement is Movement => movement?.direction === "in" || movement?.direction === "out");

    if (position.increase) {
      const params = position.minted && mintedCount === 1 && input.mintOperations.length === 1
        ? input.mintOperations[0]!.args?.params as { token0: string; token1: string } | undefined
        : undefined;
      const tokens = position.increase.map((amount, index) => (params
        ? (index === 0 ? params.token0 : params.token1).toLowerCase()
        : tokenMoving(input.movements, amount)));
      const reasons = position.increase.some((amount, index) => amount > 0n && !tokens[index])
        ? ["position_token_unresolved"]
        : [];
      // A position minted to somebody else is not a deposit of this wallet.
      const foreign = Boolean(position.minted) && position.owner !== null && position.owner !== input.wallet
        && position.owner !== ZERO_ADDRESS && !input.stakeGauges.has(position.owner);
      const pool = poolOf({ movements: input.movements, tokens, amounts: position.increase, side: "toAddress", excluded });
      drafts.push({
        eventType: position.minted ? "manual_position_created" : "manual_position_increase",
        eventFamily: "deposit",
        order: position.increaseOrder,
        reasons: [...reasons, ...(foreign ? ["metarouter_recipient_outside_wallet"] : [])],
        movements: [
          ...position.increase.flatMap((amount, index) => (amount > 0n && tokens[index] ? [quantity("out", tokens[index]!, amount)] : [])),
          ...(position.minted?.direction === "in" ? [toEventMovement(position.minted)] : []),
        ],
        metadata: foreign ? { sourceSurface: "deposit" } : withPool(pool),
      });
    }

    const collected = position.collect ?? [0n, 0n];
    const decreased = position.decrease ?? [0n, 0n];
    const tokens = collected.map((amount) => (amount > 0n ? tokenMoving(input.movements, amount) : null));
    const pool = poolOf({ movements: input.movements, tokens, amounts: collected as Amounts, side: "fromAddress", excluded });
    const principal = collected.map((amount, index) => (amount < decreased[index]! ? amount : decreased[index]!));
    const fees = collected.map((amount, index) => amount - principal[index]!);
    const unresolvedToken = collected.some((amount, index) => amount > 0n && !tokens[index]);
    const asQuantities = (amounts: bigint[]) =>
      amounts.flatMap((amount, index) => (amount > 0n && tokens[index] ? [quantity("in", tokens[index]!, amount)] : []));

    if (position.decrease || position.burned) {
      drafts.push({
        eventType: "manual_position_withdraw",
        eventFamily: "deposit",
        order: position.decrease ? position.decreaseOrder : logIndexOf(position.burned!),
        reasons: [
          ...(decreased.some((amount, index) => amount > collected[index]!) ? ["principal_not_collected_in_tx"] : []),
          ...(unresolvedToken ? ["position_token_unresolved"] : []),
        ],
        movements: [...asQuantities(principal), ...nftMovements.filter((movement) => movement === position.burned).map(toEventMovement)],
        metadata: { ...withPool(pool), positionBurned: Boolean(position.burned) },
      });
    }

    if (position.collect && (fees.some((amount) => amount > 0n) || unresolvedToken)) {
      const rewardItems = asQuantities(fees).map((movement) => ({
        tokenAddress: movement.tokenAddress,
        amountRaw: movement.amountRaw,
      }));
      drafts.push({
        eventType: "manual_position_fee_claim",
        eventFamily: "deposit",
        order: position.collectOrder,
        reasons: unresolvedToken ? ["position_token_unresolved"] : [],
        movements: asQuantities(fees),
        metadata: { ...withPool(pool), rewardType: "fee_claim", rewardItems },
      });
    }
  }
  return drafts;
}

function gaugeDrafts(input: { chainId: number; movements: Movement[]; operations: MetarouterOperation[] }) {
  const drafts: Draft[] = [];
  const unexplained: MetarouterOperation[] = [];
  const seen = new Set<string>();
  for (const operation of input.operations) {
    if (operation.operationClass !== "gauge_stake" || !operation.args) continue;
    const gauge = String(operation.args.gauge).toLowerCase();
    const stake = operation.name === "STAKE_GAUGE";
    const side = stake ? "toAddress" : "fromAddress";
    const eventType = stake ? "manual_gauge_stake" : "manual_gauge_unstake";
    const moved = input.movements.filter((movement) => movement[side] === gauge && movement.assetType !== "native");
    const nfts = moved.filter((movement) => movement.assetType === "erc721"
      && lookupProtocolContract(input.chainId, movement.tokenAddress)?.role === "position_manager");
    const base = { sourceSurface: "deposit", gaugeAddress: gauge, toAddress: gauge };
    const add = (key: string, draft: Omit<Draft, "eventType" | "eventFamily">) => {
      if (seen.has(`${eventType}:${key}`)) return;
      seen.add(`${eventType}:${key}`);
      drafts.push({ eventType, eventFamily: "deposit", ...draft });
    };

    for (const movement of nfts) {
      add(`${movement.tokenAddress}:${movement.tokenId}`, {
        order: logIndexOf(movement),
        reasons: [],
        movements: movement.direction === "in" || movement.direction === "out" ? [toEventMovement(movement)] : [],
        metadata: {
          ...base,
          tokenId: movement.tokenId,
          positionManagerAddress: movement.tokenAddress,
          depositId: `${input.chainId}:${movement.tokenAddress}:${movement.tokenId}`,
        },
      });
    }
    // A gauge holding liquidity tokens instead of a position NFT: which deposit they are is not evidenced.
    const tokens = nfts.length === 0 ? moved.filter((movement) => movement.assetType === "erc20") : [];
    if (tokens.length > 0) {
      add(gauge, {
        order: logIndexOf(tokens[0]!),
        reasons: ["v2_gauge_position_unresolved"],
        movements: tokens.filter((movement) => movement.direction === "in" || movement.direction === "out").map(toEventMovement),
        metadata: base,
      });
    }
    if (nfts.length === 0 && tokens.length === 0 && !operation.mayHaveReverted) unexplained.push(operation);
  }
  return { drafts, unexplained };
}

const recipientOf = (operation: MetarouterOperation) => {
  const params = operation.args?.params as { recipient?: unknown } | undefined;
  const recipient = operation.args?.recipient ?? params?.recipient;
  return typeof recipient === "string" ? recipient.toLowerCase() : null;
};

/** Net fungible amount per asset (positive in, negative out). */
function netByAsset(movements: Array<{ assetType: string; tokenAddress?: string | null; direction?: string | null; amountRaw?: string | null }>) {
  const net = new Map<string, bigint>();
  for (const movement of movements) {
    if (movement.assetType === "erc721" || (movement.direction !== "in" && movement.direction !== "out")) continue;
    const asset = movement.assetType === "native" ? "native" : movement.tokenAddress ?? "unknown";
    const amount = BigInt(movement.amountRaw ?? "0");
    net.set(asset, (net.get(asset) ?? 0n) + (movement.direction === "in" ? amount : -amount));
  }
  return net;
}

function classifyMetarouterExecute(input: {
  tx: MoralisDecodedTransaction;
  wallet: string;
  chainId: number;
}): EngineV2Classification[] {
  const movements = extractCanonicalMovements({ walletAddress: input.wallet, transaction: input.tx })
    .filter((movement) => movement.movementKind !== "failed_internal_transfer");
  const walletMovements = movements.filter((movement) => movement.direction === "in" || movement.direction === "out");
  const decoded = decodeMetarouterExecute((input.tx.input ?? "0x") as Hex);
  const operations = decoded.status === "decoded" ? flattenMetarouterOperations(decoded.operations) : [];
  const evidence = {
    sourceClassifier: "aero-metarouter",
    selector: EXECUTE_SELECTOR,
    commands: operations.map((operation) => ({
      path: operation.path,
      commandId: operation.commandId,
      name: operation.name,
      mayHaveReverted: operation.mayHaveReverted,
    })),
  };
  const unresolvedDraft = (reasons: string[], unresolved: MetarouterOperation[]): Draft => ({
    eventType: "router_execute",
    eventFamily: "activity",
    order: Number.MAX_SAFE_INTEGER,
    reasons,
    unresolved: true,
    movements: [],
    metadata: {
      unresolvedOperations: unresolved.map((operation) => ({ path: operation.path, commandId: operation.commandId, name: operation.name })),
      walletMovements: walletMovements.map(toEventMovement),
    },
  });
  if (decoded.status !== "decoded") {
    return [toClassification(unresolvedDraft(["metarouter_calldata_unresolved"], []), evidence)];
  }

  const undecodable = operations.filter((operation) => operation.status !== "decoded");
  const unsupported = operations.filter((operation) => operation.operationClass && !SUPPORTED_CLASSES.has(operation.operationClass));
  const complete = undecodable.length === 0 && unsupported.length === 0;
  const decodedOperations = operations.filter((operation) => operation.status === "decoded");
  const named = (name: string) => decodedOperations.filter((operation) => operation.name === name);
  const required = (name: string) => named(name).filter((operation) => !operation.mayHaveReverted);

  const stakeGauges = new Set(named("STAKE_GAUGE").map((operation) => String(operation.args!.gauge).toLowerCase()));
  const positions = readPositions({ tx: input.tx, chainId: input.chainId, movements });
  const gauges = gaugeDrafts({ chainId: input.chainId, movements, operations: decodedOperations });
  const drafts: Draft[] = [
    ...positionDrafts({
      chainId: input.chainId, wallet: input.wallet, movements, positions, mintOperations: named("MINT_CL_POSITION"), stakeGauges,
    }),
    ...gauges.drafts,
  ];

  const claims = named("CLAIM_GAUGE_REWARDS");
  const aero = newAeroAddress(input.chainId);
  const received = movements.filter((movement) => movement.direction === "in" && movement.movementKind === "mint"
    && movement.assetType === "erc20" && movement.tokenAddress === aero);
  if (claims.length > 0 && (received.length > 0 || required("CLAIM_GAUGE_REWARDS").length > 0)) {
    drafts.push(claimDraft({
      tx: input.tx,
      received,
      aero,
      gauges: [...new Set(claims.map((operation) => String(operation.args!.gauge).toLowerCase()))],
      tokenIds: [...new Set(claims.flatMap((operation) => (operation.args!.tokenIds as readonly bigint[]).map(String)))],
    }));
  }

  for (const pool of new Set(named("CLAIM_V2_POOL_FEES").map((operation) => String(operation.args!.pool).toLowerCase()))) {
    const fees = movements.filter((movement) => movement.direction === "in" && movement.fromAddress === pool);
    drafts.push({
      eventType: "manual_pool_fee_claim",
      eventFamily: "deposit",
      order: fees.length ? logIndexOf(fees[0]!) : Number.MAX_SAFE_INTEGER,
      reasons: fees.length ? [] : ["no_fees_received_by_wallet"],
      movements: fees.map(toEventMovement),
      metadata: { sourceSurface: "deposit", poolAddress: pool, poolId: `${input.chainId}:${pool}`, claimContract: pool },
    });
  }

  // Commands that must have run (no allow-revert) but left none of their logs.
  const evidenced: Record<string, boolean> = {
    MINT_CL_POSITION: positions.some((position) => position.minted && position.increase),
    INCREASE_CL_LIQUIDITY: positions.some((position) => position.increase),
    DECREASE_CL_LIQUIDITY: positions.some((position) => position.decrease),
    COLLECT_CL_FEES: positions.some((position) => position.collect),
    BURN_CL_POSITION: positions.some((position) => position.burned),
  };
  const unexplained = [
    ...gauges.unexplained,
    ...Object.entries(evidenced).flatMap(([name, found]) => (found ? [] : required(name))),
  ];

  // Swap quantities are not read from pool logs: they are the wallet's net flows
  // minus what the other operations moved, which only holds for a complete batch.
  const net = netByAsset(walletMovements);
  for (const [asset, amount] of netByAsset(drafts.flatMap((draft) => draft.movements))) {
    net.set(asset, (net.get(asset) ?? 0n) - amount);
  }
  const residual = [...net].filter(([, amount]) => amount !== 0n);
  const trusted = complete && unexplained.length === 0
    && !drafts.some((draft) => draft.reasons.includes("position_token_unresolved"));
  const swaps = decodedOperations.filter((operation) => operation.operationClass === "swap");
  const swapRequired = swaps.some((operation) => !operation.mayHaveReverted);
  if (swaps.length > 0 && (swapRequired || (trusted && residual.length > 0))) {
    const swapMovements = trusted
      ? residual.map(([asset, amount]) => ({
        ...quantity(amount > 0n ? "in" : "out", asset, amount > 0n ? amount : -amount),
        ...(asset === "native" ? { tokenAddress: null, assetType: "native" } : {}),
      }))
      : [];
    const twoSided = swapMovements.some((movement) => movement.direction === "in")
      && swapMovements.some((movement) => movement.direction === "out");
    const firstDeployment = drafts.filter((draft) => ["manual_position_created", "manual_position_increase", "manual_gauge_stake"].includes(draft.eventType));
    drafts.push({
      eventType: "swap",
      eventFamily: "swap",
      order: firstDeployment.length ? Math.min(...firstDeployment.map((draft) => draft.order)) - 0.5 : Number.MAX_SAFE_INTEGER - 1,
      reasons: twoSided ? [] : ["swap_quantities_unresolved"],
      movements: swapMovements,
      metadata: {},
    });
  }

  const batchReasons: string[] = [];
  if (!complete) batchReasons.push("metarouter_unresolved_commands");
  else if (swaps.length === 0 && residual.length > 0) batchReasons.push("wallet_flow_not_explained_by_operations");
  const recipients = decodedOperations.map(recipientOf)
    .filter((recipient) => recipient && recipient !== input.wallet && recipient !== METAROUTER_ADDRESS && recipient !== ZERO_ADDRESS);
  if (movements.some((movement) => movement.toAddress && recipients.includes(movement.toAddress))) {
    batchReasons.push("metarouter_recipient_outside_wallet");
  }
  for (const draft of drafts) draft.reasons.push(...batchReasons);
  drafts.sort((left, right) => left.order - right.order);

  const unresolvedReasons = [
    ...undecodable.map((operation) => (operation.unresolvedReason === "unknown_command" ? "metarouter_unknown_command" : "metarouter_input_decode_failed")),
    ...(unsupported.length ? ["metarouter_operation_not_supported"] : []),
    ...(unexplained.length ? ["metarouter_operation_without_evidence"] : []),
  ];
  if (unresolvedReasons.length > 0) {
    drafts.push(unresolvedDraft([...new Set(unresolvedReasons)], [...undecodable, ...unsupported, ...unexplained]));
  } else if (drafts.length === 0) {
    drafts.push(unresolvedDraft(["metarouter_no_operation_evidence"], []));
  }
  return drafts.map((draft) => toClassification(draft, evidence));
}

/**
 * The domain events of a wallet-sent, successful Aero transaction, in execution
 * order, or null when it is not one this classifier covers.
 */
export function classifyAeroTransaction(input: {
  tx: MoralisDecodedTransaction;
  walletAddress: Address;
  chainId: number;
}): EngineV2Classification[] | null {
  const wallet = input.walletAddress.toLowerCase();
  if (input.tx.receipt_status !== "1" || input.tx.from_address?.toLowerCase() !== wallet) return null;
  const target = lookupProtocolContract(input.chainId, input.tx.to_address);
  if (target?.protocolVersion !== "aero") return null;
  const selector = (input.tx.input ?? "0x").slice(0, 10).toLowerCase();
  if (target.role === "metarouter" && selector === EXECUTE_SELECTOR) {
    return classifyMetarouterExecute({ tx: input.tx, wallet, chainId: input.chainId });
  }
  if (target.role === "gauge" && CLAIM_SELECTORS.has(selector)) {
    return classifyClaimEmissions({ tx: input.tx, wallet, chainId: input.chainId, gauge: target.address });
  }
  return null;
}
