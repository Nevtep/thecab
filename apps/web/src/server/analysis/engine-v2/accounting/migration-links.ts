import type { EngineV2DomainEventLike, EngineV2EntityLinkLike } from "./chronological-accounting";

/**
 * Migrations are neutral transfers. A `migrated_from` link sits on the event of
 * the new identity and names the old one, so it must never be read as the
 * event's own identity.
 */

export const MIGRATION_EVENT_TYPES = new Set(["lp_migrated", "lock_migrated", "liquid_migrated"]);
export const MIGRATION_SOURCE_HISTORY_MISSING_REASON = "migration_source_history_missing";

export function ownLinks(links: EngineV2EntityLinkLike[]) {
  return links.filter((link) => link.linkKind !== "migrated_from");
}

export function migratedFromEntityId(links: EngineV2EntityLinkLike[], event: EngineV2DomainEventLike, entityType: string) {
  if (!event.id) return null;
  return links.find((link) => (
    link.domainEventId === event.id && link.entityType === entityType && link.linkKind === "migrated_from"
  ))?.entityId ?? null;
}
