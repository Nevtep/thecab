import { createHash } from "node:crypto";

import { inArray } from "drizzle-orm";

import { engineV2EnrichmentNeeds } from "@/server/db/schema";

export type EngineV2EnrichmentNeedInput = {
  chainId: number;
  walletAddress: string;
  needType: string;
  priority?: number;
  sourceDomainEventId?: string | null;
  targetType: string;
  targetId: string;
  reasonCodes?: string[];
  requestJson?: Record<string, unknown>;
};

export function enrichmentNeedNaturalKey(input: EngineV2EnrichmentNeedInput) {
  return createHash("sha256")
    .update(JSON.stringify({
      chainId: input.chainId,
      walletAddress: input.walletAddress.toLowerCase(),
      needType: input.needType,
      targetType: input.targetType,
      targetId: input.targetId,
      reasonCodes: [...(input.reasonCodes ?? [])].sort(),
    }))
    .digest("hex");
}

export function toEnrichmentNeedValues(input: EngineV2EnrichmentNeedInput): typeof engineV2EnrichmentNeeds.$inferInsert {
  return {
    chainId: input.chainId,
    walletAddress: input.walletAddress.toLowerCase(),
    needType: input.needType,
    priority: input.priority ?? 100,
    sourceDomainEventId: input.sourceDomainEventId ?? null,
    naturalKey: enrichmentNeedNaturalKey(input),
    status: "queued",
    reasonCodes: input.reasonCodes ?? [],
    requestJson: {
      targetType: input.targetType,
      targetId: input.targetId,
      ...(input.requestJson ?? {}),
    },
  };
}

/**
 * Needs whose answer can change after a failure or an unresolved attempt: a pool
 * created after the last Aero catalog sync, or a sync that failed. Raised again
 * by a later event, such a need goes back to the queue; a resolved one stays.
 */
const REQUEUED_NEED_TYPES = new Set(["pool_definition"]);

type InsertConflict = {
  onConflictDoNothing(): Promise<unknown>;
  onConflictDoUpdate(config: { target: unknown; set: Record<string, unknown>; setWhere: unknown }): Promise<unknown>;
};

export async function persistEnrichmentNeeds(input: {
  db: { insert(table: unknown): { values(value: unknown): InsertConflict } };
  needs: EngineV2EnrichmentNeedInput[];
}) {
  if (input.needs.length === 0) return { queuedCount: 0 };
  const requeued = input.needs.filter((need) => REQUEUED_NEED_TYPES.has(need.needType));
  const kept = input.needs.filter((need) => !REQUEUED_NEED_TYPES.has(need.needType));
  if (kept.length > 0) {
    await input.db.insert(engineV2EnrichmentNeeds).values(kept.map(toEnrichmentNeedValues)).onConflictDoNothing();
  }
  if (requeued.length > 0) {
    await input.db.insert(engineV2EnrichmentNeeds).values(requeued.map(toEnrichmentNeedValues)).onConflictDoUpdate({
      target: [engineV2EnrichmentNeeds.chainId, engineV2EnrichmentNeeds.needType, engineV2EnrichmentNeeds.naturalKey],
      set: { status: "queued", updatedAt: new Date() },
      setWhere: inArray(engineV2EnrichmentNeeds.status, ["failed", "unresolved"]),
    });
  }

  return { queuedCount: input.needs.length };
}
