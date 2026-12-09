import { asc, eq } from "drizzle-orm";

import type { getDb } from "@/server/db/client";
import { engineV2ProviderPages } from "@/server/db/schema";

/**
 * The stored pages of a collection run, read one at a time: a page can weigh tens
 * of megabytes, and a whole run does not fit in a worker's memory.
 */
export async function* readHistoryPages(db: ReturnType<typeof getDb>, collectionRunId: string) {
  const ids = await db
    .select({ id: engineV2ProviderPages.id })
    .from(engineV2ProviderPages)
    .where(eq(engineV2ProviderPages.collectionRunId, collectionRunId))
    .orderBy(asc(engineV2ProviderPages.pageIndex));

  for (const { id } of ids) {
    const [page] = await db.select().from(engineV2ProviderPages).where(eq(engineV2ProviderPages.id, id));
    if (page) yield page;
  }
}

/** One stored page of a run by its position, and whether another follows. */
export async function readHistoryPage(db: ReturnType<typeof getDb>, collectionRunId: string, position: number) {
  const [current, next] = await db
    .select({ id: engineV2ProviderPages.id })
    .from(engineV2ProviderPages)
    .where(eq(engineV2ProviderPages.collectionRunId, collectionRunId))
    .orderBy(asc(engineV2ProviderPages.pageIndex))
    .limit(2)
    .offset(position);
  const [page] = current
    ? await db.select().from(engineV2ProviderPages).where(eq(engineV2ProviderPages.id, current.id))
    : [];

  return { page: page ?? null, hasNext: Boolean(next) };
}
