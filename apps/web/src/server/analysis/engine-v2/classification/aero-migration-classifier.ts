/**
 * Aerodrome to Aero migrations (odd/tasks/aero-fase-2-protocolo-aero.md S5).
 *
 * A migration is a neutral event: never capital in or out, never a reward. Old
 * and new identities are linked only when the migrator's own event and the NFT
 * movements of the same transaction name exactly one of each. Otherwise both
 * sides stay partial with `migration_link_unresolved`; nothing is paired by pool,
 * time or amount.
 * - Lock: `VeNFTMigrated` names the old token id; the new escrow mints the new one.
 * - Liquid AERO: `LiquidMigrated`, one to one, with both token transfers.
 * - LP: `MigratedSlipstreamToSliptream` names both token ids. Per token
 *   P + F = N + L: principal collected, fees, deposited in the new position and
 *   returned to the wallet. F is income; P - N is principal returned when
 *   positive and capital added to the new position (reinvested fees) when
 *   negative, so the wallet gets exactly L. A token that does not reconcile
 *   moves nothing. Without the old position's opening in history the amounts stay
 *   as `Collect - Decrease` says, and the migration is partial.
 */
import { ZERO_ADDRESS, type MoralisDecodedTransaction } from "@/server/analysis/decoded-history";
import { extractCanonicalMovements } from "@/server/analysis/engine-v2/canonicalization/canonical-movements";
import { listProtocolContracts, lookupProtocolContract, type ProtocolContractRole, type ProtocolVersion } from "@/server/protocols/registry";

import {
  logIndexOf,
  positionFlow,
  quantity,
  readPositions,
  toClassification,
  toEventMovement,
  type Amounts,
  type Draft,
  type Movement,
  type Position,
} from "./aero-draft";
import { splitCollect, type PositionStateBefore } from "./position-ledger";
import type { EngineV2Classification, EngineV2EventMovement } from "./base-classifiers";

/** `depositVeNFT`, `depositLiquid` and `migrateSlipstreamToSlipstream`. */
export const MIGRATION_SELECTORS = new Set(["0xc0ddab40", "0x781ba9b8", "0x0553db0c"]);
const LP_SELECTOR = "0x0553db0c";
const LOCK_SELECTOR = "0xc0ddab40";

const LINK_UNRESOLVED = "migration_link_unresolved";

type MigrationInput = {
  tx: MoralisDecodedTransaction;
  wallet: string;
  chainId: number;
  movements: Movement[];
  positions: Position[];
  positionsBefore: PositionStateBefore;
};

export type MigrationDrafts = {
  drafts: Draft[];
  /** `manager:tokenId` of the positions these drafts account for. */
  positionKeys: Set<string>;
  /** The wallet's own fungible movements these drafts explain. */
  walletMovements: EngineV2EventMovement[];
};

/** Events with this name emitted by a registered migrator, with their log position. */
function migratorEvents(input: MigrationInput, role: ProtocolContractRole, label: string) {
  return (input.tx.logs ?? []).flatMap((log, index) => {
    if (lookupProtocolContract(input.chainId, log.address)?.role !== role || log.decoded_event?.label !== label) return [];
    const params = new Map((log.decoded_event.params ?? []).map((param) => [param.name, String(param.value).toLowerCase()]));
    return [{ params, order: Number(log.log_index ?? index) }];
  });
}

const walletSide = (movement: Movement) => movement.direction === "in" || movement.direction === "out";

function lockDrafts(input: MigrationInput): Draft[] {
  const events = migratorEvents(input, "migration_lock", "VeNFTMigrated");
  const escrowMoves = (version: ProtocolVersion) => input.movements.filter((movement) => {
    if (movement.assetType !== "erc721" || !movement.tokenId) return false;
    const contract = lookupProtocolContract(input.chainId, movement.tokenAddress);
    return contract?.role === "voting_escrow" && contract.protocolVersion === version;
  });
  const lockKey = (movement: Movement) => `${movement.tokenAddress}:${movement.tokenId}`;
  const legacy = escrowMoves("aerodrome");
  const current = escrowMoves("aero");
  const sent = [...new Map(legacy.filter((movement) => movement.direction === "out").map((movement) => [lockKey(movement), movement])).values()];
  // New locks that were minted in this transaction and ended up with the wallet.
  const lastOwner = new Map(current.map((movement) => [lockKey(movement), movement]));
  const received = current
    .filter((movement) => movement.movementKind === "mint" && lastOwner.get(lockKey(movement))?.toAddress === input.wallet)
    .map((mint) => lastOwner.get(lockKey(mint))!);

  const [migrated] = events;
  const oldLock = events.length === 1
    ? sent.filter((movement) => movement.tokenId === migrated!.params.get("_v2TokenId"))
    : [];
  const linked = events.length === 1 && migrated!.params.get("_recipient") === input.wallet
    && received.length === 1 && oldLock.length === 1 && sent.length === 1;
  // A new lock is only a migration when the migrator says so or was the contract called.
  const calledMigrator = lookupProtocolContract(input.chainId, input.tx.to_address)?.role === "migration_lock";
  if (events.length === 0 && (!calledMigrator || received.length === 0)) return [];

  const nftMovements = (movements: Movement[]) => movements.filter(walletSide).map(toEventMovement);
  const draft = (movement: Movement, side: "source" | "destination", extra: Record<string, unknown>): Draft => ({
    eventType: "lock_migrated",
    eventFamily: "governance",
    order: events[0]?.order ?? logIndexOf(movement),
    reasons: linked ? [] : [LINK_UNRESOLVED],
    movements: nftMovements(linked ? [oldLock[0]!, movement] : [movement]),
    metadata: {
      sourceSurface: "governance",
      protocolSurface: "voting_escrow",
      governanceEventId: `${input.tx.hash.toLowerCase()}:lock_migrated:${movement.tokenId}`,
      lockTokenId: movement.tokenId,
      tokenId: movement.tokenId,
      votingEscrowAddress: movement.tokenAddress,
      migrationSide: side,
      ...extra,
    },
  });

  if (linked) {
    const out = migrated!.params.get("_out");
    return [draft(received[0]!, "destination", {
      migratedFromLockKey: `${input.chainId}:${oldLock[0]!.tokenAddress}:${oldLock[0]!.tokenId}`,
      ...(out ? { amountRaw: out } : {}),
    })];
  }
  return [
    ...sent.map((movement) => draft(movement, "source", {})),
    ...received.map((movement) => draft(movement, "destination", {})),
  ];
}

function liquidDrafts(input: MigrationInput): { drafts: Draft[]; walletMovements: EngineV2EventMovement[] } {
  const aeroToken = (version: ProtocolVersion) =>
    listProtocolContracts({ chainId: input.chainId, role: "aero_token", protocolVersion: version })[0]?.address ?? null;
  const from = aeroToken("aerodrome");
  const to = aeroToken("aero");
  const walletMovements: EngineV2EventMovement[] = [];
  const events = migratorEvents(input, "migration_lock", "LiquidMigrated");
  const drafts = events.map((event): Draft => {
    const amountIn = event.params.get("_amountIn") ?? null;
    const out = event.params.get("_out") ?? null;
    const find = (token: string | null, direction: "in" | "out", amount: string | null) => input.movements.find((movement) =>
      movement.assetType === "erc20" && movement.direction === direction && movement.tokenAddress === token && movement.amountRaw === amount);
    const spent = find(from, "out", amountIn);
    const received = find(to, "in", out);
    const movements = [spent, received].filter((movement): movement is Movement => Boolean(movement)).map(toEventMovement);
    walletMovements.push(...movements);
    const oneToOne = events.length === 1 && Boolean(spent && received) && amountIn === out;
    return {
      eventType: "liquid_migrated",
      eventFamily: "activity",
      order: event.order,
      reasons: oneToOne ? [] : ["liquid_migration_unresolved"],
      movements,
      metadata: {
        sourceSurface: "wallet",
        fromTokenAddress: from,
        toTokenAddress: to,
        ...(oneToOne ? { amountRaw: out } : {}),
      },
    };
  });
  return { drafts, walletMovements };
}

function lpDrafts(input: MigrationInput): MigrationDrafts {
  const events = migratorEvents(input, "migration_lp", "MigratedSlipstreamToSliptream");
  const migrator = listProtocolContracts({ chainId: input.chainId, role: "migration_lp" })[0]?.address ?? null;
  const keyOf = (position: Position) => `${position.manager}:${position.tokenId}`;
  const versionOf = (position: Position) => lookupProtocolContract(input.chainId, position.manager)?.protocolVersion;
  const nftMove = (position: Position, direction: "in" | "out") => input.movements.find((movement) =>
    movement.assetType === "erc721" && movement.tokenAddress === position.manager
    && movement.tokenId === position.tokenId && movement.direction === direction);
  const gone = (position: Position) => !position.minted && versionOf(position) === "aerodrome" && Boolean(nftMove(position, "out"));
  const arrived = (position: Position) => Boolean(position.minted) && versionOf(position) === "aero"
    && Boolean(position.increase) && position.owner === input.wallet;

  const pairs = events.flatMap((event) => {
    const sources = input.positions.filter((position) => gone(position) && position.tokenId === event.params.get("fromTokenId"));
    const targets = input.positions.filter((position) => arrived(position) && position.tokenId === event.params.get("toTokenId"));
    return sources.length === 1 && targets.length === 1 ? [{ source: sources[0]!, target: targets[0]!, order: event.order }] : [];
  });
  // Leftovers come from the migrator itself, so no other flow of a batch is mistaken for them.
  const leftovers = input.movements.filter((movement) => movement.direction === "in" && movement.assetType === "erc20"
    && movement.fromAddress === migrator);

  // Without the explicit event a position only counts as migrating when the transaction calls the migrator
  // or the migrator itself took the old NFT or returned tokens.
  const calledMigrator = (input.tx.to_address ?? "").toLowerCase() === migrator;
  const involved = calledMigrator || events.length > 0
    || input.movements.some((movement) => movement.toAddress === migrator || movement.fromAddress === migrator);
  if (!involved) return { drafts: [], positionKeys: new Set(), walletMovements: [] };

  const paired = new Set(pairs.flatMap((pair) => [keyOf(pair.source), keyOf(pair.target)]));
  const sources = input.positions.filter(gone);
  const targets = input.positions.filter(arrived);
  const positionKeys = new Set([...sources, ...targets].map(keyOf));
  const excluded = [input.wallet, ...(migrator ? [migrator] : []), ZERO_ADDRESS];

  const identity = (position: Position, pool: string | null) => ({
    sourceSurface: "deposit",
    tokenId: position.tokenId,
    positionManagerAddress: position.manager,
    depositId: `${input.chainId}:${position.manager}:${position.tokenId}`,
    ...(pool ? { poolAddress: pool, poolId: `${input.chainId}:${pool}`, primaryPoolId: `${input.chainId}:${pool}` } : {}),
  });

  const targetFlow = (target: Position) =>
    positionFlow({ movements: input.movements, events: target.increases, side: "toAddress", excluded });
  const targetPool = (target: Position) => targetFlow(target).pool;
  const sourceFlow = (source: Position) =>
    positionFlow({ movements: input.movements, events: source.collects, side: "fromAddress", excluded, tolerance: 1n });
  const drafts: Draft[] = [];
  const sourcePools = new Map<string, string | null>();
  for (const source of sources) sourcePools.set(keyOf(source), sourceFlow(source).pool);
  const leftoverMovements = leftovers.map(toEventMovement);

  // The identity needs one old position and, if a new one arrived, the link to it.
  const source = sources.length === 1 ? sources[0]! : null;
  const target = targets.length === 1 && pairs.length === 1 && pairs[0]!.target === targets[0] && pairs[0]!.source === source
    ? targets[0]!
    : null;
  const separable = Boolean(source) && (targets.length === 0 || target !== null);
  let unreconciled = sources.length > 0 && !separable;

  // Reinvested fees are booked as an increase, so they are not carried principal.
  const reinvested = new Map<string, bigint>();

  if (source && separable) {
    const split = splitCollect(source, input.positionsBefore(keyOf(source)));
    const { tokens: collectedTokens, short } = sourceFlow(source);
    const depositedTokens = target ? targetFlow(target).tokens : [null, null];
    const deposited = target?.increase ?? [0n, 0n];
    const amountsByToken = new Map<string, { fees: bigint; principal: bigint; deposited: bigint; returned: bigint }>();
    const of = (token: string) => {
      const amounts = amountsByToken.get(token) ?? { fees: 0n, principal: 0n, deposited: 0n, returned: 0n };
      amountsByToken.set(token, amounts);
      return amounts;
    };
    const add = (amounts: Amounts, field: "fees" | "principal" | "deposited") => {
      const tokens = field === "deposited" ? depositedTokens : collectedTokens;
      amounts.forEach((amount, index) => {
        if (amount === 0n) return;
        if (tokens[index]) of(tokens[index]!)[field] += amount;
        else unreconciled = true;
      });
    };
    // Book what arrived: take the rounding shortfall out of the part that holds it.
    const fromFees = [...split.fees] as Amounts;
    const fromPrincipal = [...split.principal] as Amounts;
    short.forEach((missing, index) => {
      const holder = [fromFees, fromPrincipal].find((part) => part[index]! >= missing);
      if (holder) holder[index] = holder[index]! - missing;
    });
    add(fromFees, "fees");
    add(fromPrincipal, "principal");
    add(deposited as Amounts, "deposited");
    for (const movement of leftovers) of(movement.tokenAddress!).returned += BigInt(movement.amountRaw ?? "0");

    const fees: EngineV2EventMovement[] = [];
    const returned: EngineV2EventMovement[] = [];
    const added: EngineV2EventMovement[] = [];
    // An unnamed token could be any of the others, so then nothing is booked.
    for (const [token, amounts] of unreconciled ? [] : amountsByToken) {
      const net = amounts.principal - amounts.deposited;
      if (!split.feesKnown || amounts.fees + net !== amounts.returned) {
        unreconciled = true;
        continue;
      }
      if (amounts.fees > 0n) fees.push(quantity("in", token, amounts.fees));
      if (net > 0n) returned.push(quantity("in", token, net));
      if (net < 0n) {
        added.push(quantity("out", token, -net));
        reinvested.set(token, -net);
      }
    }

    const pool = sourcePools.get(keyOf(source)) ?? null;
    if (fees.length > 0) {
      drafts.push({
        eventType: "manual_position_fee_claim",
        eventFamily: "deposit",
        order: source.collectOrder,
        reasons: [],
        movements: fees,
        metadata: {
          ...identity(source, pool),
          rewardType: "fee_claim",
          rewardItems: fees.map((movement) => ({ tokenAddress: movement.tokenAddress, amountRaw: movement.amountRaw })),
        },
      });
    }
    if (returned.length > 0) {
      drafts.push({
        eventType: "manual_position_withdraw",
        eventFamily: "deposit",
        order: leftovers.length ? logIndexOf(leftovers[0]!) : source.collectOrder,
        reasons: [],
        movements: returned,
        metadata: { ...identity(source, pool), positionBurned: Boolean(source.burned) },
      });
    }
    if (target && added.length > 0) {
      drafts.push({
        eventType: "manual_position_increase",
        eventFamily: "deposit",
        // After the transfer that opens the new position.
        order: Number.MAX_SAFE_INTEGER - 1.5,
        reasons: [],
        movements: added,
        metadata: identity(target, targetPool(target)),
      });
    }
  } else if (sources.length === 0 && leftoverMovements.length > 0) {
    drafts.push({
      eventType: "manual_position_withdraw",
      eventFamily: "deposit",
      order: logIndexOf(leftovers[0]!),
      reasons: ["migration_leftover_unattributed"],
      movements: leftoverMovements,
      metadata: { sourceSurface: "deposit" },
    });
  }

  const migrated = (position: Position, side: "source" | "destination", extra: {
    order: number; reasons: string[]; pool: string | null; movements: Array<Movement | undefined>; metadata?: Record<string, unknown>;
  }): Draft => ({
    eventType: "lp_migrated",
    eventFamily: "deposit",
    // Always after the fees and leftovers of the old position.
    order: Number.MAX_SAFE_INTEGER - 2,
    reasons: extra.reasons,
    movements: extra.movements.filter((movement): movement is Movement => Boolean(movement)).map(toEventMovement),
    metadata: { ...identity(position, extra.pool), migrationSide: side, ...extra.metadata },
  });
  for (const pair of pairs) {
    drafts.push(migrated(pair.target, "destination", {
      order: pair.order,
      reasons: (pair.source.decrease ?? []).some((amount, index) => amount > (pair.source.collect?.[index] ?? 0n))
        ? ["principal_not_collected_in_tx"]
        : [],
      pool: targetPool(pair.target),
      movements: [nftMove(pair.source, "out"), nftMove(pair.target, "in")],
      metadata: {
        migratedFromDepositId: `${input.chainId}:${pair.source.manager}:${pair.source.tokenId}`,
        carriedQuantities: targetFlow(pair.target).tokens.flatMap((token, index) => {
          const amount = token ? (pair.target.increase?.[index] ?? 0n) - (reinvested.get(token) ?? 0n) : 0n;
          return token && amount > 0n ? [{ tokenAddress: token, amountRaw: String(amount) }] : [];
        }),
      },
    }));
  }
  for (const source of sources.filter((position) => !paired.has(keyOf(position)))) {
    drafts.push(migrated(source, "source", {
      order: source.decreaseOrder, reasons: [LINK_UNRESOLVED], pool: sourcePools.get(keyOf(source)) ?? null,
      movements: [nftMove(source, "out")],
      metadata: { unresolvedMovements: leftoverMovements },
    }));
  }
  for (const target of targets.filter((position) => !paired.has(keyOf(position)))) {
    drafts.push(migrated(target, "destination", {
      order: target.increaseOrder, reasons: [LINK_UNRESOLVED], pool: targetPool(target),
      movements: [nftMove(target, "in")],
    }));
  }

  if (unreconciled) {
    for (const draft of drafts) draft.reasons.push("migration_amounts_unreconciled");
  }
  if (sources.some((position) => !splitCollect(position, input.positionsBefore(keyOf(position))).openingKnown)) {
    for (const draft of drafts) draft.reasons.push("position_collect_split_unresolved");
  }
  return { drafts, positionKeys, walletMovements: leftoverMovements };
}

/** Migration events evidenced by the logs of a transaction; empty when there are none. */
export function migrationDrafts(input: MigrationInput): MigrationDrafts {
  const liquid = liquidDrafts(input);
  const lp = lpDrafts(input);
  return {
    drafts: [...lockDrafts(input), ...liquid.drafts, ...lp.drafts],
    positionKeys: lp.positionKeys,
    walletMovements: [...liquid.walletMovements, ...lp.walletMovements],
  };
}

/** A direct call to a migrator. Without evidence it stays unresolved and moves nothing. */
export function classifyMigrationTransaction(input: {
  tx: MoralisDecodedTransaction;
  wallet: string;
  chainId: number;
  selector: string;
  positionsBefore: PositionStateBefore;
}): EngineV2Classification[] {
  const movements = extractCanonicalMovements({ walletAddress: input.wallet, transaction: input.tx })
    .filter((movement) => movement.movementKind !== "failed_internal_transfer");
  const positions = readPositions({ tx: input.tx, chainId: input.chainId, movements });
  const { drafts } = migrationDrafts({ ...input, movements, positions });
  const evidence = { sourceClassifier: "aero-migration", selector: input.selector };
  if (drafts.length === 0) {
    drafts.push({
      eventType: input.selector === LP_SELECTOR ? "lp_migrated" : input.selector === LOCK_SELECTOR ? "lock_migrated" : "liquid_migrated",
      eventFamily: "activity",
      order: 0,
      reasons: ["migration_without_evidence"],
      unresolved: true,
      movements: [],
      metadata: { walletMovements: movements.filter(walletSide).map(toEventMovement) },
    });
  }
  return drafts.sort((left, right) => left.order - right.order).map((draft) => toClassification(draft, evidence));
}
