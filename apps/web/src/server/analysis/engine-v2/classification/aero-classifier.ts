/**
 * Aero operations (odd/tasks/aero-fase-2-protocolo-aero.md S3, S4).
 *
 * The Metarouter command table says what a batch asked for; the receipt logs say
 * what happened. One batch yields one domain event per evidenced operation, and
 * each event carries only its own quantities:
 * - positions: NonfungiblePositionManager events and the pool transfers right
 *   before them (fees are Collect minus Decrease, once the opening is known);
 * - claims: new AERO that reached the wallet (xAERO is an intermediate step and
 *   the Splitter share is not the wallet's), whether a claim was requested or an
 *   unstake paid it; the gauge's own claim log names the position;
 * - swaps: what is left of the wallet's net flows after the other operations.
 * - migrations (here or by calling a migrator): see aero-migration-classifier.ts.
 * - basic pool liquidity: see aero-v2-liquidity.ts;
 * - Autopilot Relays and the sAERO `Rebalance` event: see aero-relay-classifier.ts.
 * Direct calls to the position manager, gauges and basic pools reuse these
 * readers: see aero-direct-classifier.ts.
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
import { NO_AERO_BASIC_FACTS, type AeroBasicFacts } from "@/server/protocols/aero/catalog";
import { listProtocolContracts, lookupProtocolContract } from "@/server/protocols/registry";

import { claimsForWalletOnly, lookupAeroContract } from "./aero-basic-contracts";
import {
  logIndexOf,
  positionFlow,
  quantity,
  readGaugeClaims,
  readPositions,
  toClassification,
  toEventMovement,
  type Draft,
  type GaugeClaim,
  type Movement,
  type Position,
} from "./aero-draft";
import { poolFeeClaimDrafts } from "./aero-pool-fees";
import { relayDrafts } from "./aero-relay-classifier";
import { v2LiquidityDrafts } from "./aero-v2-liquidity";
import { positionClosure, splitCollect, type PositionStateBefore } from "./position-ledger";
import { basicAmmIdentity } from "./basic-amm-identity";
import type { EngineV2Classification } from "./base-classifiers";
import { MIGRATION_SELECTORS, classifyMigrationTransaction, migrationDrafts } from "./aero-migration-classifier";
import { bridgeDrafts, remoteCallDrafts } from "./aero-bridge";

const EXECUTE_SELECTOR = "0x3593564c";
const CLAIM_ABI = parseAbi([
  "function claimEmissions(address, address, uint256[])",
  "function getReward(uint256)",
]);
/** `claimEmissions(address,address,uint256[])` (CL gauges) and `claimEmissions(address,address)` (V2). */
const CL_CLAIM_SELECTOR = "0x09902477";
const GET_REWARD_TOKEN_SELECTOR = "0x1c4b774b";
/** Also `getReward(uint256)` and `getReward(address)` of direct gauge calls. */
const CLAIM_SELECTORS = new Set([CL_CLAIM_SELECTOR, "0x8ed86282", GET_REWARD_TOKEN_SELECTOR, "0xc00007b0"]);
const SUPPORTED_CLASSES = new Set(["swap", "payment", "assertion", "sub_plan", "cl_position", "gauge_stake", "claim", "v2_liquidity", "relay"]);
/** Commands of otherwise unsupported classes that have their own reader. */
const SUPPORTED_COMMANDS = new Set(["BRIDGE_TOKEN", "EXECUTE_CROSS_CHAIN"]);

const newAeroAddress = (chainId: number) =>
  listProtocolContracts({ chainId, role: "aero_token", protocolVersion: "aero" })[0]?.address ?? null;

function claimDraft(input: {
  tx: MoralisDecodedTransaction;
  amount: bigint;
  order: number;
  aero: string | null;
  gauges: string[];
  tokenIds: string[];
  /** Tells apart several claims of one transaction. */
  rewardKey?: string;
  /** Deposit identity, when the transaction itself shows the position's custody. */
  identity?: Record<string, unknown>;
}): Draft {
  const { amount } = input;
  const gauge = input.gauges.length === 1 ? input.gauges[0]! : null;
  return {
    eventType: "manual_gauge_reward_claim",
    eventFamily: "deposit",
    order: input.order,
    reasons: [
      ...(amount === 0n ? ["no_aero_received_by_wallet"] : []),
      ...(gauge ? [] : [input.gauges.length === 0 ? "gauge_claim_source_unresolved" : "multiple_claims_not_separable"]),
    ],
    movements: amount > 0n && input.aero ? [quantity("in", input.aero, amount)] : [],
    metadata: {
      sourceSurface: "deposit",
      rewardId: `${input.tx.hash.toLowerCase()}:manual_gauge_reward_claim${input.rewardKey ? `:${input.rewardKey}` : ""}`,
      claimGauges: input.gauges,
      claimTokenIds: input.tokenIds,
      ...(gauge ? { claimContract: gauge, toAddress: gauge, gaugeAddress: gauge } : {}),
      ...(amount > 0n && input.aero ? { tokenAddress: input.aero, amountRaw: amount.toString() } : {}),
      ...input.identity,
    },
  };
}

/**
 * The basic deposit a gauge claim names: the pool its one verified gauge stakes.
 * Deposit accounting decides whether the wallet has it open.
 */
function claimedBasicPool(chainId: number, gauges: string[], amount: bigint, facts: AeroBasicFacts) {
  const pool = gauges.length === 1 && amount > 0n ? facts.gauges.get(gauges[0]!) : undefined;
  return pool ? basicAmmIdentity(chainId, pool, null) : undefined;
}

const totalOf = (movements: Movement[]) => movements.reduce((total, movement) => total + BigInt(movement.amountRaw ?? "0"), 0n);
const firstOrderOf = (movements: Movement[]) => (movements.length ? logIndexOf(movements[0]!) : Number.MAX_SAFE_INTEGER);

/**
 * The deposit a gauge claim log refers to, only when this transaction also moves
 * that NFT into or out of the same gauge, which names its position manager.
 * Otherwise the owner is left to the stake evidence of the history.
 */
function claimedDeposit(chainId: number, movements: Movement[], claim: GaugeClaim) {
  const managers = new Set(movements
    .filter((movement) => movement.assetType === "erc721" && movement.tokenId === claim.tokenId
      && (movement.fromAddress === claim.gauge || movement.toAddress === claim.gauge)
      && lookupProtocolContract(chainId, movement.tokenAddress)?.role === "position_manager")
    .map((movement) => movement.tokenAddress!));
  if (managers.size !== 1) return undefined;
  const manager = [...managers][0]!;
  return { tokenId: claim.tokenId, positionManagerAddress: manager, depositId: `${chainId}:${manager}:${claim.tokenId}` };
}

/**
 * The emissions of one batch, counted once from the AERO minted to the wallet.
 * When the gauges' claim logs add up to that mint, each log is one reward of its
 * own position. Otherwise the mint stays one reward, owned only if a claim
 * command is its sole possible source.
 */
export function batchClaimDrafts(input: {
  tx: MoralisDecodedTransaction;
  wallet: string;
  chainId: number;
  movements: Movement[];
  claims: MetarouterOperation[];
  unstakes: boolean;
  migrates: boolean;
  /** Gauges the call itself went to, when there is no claim command to name them. */
  calledGauges?: string[];
  /** Gauges the batch unstakes from, which can pay emissions too. */
  unstakedGauges?: string[];
  basicFacts?: AeroBasicFacts;
}): Draft[] {
  const aero = newAeroAddress(input.chainId);
  const received = input.movements.filter((movement) => movement.direction === "in" && movement.movementKind === "mint"
    && movement.assetType === "erc20" && movement.tokenAddress === aero);
  const minted = totalOf(received);
  const facts = input.basicFacts ?? NO_AERO_BASIC_FACTS;
  const logged = readGaugeClaims({ tx: input.tx, wallet: input.wallet, gauges: facts.catalog.gauges });

  if (logged.length > 0 && logged.reduce((total, claim) => total + claim.amount, 0n) === minted) {
    return logged.map((claim) => claimDraft({
      tx: input.tx,
      amount: claim.amount,
      order: claim.order,
      aero,
      gauges: [claim.gauge],
      tokenIds: [claim.tokenId],
      rewardKey: logged.length > 1 ? String(claim.order) : undefined,
      identity: claimedDeposit(input.chainId, input.movements, claim),
    }));
  }

  const requested = input.claims.length > 0
    && (received.length > 0 || input.claims.some((operation) => !operation.mayHaveReverted));
  // A migration mints new AERO too, so an unstake or a log next to it proves nothing about the mint.
  const paidByUnstake = !input.migrates && minted > 0n && (input.unstakes || logged.length > 0);
  if (!requested && !paidByUnstake) return [];
  const onlyRequested = !input.unstakes && logged.length === 0;
  const gauges = [...new Set([
    ...(input.calledGauges ?? []),
    ...input.claims.map((operation) => String(operation.args!.gauge).toLowerCase()),
    ...logged.map((claim) => claim.gauge),
  ])];
  // Emissions of an unstake from another gauge would be part of the same mint.
  const oneSource = logged.length === 0 && (input.unstakedGauges ?? []).every((gauge) => gauge === gauges[0]);
  return [claimDraft({
    tx: input.tx,
    amount: minted,
    order: firstOrderOf(received),
    aero,
    gauges,
    identity: oneSource && claimsForWalletOnly(input.tx.input, input.wallet)
      ? claimedBasicPool(input.chainId, gauges, minted, facts)
      : undefined,
    tokenIds: onlyRequested
      ? [...new Set(input.claims.flatMap((operation) => (operation.args!.tokenIds as readonly bigint[]).map(String)))]
      : [],
  })];
}

function classifyClaimEmissions(input: {
  tx: MoralisDecodedTransaction;
  wallet: string;
  chainId: number;
  gauge: string;
  basicFacts: AeroBasicFacts;
}): EngineV2Classification[] {
  const data = (input.tx.input ?? "0x") as Hex;
  const selector = data.slice(0, 10).toLowerCase();
  let tokenIds: string[] = [];
  if (selector === CL_CLAIM_SELECTOR || selector === GET_REWARD_TOKEN_SELECTOR) {
    try {
      const decoded = decodeFunctionData({ abi: CLAIM_ABI, data });
      tokenIds = decoded.functionName === "getReward" ? [String(decoded.args[0])] : (decoded.args[2] ?? []).map(String);
    } catch {
      tokenIds = [];
    }
  }
  const aero = newAeroAddress(input.chainId);
  const received = extractCanonicalMovements({ walletAddress: input.wallet, transaction: input.tx })
    .filter((movement) => movement.direction === "in" && movement.assetType === "erc20" && movement.tokenAddress === aero);
  const amount = totalOf(received);
  const identity = claimsForWalletOnly(data, input.wallet)
    ? claimedBasicPool(input.chainId, [input.gauge], amount, input.basicFacts)
    : undefined;
  return [toClassification(
    claimDraft({ tx: input.tx, amount, order: firstOrderOf(received), aero, gauges: [input.gauge], tokenIds, identity }),
    { sourceClassifier: "aero-claim-emissions", selector },
  )];
}

export function positionDrafts(input: {
  chainId: number;
  wallet: string;
  movements: Movement[];
  positions: Position[];
  mintOperations: Array<Pick<MetarouterOperation, "args">>;
  stakeGauges: Set<string>;
  positionsBefore: PositionStateBefore;
  /** The batch moved assets to an outsider, so only direct receipts are the wallet's. */
  sentOutside: boolean;
  /** Reason of a position minted to somebody else. */
  outsideReason?: string;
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
      const flow = positionFlow({ movements: input.movements, events: position.increases, side: "toAddress", excluded });
      const params = position.minted && mintedCount === 1 && input.mintOperations.length === 1
        ? input.mintOperations[0]!.args?.params as { token0: string; token1: string } | undefined
        : undefined;
      const tokens = params ? [params.token0.toLowerCase(), params.token1.toLowerCase()] : flow.tokens;
      const reasons = position.increase.some((amount, index) => amount > 0n && !tokens[index])
        ? ["position_token_unresolved"]
        : [];
      // A position minted to somebody else is not a deposit of this wallet.
      const foreign = Boolean(position.minted) && position.owner !== null && position.owner !== input.wallet
        && position.owner !== ZERO_ADDRESS && !input.stakeGauges.has(position.owner);
      const pool = flow.tokens.every((token, index) => !token || token === tokens[index]) ? flow.pool : null;
      drafts.push({
        eventType: position.minted ? "manual_position_created" : "manual_position_increase",
        eventFamily: "deposit",
        order: position.increaseOrder,
        reasons: [...reasons, ...(foreign ? [input.outsideReason ?? "metarouter_recipient_outside_wallet"] : [])],
        movements: [
          ...position.increase.flatMap((amount, index) => (amount > 0n && tokens[index] ? [quantity("out", tokens[index]!, amount)] : [])),
          ...(position.minted?.direction === "in" ? [toEventMovement(position.minted)] : []),
        ],
        metadata: foreign ? { sourceSurface: "deposit" } : withPool(pool),
      });
    }

    const collected = position.collect ?? [0n, 0n];
    const flow = positionFlow({ movements: input.movements, events: position.collects, side: "fromAddress", excluded, tolerance: 1n });
    const { tokens, pool } = flow;
    const before = input.positionsBefore(`${position.manager}:${position.tokenId}`);
    const split = splitCollect(position, before);
    const delivered = !input.sentOutside || (collected.every((amount, index) => amount === 0n || tokens[index])
      && flow.transfers.every((movement) => movement.direction === "in"));
    const principal: bigint[] = delivered ? split.principal : [0n, 0n];
    // Without the opening, principal decreased earlier could be hiding in the excess.
    const fees: bigint[] = delivered && split.openingKnown ? split.fees : [0n, 0n];
    const unsplit: bigint[] = delivered && !split.openingKnown ? split.fees : [0n, 0n];
    // Book what arrived: take the rounding shortfall out of the part that holds it.
    const received = (amounts: bigint[], index: number) => {
      const holder = [fees, unsplit, principal].find((part) => part[index]! >= flow.short[index]!);
      return holder === amounts ? amounts[index]! - flow.short[index]! : amounts[index]!;
    };
    const unsplitReasons = unsplit.some((amount) => amount > 0n) ? ["position_collect_split_unresolved"] : [];
    const unresolvedToken = delivered && collected.some((amount, index) => amount > 0n && !tokens[index]);
    const asQuantities = (amounts: bigint[]) =>
      amounts.flatMap((_, index) => {
        const amount = received(amounts, index);
        return amount > 0n && tokens[index] ? [quantity("in", tokens[index]!, amount)] : [];
      });

    if (position.decrease || position.burned || principal.some((amount) => amount > 0n)) {
      drafts.push({
        eventType: "manual_position_withdraw",
        eventFamily: "deposit",
        order: position.decrease ? position.decreaseOrder : position.collect ? position.collectOrder : logIndexOf(position.burned!),
        reasons: [
          ...(position.decrease && split.owedAfter.some((amount) => amount > 0n) ? ["principal_not_collected_in_tx"] : []),
          ...(unresolvedToken ? ["position_token_unresolved"] : []),
          ...unsplitReasons,
        ],
        movements: [...asQuantities(principal), ...nftMovements.filter((movement) => movement === position.burned).map(toEventMovement)],
        unbooked: asQuantities(unsplit),
        metadata: {
          ...withPool(pool),
          positionBurned: Boolean(position.burned),
          positionClosure: positionClosure(position, before),
          ...(unsplitReasons.length ? { unresolvedMovements: asQuantities(unsplit) } : {}),
        },
      });
    } else if (unsplit.some((amount) => amount > 0n)) {
      // Neither principal nor reward can be claimed: the amounts stay as evidence only.
      drafts.push({
        eventType: "manual_position_collect",
        eventFamily: "deposit",
        order: position.collectOrder,
        reasons: [...unsplitReasons, ...(unresolvedToken ? ["position_token_unresolved"] : [])],
        movements: [],
        unbooked: asQuantities(unsplit),
        metadata: { ...withPool(pool), unresolvedMovements: asQuantities(unsplit) },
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

type GaugeOperation = Pick<MetarouterOperation, "operationClass" | "name" | "args" | "mayHaveReverted">;

export function gaugeDrafts<T extends GaugeOperation>(input: {
  chainId: number;
  movements: Movement[];
  operations: T[];
  basicPools: Set<string>;
  /** Verified gauges and the pool each one stakes. */
  gaugePools: AeroBasicFacts["gauges"];
}) {
  const drafts: Draft[] = [];
  const unexplained: T[] = [];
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
      // Keyed by log: the same position can be staked again within one batch.
      add(`${logIndexOf(movement)}`, {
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
      // Shares this same batch added or removed are the basic deposit of that pool.
      const shared = new Set(tokens.map((movement) => movement.tokenAddress!));
      const share = shared.size === 1 ? [...shared][0]! : null;
      const pool = share && (input.basicPools.has(share) || input.gaugePools.get(gauge) === share) ? share : null;
      add(gauge, {
        order: logIndexOf(tokens[0]!),
        reasons: pool ? [] : ["v2_gauge_position_unresolved"],
        movements: tokens.filter((movement) => movement.direction === "in" || movement.direction === "out").map(toEventMovement),
        metadata: pool ? { ...base, ...basicAmmIdentity(input.chainId, pool, null) } : base,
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
export function netByAsset(movements: Array<{ assetType: string; tokenAddress?: string | null; direction?: string | null; amountRaw?: string | null }>) {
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
  positionsBefore: PositionStateBefore;
  basicFacts: AeroBasicFacts;
  /** Hyperlane `messageId`s the wallet's history on other chains shows as delivered. */
  deliveredMessages?: ReadonlySet<string>;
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
  const unsupported = operations.filter((operation) => operation.operationClass
    && !SUPPORTED_CLASSES.has(operation.operationClass) && !SUPPORTED_COMMANDS.has(operation.name ?? ""));
  const complete = undecodable.length === 0 && unsupported.length === 0;
  const decodedOperations = operations.filter((operation) => operation.status === "decoded");
  const named = (name: string) => decodedOperations.filter((operation) => operation.name === name);
  const required = (name: string) => named(name).filter((operation) => !operation.mayHaveReverted);

  const stakeGauges = new Set(named("STAKE_GAUGE").map((operation) => String(operation.args!.gauge).toLowerCase()));
  const positions = readPositions({ tx: input.tx, chainId: input.chainId, movements });
  const relay = relayDrafts({ tx: input.tx, wallet: input.wallet, chainId: input.chainId, movements });
  const migration = migrationDrafts({
    tx: input.tx, wallet: input.wallet, chainId: input.chainId, movements, positions, positionsBefore: input.positionsBefore,
  });
  const ownPositions = positions.filter((position) => !migration.positionKeys.has(`${position.manager}:${position.tokenId}`));
  // Recipients other than the wallet and the router that really received something.
  const outsiders = new Set([
    ...decodedOperations.map(recipientOf),
    ...ownPositions.flatMap((position) => position.collectRecipients
      .filter((recipient) => recipient !== position.manager)),
  ].filter((recipient): recipient is string => Boolean(recipient)
    && recipient !== input.wallet && recipient !== METAROUTER_ADDRESS && recipient !== ZERO_ADDRESS
    && movements.some((movement) => movement.toAddress === recipient)));
  const sentOutside = [...outsiders].some((recipient) => !stakeGauges.has(recipient));
  const basic = v2LiquidityDrafts({
    chainId: input.chainId, wallet: input.wallet, movements, operations: decodedOperations, stakeGauges, sentOutside,
  });
  const gauges = gaugeDrafts({
    chainId: input.chainId, movements, operations: decodedOperations, basicPools: basic.pools, gaugePools: input.basicFacts.gauges,
  });
  const drafts: Draft[] = [
    ...positionDrafts({
      chainId: input.chainId,
      wallet: input.wallet,
      movements,
      positions: ownPositions,
      mintOperations: named("MINT_CL_POSITION"),
      stakeGauges,
      positionsBefore: input.positionsBefore,
      sentOutside,
    }),
    ...gauges.drafts,
    ...basic.drafts,
    ...relay.drafts,
  ];
  const bridges = bridgeDrafts({
    chainId: input.chainId, delivered: input.deliveredMessages, tx: input.tx, wallet: input.wallet, movements, operations: named("BRIDGE_TOKEN"),
  });
  drafts.push(...bridges.drafts);
  const remoteCalls = remoteCallDrafts({ chainId: input.chainId, tx: input.tx, wallet: input.wallet, operations: named("EXECUTE_CROSS_CHAIN") });
  drafts.push(...remoteCalls.drafts);

  drafts.push(...batchClaimDrafts({
    tx: input.tx,
    wallet: input.wallet,
    chainId: input.chainId,
    movements,
    claims: named("CLAIM_GAUGE_REWARDS"),
    unstakes: named("UNSTAKE_GAUGE").length > 0,
    migrates: migration.drafts.length > 0,
    unstakedGauges: named("UNSTAKE_GAUGE").map((operation) => String(operation.args!.gauge).toLowerCase()),
    basicFacts: input.basicFacts,
  }));

  const poolFees = poolFeeClaimDrafts({
    tx: input.tx,
    chainId: input.chainId,
    wallet: input.wallet,
    movements,
    pools: new Set(named("CLAIM_V2_POOL_FEES").map((operation) => String(operation.args!.pool).toLowerCase())),
    outsideReason: "metarouter_recipient_outside_wallet",
    basicFacts: input.basicFacts,
  });
  drafts.push(...poolFees.drafts);

  // Commands that must have run (no allow-revert) but left none of their logs.
  const evidenced: Record<string, boolean> = {
    MINT_CL_POSITION: positions.some((position) => position.minted && position.increase),
    INCREASE_CL_LIQUIDITY: positions.some((position) => position.increase),
    DECREASE_CL_LIQUIDITY: positions.some((position) => position.decrease),
    COLLECT_CL_FEES: positions.some((position) => position.collect),
    BURN_CL_POSITION: positions.some((position) => position.burned),
    DEPOSIT_RELAY: relay.drafts.some((draft) => draft.eventType === "governance_relay_join"),
  };
  const unexplained = [
    ...gauges.unexplained,
    ...basic.unexplained,
    ...bridges.unexplained,
    ...remoteCalls.unexplained,
    ...required("CLAIM_V2_POOL_FEES")
      .filter((operation) => !poolFees.claimedPools.has(String(operation.args!.pool).toLowerCase())),
    ...Object.entries(evidenced).flatMap(([name, found]) => (found ? [] : required(name))),
  ];

  // Swap quantities are not read from pool logs: they are the wallet's net flows
  // minus what the other operations moved, which only holds for a complete batch.
  const net = netByAsset(walletMovements);
  // Migration fees go to the migrator, so only what really moved for the wallet is netted for them.
  for (const [asset, amount] of netByAsset([...drafts.flatMap((draft) => [...draft.movements, ...(draft.unbooked ?? [])]), ...migration.walletMovements])) {
    net.set(asset, (net.get(asset) ?? 0n) - amount);
  }
  const residual = [...net].filter(([, amount]) => amount !== 0n);
  const trusted = complete && unexplained.length === 0 && !relay.sharesUnidentified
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
    const position = (operation: MetarouterOperation) => decodedOperations.indexOf(operation);
    const firstSwap = Math.min(...swaps.map(position));
    const lastSwap = Math.max(...swaps.map(position));
    // Only bridges that left their log ran; a skipped allowed revert sets no boundary.
    const firstBridge = Math.min(...bridges.evidenced.map(position));
    const lastBridge = Math.max(...bridges.evidenced.map(position));
    // Swaps on both sides of a bridge are one aggregate event: its place cannot be told.
    const orderUnresolved = bridges.evidenced.length > 0 && lastSwap > firstBridge && firstSwap < lastBridge;
    const twoSided = swapMovements.some((movement) => movement.direction === "in")
      && swapMovements.some((movement) => movement.direction === "out");
    const firstDeployment = drafts.filter((draft) => ["manual_position_created", "manual_position_increase", "manual_pool_deposit_router", "manual_gauge_stake"].includes(draft.eventType)
      // A bridge only follows the swap when every swap command runs before it.
      || (draft.eventType === "bridge_transfer_out" && lastSwap < firstBridge));
    drafts.push({
      eventType: "swap",
      eventFamily: "swap",
      order: firstDeployment.length ? Math.min(...firstDeployment.map((draft) => draft.order)) - 0.5 : Number.MAX_SAFE_INTEGER - 1,
      reasons: [...(twoSided ? [] : ["swap_quantities_unresolved"]), ...(orderUnresolved ? ["swap_order_unresolved"] : [])],
      movements: swapMovements,
      metadata: {},
    });
  }

  drafts.push(...migration.drafts);

  const batchReasons: string[] = [];
  if (!complete) batchReasons.push("metarouter_unresolved_commands");
  else if (swaps.length === 0 && residual.length > 0) batchReasons.push("wallet_flow_not_explained_by_operations");
  if (outsiders.size > 0) batchReasons.push("metarouter_recipient_outside_wallet");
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
    drafts.push(unresolvedDraft(["metarouter_no_operation_evidence", ...batchReasons], []));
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
  positionsBefore: PositionStateBefore;
  basicFacts?: AeroBasicFacts;
  deliveredMessages?: ReadonlySet<string>;
}): EngineV2Classification[] | null {
  const wallet = input.walletAddress.toLowerCase();
  const basicFacts = input.basicFacts ?? NO_AERO_BASIC_FACTS;
  if (input.tx.receipt_status !== "1" || input.tx.from_address?.toLowerCase() !== wallet) return null;
  const target = lookupAeroContract(input.chainId, input.tx.to_address, basicFacts);
  const selector = (input.tx.input ?? "0x").slice(0, 10).toLowerCase();
  if (target?.protocolVersion !== "aero") return classifyRelayTransaction({ ...input, wallet, selector });
  if ((target.role === "migration_lock" || target.role === "migration_lp") && MIGRATION_SELECTORS.has(selector)) {
    return classifyMigrationTransaction({
      tx: input.tx, wallet, chainId: input.chainId, selector, positionsBefore: input.positionsBefore,
    });
  }
  if (target.role === "metarouter" && selector === EXECUTE_SELECTOR) {
    return classifyMetarouterExecute({
      tx: input.tx, wallet, chainId: input.chainId, positionsBefore: input.positionsBefore, basicFacts, deliveredMessages: input.deliveredMessages,
    });
  }
  if (target.role === "gauge" && CLAIM_SELECTORS.has(selector)) {
    return classifyClaimEmissions({ tx: input.tx, wallet, chainId: input.chainId, gauge: target.address, basicFacts });
  }
  return classifyRelayTransaction({ ...input, wallet, selector });
}

/** Relay or sAERO `Rebalance` logs of any other call; null when there are none. */
function classifyRelayTransaction(input: {
  tx: MoralisDecodedTransaction;
  wallet: string;
  chainId: number;
  selector: string;
}) {
  const movements = extractCanonicalMovements({ walletAddress: input.wallet, transaction: input.tx })
    .filter((movement) => movement.movementKind !== "failed_internal_transfer");
  const { drafts } = relayDrafts({ ...input, movements });
  if (drafts.length === 0) return null;
  const evidence = { sourceClassifier: "aero-relay", selector: input.selector };
  return drafts.sort((left, right) => left.order - right.order).map((draft) => toClassification(draft, evidence));
}
