import type { EngineV2DomainEventLike, EngineV2EntityLinkLike } from "./chronological-accounting";
import { AMBIGUOUS_TOKEN_ID_REASON, eventPositionManager, parseNftDepositId } from "./deposit-identity";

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

function basicAmmEpisodeId(baseDepositId: string, episodeIndex: number) {
  return episodeIndex <= 1 ? baseDepositId : `${baseDepositId}:${episodeIndex}`;
}

function addDecimal(left: string, right: string | null) {
  if (!right) return left;
  const total = Number(left) + Number(right);
  return Number.isFinite(total) ? String(total) : left;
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
  return event.eventFamily === "deposit" || event.eventType.startsWith("manual_");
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

export function accountManualDeposits(input: {
  events: EngineV2DomainEventLike[];
  links?: EngineV2EntityLinkLike[];
}) {
  const links = input.links ?? [];
  const deposits = new Map<string, EngineV2DepositProjection>();
  // Keyed by `chainId:positionManager:tokenId`, or `chainId:tokenId` when no position manager is known.
  const knownDepositByIdentity = new Map<string, string>();
  const managersByTokenKey = positionManagersByTokenKey(input.events, links);
  const ambiguousTokenKeys = new Set<string>();
  const activeBasicDepositByBaseId = new Map<string, string>();
  const nextBasicDepositEpisodeByBaseId = new Map<string, number>();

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
    if (basicAmm && identity.depositId) {
      const activeDepositId = activeBasicDepositByBaseId.get(identity.depositId) ?? null;
      if (activeDepositId) {
        depositId = activeDepositId;
      } else {
        const nextEpisode = (nextBasicDepositEpisodeByBaseId.get(identity.depositId) ?? 0) + 1;
        nextBasicDepositEpisodeByBaseId.set(identity.depositId, nextEpisode);
        depositId = basicAmmEpisodeId(identity.depositId, nextEpisode);
        activeBasicDepositByBaseId.set(identity.depositId, depositId);
      }
    }
    if (!depositId) continue;
    if (identityKey) {
      knownDepositByIdentity.set(identityKey, depositId);
    }

    const valueUsd = asNumberString(metadata.valueUsd) ?? asNumberString(metadata.valueUsdAtEvent);
    const existing = deposits.get(depositId) ?? {
      depositId,
      tokenId: identity.tokenId,
      poolId: identity.poolId,
      status: "unknown",
      openedAt: null,
      closedAt: null,
      openedValueUsd: null,
      currentOrCloseValueUsd: null,
      capitalInUsd: "0",
      capitalOutUsd: "0",
      rewardsUsd: "0",
      lifecycle: [],
      coverageStatus: "full",
      confidence: "high",
      reasonCodes: [],
    } satisfies EngineV2DepositProjection;

    if (event.coverageStatus !== "full") existing.coverageStatus = event.coverageStatus;
    if (event.confidence !== "high") existing.confidence = event.confidence;
    existing.reasonCodes = [...new Set([...existing.reasonCodes, ...event.reasonCodes])];
    if (!existing.poolId && identity.poolId) existing.poolId = identity.poolId;

    if (event.eventType.includes("open") || event.eventType.includes("created") || event.eventType.includes("mint") || event.eventType.includes("deposit") || event.eventType.includes("increase") || event.eventType.includes("stake")) {
      existing.status = existing.status === "closed" ? "closed" : "open";
      existing.openedAt ??= event.occurredAt;
      existing.openedValueUsd ??= valueUsd;
      existing.capitalInUsd = addDecimal(existing.capitalInUsd, valueUsd);
    }
    if (event.eventType.includes("decrease") || event.eventType.includes("withdraw") || event.eventType.includes("close")) {
      existing.capitalOutUsd = addDecimal(existing.capitalOutUsd, valueUsd);
      existing.currentOrCloseValueUsd = valueUsd ?? existing.currentOrCloseValueUsd;
      if (event.eventType.includes("close") || event.eventType.includes("withdraw")) {
        existing.status = "closed";
        existing.closedAt = event.occurredAt;
      }
    }
    if (event.eventType.includes("collect") || event.eventType.includes("reward") || event.eventType.includes("claim")) {
      existing.rewardsUsd = addDecimal(existing.rewardsUsd, valueUsd);
    }
    existing.lifecycle.push({
      eventId: event.id ?? null,
      eventType: event.eventType,
      txHash: event.txHash,
      occurredAt: event.occurredAt,
      valueUsd,
      coverageStatus: event.coverageStatus,
      reasonCodes: event.reasonCodes,
    });
    deposits.set(depositId, existing);

    if (basicAmm && identity.depositId && (event.eventType.includes("close") || event.eventType.includes("withdraw"))) {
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

  return [...deposits.values()];
}
