import { addDecimal, subtractDecimal } from "./money";
import type { EngineV2DomainEventLike, EngineV2EntityLinkLike } from "./chronological-accounting";
import { eventEffect } from "./event-effects";
import { AMBIGUOUS_TOKEN_ID_REASON, eventPositionManager, isAeroEvent, parseNftDepositId } from "./deposit-identity";
import {
  MIGRATION_SOURCE_HISTORY_MISSING_REASON, migratedFromEntityId, ownLinks, weakerConfidence, weakerCoverage,
} from "./migration-links";

export const CURRENT_VALUE_UNKNOWN_REASON = "position_current_value_unknown";
export const REMAINING_LIQUIDITY_UNKNOWN_REASON = "position_remaining_liquidity_unknown";

export type EngineV2DepositProjection = {
  depositId: string;
  tokenId: string | null;
  poolId: string | null;
  status: "open" | "closed" | "unknown";
  openedAt: Date | null;
  closedAt: Date | null;
  openedValueUsd: string | null;
  currentOrCloseValueUsd: string | null;
  capitalInUsd: string;
  capitalOutUsd: string;
  rewardsUsd: string;
  /** Evidenced migration chain: basis and rewards live on the newest deposit only. */
  migratedFromDepositId?: string | null;
  migratedToDepositId?: string | null;
  lifecycle: EngineV2DepositLifecycleProjection[];
  coverageStatus: string;
  confidence: string;
  reasonCodes: string[];
};

export type EngineV2DepositLifecycleProjection = {
  eventId: string | null;
  eventType: string;
  txHash: string;
  occurredAt: Date;
  valueUsd: string | null;
  coverageStatus: string;
  reasonCodes: string[];
  /** Set on migration events: which side of the transfer this deposit is. */
  migrationSide?: "source" | "destination";
  /** Cost basis moved by a linked migration; never capital in or out. */
  basisDeltaUsd?: string;
};

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function asString(value: unknown) {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function asNumberString(value: unknown) {
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return asString(value);
}

function movementRecords(value: unknown) {
  return Array.isArray(value)
    ? value.filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === "object" && !Array.isArray(item))
    : [];
}

function explicitNftIdentityFromMovements(input: {
  event: EngineV2DomainEventLike;
  metadata: Record<string, unknown>;
  evidence: Record<string, unknown>;
}) {
  const direction = input.event.eventType.includes("withdraw") || input.event.eventType.includes("close") ? "out" : "in";
  const candidates = [
    ...movementRecords(input.evidence.movements),
    ...movementRecords(input.metadata.movements),
  ];
  const movement = candidates.find((item) => item.assetType === "erc721" && item.direction === direction) ??
    candidates.find((item) => item.assetType === "erc721");
  return {
    positionManagerAddress: asString(movement?.tokenAddress),
    tokenId: asString(movement?.tokenId),
  };
}

function basicAmmDepositId(metadata: Record<string, unknown>, chainId: number) {
  const explicitDepositId = asString(metadata.depositId);
  if (explicitDepositId) return explicitDepositId;
  if (asString(metadata.depositKind) !== "basic_amm") return null;
  const poolAddress = asString(metadata.poolAddress) ?? asString(metadata.poolId)?.split(":").at(-1) ?? null;
  return poolAddress ? `${chainId}:basic_amm:${poolAddress}` : null;
}

function isBasicAmmDeposit(metadata: Record<string, unknown>, tokenId: string | null) {
  return asString(metadata.depositKind) === "basic_amm" && !tokenId;
}

/** Gauge custody of pool shares: it moves no capital. */
const BASIC_CUSTODY_EVENTS = new Set(["manual_gauge_stake", "manual_gauge_unstake"]);
/** Events of a basic position that add no liquidity, so they never open it. */
const BASIC_NON_LIQUIDITY_EVENTS = new Set([...BASIC_CUSTODY_EVENTS, "manual_gauge_reward_claim", "manual_pool_fee_claim"]);

function basicAmmEpisodeId(baseDepositId: string, episodeIndex: number) {
  return episodeIndex <= 1 ? baseDepositId : `${baseDepositId}:${episodeIndex}`;
}

/**
 * Whether an Aero basic deposit still holds pool shares after a removal, read
 * from the shares its adds minted and its removals burned. Same answers as the
 * closure of a CL position; without both quantities, or when more left than the
 * history shows, nothing is claimed.
 */
function basicClosure(held: bigint | null, removed: string | null) {
  const left = held === null || !removed ? null : held - BigInt(removed);
  if (left === null || left < 0n) return { closure: "unknown", held: null };
  return { closure: left === 0n ? "emptied" : "remaining", held: left };
}

function linkForEvent(links: EngineV2EntityLinkLike[], event: EngineV2DomainEventLike, entityType: string) {
  if (!event.id) return null;
  return links.find((link) => link.domainEventId === event.id && link.entityType === entityType) ?? null;
}

function depositIdentity(event: EngineV2DomainEventLike, links: EngineV2EntityLinkLike[]) {
  const metadata = asRecord(event.metadataJson);
  const evidence = asRecord(event.evidenceJson);
  const movementIdentity = explicitNftIdentityFromMovements({ event, metadata, evidence });
  const depositLink = linkForEvent(links, event, "deposit");
  const positionManager = asString(metadata.positionManagerAddress) ?? asString(evidence.positionManagerAddress) ?? movementIdentity.positionManagerAddress;
  const tokenId = asString(metadata.tokenId) ?? asString(evidence.tokenId) ?? movementIdentity.tokenId;
  const depositId = depositLink?.entityId
    ?? asString(metadata.depositId)
    ?? (positionManager && tokenId ? `${event.chainId}:${positionManager.toLowerCase()}:${tokenId}` : null)
    ?? basicAmmDepositId(metadata, event.chainId);
  const poolLink = linkForEvent(links, event, "pool");
  return {
    depositId,
    tokenId,
    poolId: poolLink?.entityId ?? asString(metadata.poolId) ?? null,
  };
}

function isDepositEvent(event: EngineV2DomainEventLike) {
  return event.eventFamily === "deposit" || event.eventType.startsWith("manual_")
    || (event.eventType === "nft_sent_by_transfer" && Boolean(asString(asRecord(event.metadataJson).positionManagerAddress)));
}

/** Position managers seen for each `chainId:tokenId`, collected up front so event order does not matter. */
function positionManagersByTokenKey(events: EngineV2DomainEventLike[], links: EngineV2EntityLinkLike[]) {
  const managers = new Map<string, Set<string>>();
  for (const event of events) {
    if (!isDepositEvent(event)) continue;
    const { tokenId } = depositIdentity(event, links);
    if (!tokenId) continue;
    const positionManager = eventPositionManager({ event, links, tokenId });
    if (!positionManager) continue;
    const tokenKey = `${event.chainId}:${tokenId}`;
    managers.set(tokenKey, (managers.get(tokenKey) ?? new Set()).add(positionManager));
  }
  return managers;
}

function newDeposit(depositId: string, tokenId: string | null, poolId: string | null): EngineV2DepositProjection {
  return {
    depositId,
    tokenId,
    poolId,
    status: "unknown",
    openedAt: null,
    closedAt: null,
    openedValueUsd: null,
    currentOrCloseValueUsd: null,
    capitalInUsd: "0",
    capitalOutUsd: "0",
    rewardsUsd: "0",
    migratedFromDepositId: null,
    migratedToDepositId: null,
    lifecycle: [],
    coverageStatus: "full",
    confidence: "high",
    reasonCodes: [],
  };
}

function lifecycleEntry(event: EngineV2DomainEventLike, valueUsd: string | null): EngineV2DepositLifecycleProjection {
  return {
    eventId: event.id ?? null,
    eventType: event.eventType,
    txHash: event.txHash,
    occurredAt: event.occurredAt,
    valueUsd,
    coverageStatus: event.coverageStatus,
    reasonCodes: event.reasonCodes,
  };
}

/**
 * Applies a migration to the deposit of the event. With a link, basis, rewards
 * and opening date move from the old deposit; without one nothing is inherited.
 */
function applyMigration(input: {
  event: EngineV2DomainEventLike;
  deposit: EngineV2DepositProjection;
  source: EngineV2DepositProjection | null;
  linked: boolean;
}) {
  const { event, deposit, source } = input;
  const side = !input.linked && asRecord(event.metadataJson).migrationSide === "source" ? "source" : "destination";
  const entry: EngineV2DepositLifecycleProjection = { ...lifecycleEntry(event, null), migrationSide: side };

  if (side === "source") {
    deposit.status = "closed";
    deposit.closedAt = event.occurredAt;
    deposit.lifecycle.push(entry);
    return;
  }

  deposit.status = "open";
  if (input.linked && (!source || !source.openedAt)) {
    if (deposit.coverageStatus === "full") deposit.coverageStatus = "partial";
    deposit.reasonCodes = [...new Set([...deposit.reasonCodes, MIGRATION_SOURCE_HISTORY_MISSING_REASON])];
  }
  if (source) {
    const basisUsd = subtractDecimal(source.capitalInUsd, source.capitalOutUsd);
    deposit.migratedFromDepositId = source.depositId;
    deposit.openedAt = source.openedAt;
    deposit.openedValueUsd = source.openedValueUsd;
    deposit.capitalInUsd = addDecimal(deposit.capitalInUsd, source.capitalInUsd);
    deposit.capitalOutUsd = addDecimal(deposit.capitalOutUsd, source.capitalOutUsd);
    deposit.rewardsUsd = addDecimal(deposit.rewardsUsd, source.rewardsUsd);
    deposit.coverageStatus = weakerCoverage(deposit.coverageStatus, source.coverageStatus);
    deposit.confidence = weakerConfidence(deposit.confidence, source.confidence);
    deposit.reasonCodes = [...new Set([...deposit.reasonCodes, ...source.reasonCodes])];
    entry.basisDeltaUsd = basisUsd;

    source.migratedToDepositId = deposit.depositId;
    source.status = "closed";
    source.closedAt = event.occurredAt;
    source.openedValueUsd = null;
    source.currentOrCloseValueUsd = null;
    source.capitalInUsd = "0";
    source.capitalOutUsd = "0";
    source.rewardsUsd = "0";
    source.lifecycle.push({ ...lifecycleEntry(event, null), migrationSide: "source", basisDeltaUsd: subtractDecimal("0", basisUsd) });
  }
  deposit.openedAt ??= event.occurredAt;
  deposit.lifecycle.push(entry);
}

export function accountManualDeposits(input: {
  events: EngineV2DomainEventLike[];
  links?: EngineV2EntityLinkLike[];
}) {
  const allLinks = input.links ?? [];
  const links = ownLinks(allLinks);
  const deposits = new Map<string, EngineV2DepositProjection>();
  // Keyed by `chainId:positionManager:tokenId`, or `chainId:tokenId` when no position manager is known.
  const knownDepositByIdentity = new Map<string, string>();
  const managersByTokenKey = positionManagersByTokenKey(input.events, links);
  const ambiguousTokenKeys = new Set<string>();
  const activeBasicDepositByBaseId = new Map<string, string>();
  const nextBasicDepositEpisodeByBaseId = new Map<string, number>();
  // Pool shares of the open Aero basic episode; null once the history cannot give them.
  const basicSharesByBaseId = new Map<string, bigint | null>();
  // Closed by withdrawing everything without a burn: the same position can be funded again.
  const emptiedDeposits = new Set<string>();

  for (const event of input.events) {
    if (!isDepositEvent(event)) continue;
    const identity = depositIdentity(event, links);
    const metadata = asRecord(event.metadataJson);
    let identityKey: string | null = null;
    let depositId = identity.depositId;
    if (identity.tokenId) {
      const tokenKey = `${event.chainId}:${identity.tokenId}`;
      const managers = managersByTokenKey.get(tokenKey);
      let positionManager = eventPositionManager({ event, links, tokenId: identity.tokenId });
      if (!positionManager && managers && managers.size > 1) {
        ambiguousTokenKeys.add(tokenKey);
        continue;
      }
      positionManager ??= managers ? [...managers][0]! : null;
      identityKey = positionManager ? `${event.chainId}:${positionManager}:${identity.tokenId}` : tokenKey;
      const namedManager = parseNftDepositId(depositId)?.positionManagerAddress;
      if (positionManager && (!depositId || (namedManager && namedManager !== positionManager))) {
        depositId = identityKey;
      }
      depositId = knownDepositByIdentity.get(identityKey) ?? depositId;
    }
    const basicAmm = isBasicAmmDeposit(metadata, identity.tokenId);
    const aeroBasic = basicAmm && isAeroEvent(metadata);
    if (basicAmm && identity.depositId) {
      const activeDepositId = activeBasicDepositByBaseId.get(identity.depositId) ?? null;
      if (activeDepositId) {
        depositId = activeDepositId;
      } else {
        // On Aero these belong to the open episode or to none.
        if (aeroBasic && BASIC_NON_LIQUIDITY_EVENTS.has(event.eventType)) continue;
        const nextEpisode = (nextBasicDepositEpisodeByBaseId.get(identity.depositId) ?? 0) + 1;
        nextBasicDepositEpisodeByBaseId.set(identity.depositId, nextEpisode);
        depositId = basicAmmEpisodeId(identity.depositId, nextEpisode);
        activeBasicDepositByBaseId.set(identity.depositId, depositId);
        basicSharesByBaseId.set(identity.depositId, 0n);
      }
    }
    if (!depositId) continue;
    if (identityKey) {
      knownDepositByIdentity.set(identityKey, depositId);
    }

    const valueUsd = asNumberString(metadata.valueUsd) ?? asNumberString(metadata.valueUsdAtEvent);
    const existing = deposits.get(depositId) ?? newDeposit(depositId, identity.tokenId, identity.poolId);

    if (event.coverageStatus !== "full") existing.coverageStatus = event.coverageStatus;
    if (event.confidence !== "high") existing.confidence = event.confidence;
    existing.reasonCodes = [...new Set([...existing.reasonCodes, ...event.reasonCodes])];
    if (!existing.poolId && identity.poolId) existing.poolId = identity.poolId;

    if (event.eventType === "lp_migrated") {
      const fromId = migratedFromEntityId(allLinks, event, "deposit");
      const source = fromId ? deposits.get(knownDepositByIdentity.get(fromId) ?? fromId) ?? null : null;
      applyMigration({ event, deposit: existing, source, linked: Boolean(fromId) });
      deposits.set(depositId, existing);
      continue;
    }

    const shares = aeroBasic ? asString(metadata.poolShareAmountRaw) : null;
    const held = aeroBasic && identity.depositId ? basicSharesByBaseId.get(identity.depositId) ?? null : null;
    if (aeroBasic && identity.depositId && event.eventType === "manual_pool_deposit_router") {
      basicSharesByBaseId.set(identity.depositId, held === null || !shares ? null : held + BigInt(shares));
    }

    if (event.eventType === "nft_sent_by_transfer") {
      // The position left the wallet: nothing was withdrawn, and no log says what it was worth.
      existing.status = "closed";
      existing.closedAt = event.occurredAt;
      existing.currentOrCloseValueUsd = null;
      existing.lifecycle.push(lifecycleEntry(event, null));
      deposits.set(depositId, existing);
      continue;
    }

    const effect = eventEffect(event.eventType);
    if (effect === "capital_in" || effect === "custody_change") {
      if (event.eventType === "manual_position_increase" && emptiedDeposits.delete(depositId)) {
        existing.status = "open";
        existing.closedAt = null;
      }
      existing.status = existing.status === "closed" ? "closed" : "open";
      existing.openedAt ??= event.occurredAt;
      if (effect === "capital_in") {
        existing.openedValueUsd ??= valueUsd;
        existing.capitalInUsd = addDecimal(existing.capitalInUsd, valueUsd);
      }
    }
    if (effect === "capital_out") {
      existing.capitalOutUsd = addDecimal(existing.capitalOutUsd, valueUsd);
      existing.currentOrCloseValueUsd = valueUsd ?? existing.currentOrCloseValueUsd;
      // Set for Aero positions only; other withdrawals close as before.
      let closure = asString(metadata.positionClosure);
      if (aeroBasic && identity.depositId) {
        const removal = basicClosure(held, shares);
        basicSharesByBaseId.set(identity.depositId, removal.held);
        closure = removal.closure;
      }
      if (closure === "remaining") {
        existing.status = "open";
      } else if (closure === "unknown") {
        existing.status = "unknown";
        if (existing.coverageStatus === "full") existing.coverageStatus = "partial";
        existing.reasonCodes = [...new Set([...existing.reasonCodes, REMAINING_LIQUIDITY_UNKNOWN_REASON])];
      } else {
        existing.status = "closed";
        existing.closedAt = event.occurredAt;
        if (closure === "emptied") emptiedDeposits.add(depositId);
      }
    }
    if (effect === "fee_income" || effect === "reward_income") {
      existing.rewardsUsd = addDecimal(existing.rewardsUsd, valueUsd);
    }
    existing.lifecycle.push(lifecycleEntry(event, valueUsd));
    deposits.set(depositId, existing);

    // An Aero basic episode lasts until its shares are known to be gone.
    if (basicAmm && identity.depositId && effect === "capital_out"
      && (!aeroBasic || existing.status === "closed")) {
      activeBasicDepositByBaseId.delete(identity.depositId);
    }
  }

  // The skipped event belongs to one of these deposits; flag them all instead of guessing which.
  for (const tokenKey of ambiguousTokenKeys) {
    const [chainId, tokenId] = tokenKey.split(":");
    for (const positionManager of managersByTokenKey.get(tokenKey) ?? []) {
      const deposit = deposits.get(knownDepositByIdentity.get(`${chainId}:${positionManager}:${tokenId}`) ?? "");
      if (!deposit) continue;
      if (deposit.coverageStatus === "full") deposit.coverageStatus = "partial";
      deposit.reasonCodes = [...new Set([...deposit.reasonCodes, AMBIGUOUS_TOKEN_ID_REASON])];
    }
  }

  // An open position stands at the capital still in it; its first add alone would hide later ones.
  for (const deposit of deposits.values()) {
    const netCapital = subtractDecimal(deposit.capitalInUsd, deposit.capitalOutUsd);
    const netCapitalUsd = Number(netCapital);
    if (deposit.status !== "open") continue;
    if (netCapitalUsd > 0) {
      deposit.currentOrCloseValueUsd = netCapital;
    } else if (Number(deposit.capitalOutUsd) > 0) {
      // Withdrawals cover the capital: the history no longer says what the position is worth.
      deposit.currentOrCloseValueUsd = null;
      if (deposit.coverageStatus === "full") deposit.coverageStatus = "partial";
      deposit.reasonCodes = [...new Set([...deposit.reasonCodes, CURRENT_VALUE_UNKNOWN_REASON])];
    }
  }

  return [...deposits.values()];
}
