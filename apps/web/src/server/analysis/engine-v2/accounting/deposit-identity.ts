import { lookupProtocolContract } from "@/server/protocols/registry";

import type { EngineV2DomainEventLike, EngineV2EntityLinkLike } from "./chronological-accounting";

/**
 * A manual NFT deposit is identified by `chainId:positionManager:tokenId`. Token
 * ids collide across position managers, and the address recorded on an event is
 * not always one (a gauge claim records the gauge), so only addresses registered
 * as position managers count as known.
 */

export const AMBIGUOUS_TOKEN_ID_REASON = "ambiguous_position_manager_token_id";
export const UNKNOWN_DEPOSIT_FOR_MANAGER_REASON = "unknown_deposit_for_position_manager";

const NFT_DEPOSIT_ID_PATTERN = /^(\d+):(0x[a-f0-9]{40}):(\d+)$/i;

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

export function parseNftDepositId(depositId: string | null | undefined) {
  const match = depositId?.match(NFT_DEPOSIT_ID_PATTERN);
  if (!match) return null;
  return { chainId: Number(match[1]), positionManagerAddress: match[2]!.toLowerCase(), tokenId: match[3]! };
}

export function knownPositionManager(chainId: number, address: unknown) {
  if (typeof address !== "string") return null;
  const contract = lookupProtocolContract(chainId, address);
  return contract?.role === "position_manager" ? contract.address : null;
}

export function eventPositionManager(input: {
  event: EngineV2DomainEventLike;
  links: EngineV2EntityLinkLike[];
  tokenId: string;
}) {
  const metadata = asRecord(input.event.metadataJson);
  const evidence = asRecord(input.event.evidenceJson);
  const movementAddresses = [evidence.movements, metadata.movements]
    .flatMap((value) => (Array.isArray(value) ? value.map(asRecord) : []))
    .filter((movement) => movement.assetType === "erc721" && movement.tokenId === input.tokenId)
    .map((movement) => movement.tokenAddress);
  const depositIdAddresses = [
    ...input.links
      .filter((link) => link.domainEventId === input.event.id && link.entityType === "deposit")
      .map((link) => link.entityId),
    typeof metadata.depositId === "string" ? metadata.depositId : null,
  ]
    .map(parseNftDepositId)
    .filter((parsed) => parsed?.tokenId === input.tokenId && parsed.chainId === input.event.chainId)
    .map((parsed) => parsed?.positionManagerAddress);

  for (const address of [metadata.positionManagerAddress, evidence.positionManagerAddress, ...movementAddresses, ...depositIdAddresses]) {
    const known = knownPositionManager(input.event.chainId, address);
    if (known) return known;
  }
  return null;
}

/** Events of the Aero generation, also in transactions where both take part. */
export function isAeroEvent(metadata: Record<string, unknown>) {
  return metadata.protocolVersion === "aero"
    || (Array.isArray(metadata.protocolVersions) && metadata.protocolVersions.includes("aero"));
}
