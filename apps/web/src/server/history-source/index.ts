import { getEnv } from "@/server/env";

import { loadAlchemyInternalTransfers } from "./alchemy-internal-transfers";
import { createHyperSyncHistorySource } from "./hypersync";
import type { HistorySource } from "./types";

export * from "./types";
export { createHyperSyncHistorySource, HistorySourceError, parseStoredHistoryPage } from "./hypersync";

let cached: HistorySource | null = null;

/**
 * Single place that decides which vendor feeds wallet history. To change
 * vendor, add an adapter implementing `HistorySource` and select it here.
 */
export function getHistorySource(): HistorySource {
  if (cached) return cached;
  const env = getEnv();
  cached = createHyperSyncHistorySource({
    token: env.ENVIO_API_TOKEN,
    loadInternalTransfers: loadAlchemyInternalTransfers,
  });
  return cached;
}
