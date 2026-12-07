import type { SnapshotStore } from "./snapshot";

const PROVIDER = "alchemy";
const ENDPOINT = "/rpc/live-snapshot";
/** Minimum spacing between persisted copies; the fallback always shows the age of what it returns. */
export const PERSIST_INTERVAL_MS = 5 * 60 * 1000;

type Repository = Pick<
  typeof import("@/server/providers/raw-provider-records.repository"),
  "insertRawProviderRecord" | "readLatestRawProviderRecord"
>;

function recordKey(key: string) {
  const [chain, walletAddress] = key.split(":");
  const chainId = Number(chain);
  return { provider: PROVIDER, endpoint: ENDPOINT, chainId, walletAddress, requestJson: { walletAddress, chainId } };
}

/**
 * Last good snapshot that survives a cold process: memory/Redis first, then the database
 * (FR-006: on RPC failure show the last persisted value with its age). Best effort: a database
 * problem never fails a live read. This is a provider record, never accounting data.
 */
export function createDurableLastGoodStore(
  fast: SnapshotStore,
  loadRepository: () => Promise<Repository> = () => import("@/server/providers/raw-provider-records.repository"),
): SnapshotStore {
  return {
    async get(key) {
      const quick = await fast.get(key);
      if (quick) return quick;
      try {
        const row = await (await loadRepository()).readLatestRawProviderRecord(recordKey(key));
        const stored = row?.responseJson as Awaited<ReturnType<SnapshotStore["get"]>> | undefined;
        return stored?.snapshot && Number.isFinite(stored.storedAt) ? stored : null;
      } catch {
        return null;
      }
    },
    async set(key, value) {
      await fast.set(key, value);
      try {
        const repository = await loadRepository();
        const record = recordKey(key);
        const latest = await repository.readLatestRawProviderRecord(record);
        const latestStoredAt = (latest?.responseJson as { storedAt?: number } | undefined)?.storedAt;
        if (latestStoredAt !== undefined && value.storedAt - latestStoredAt < PERSIST_INTERVAL_MS) return;
        await repository.insertRawProviderRecord({ ...record, responseJson: value as unknown as Record<string, unknown> });
      } catch {
        // best effort
      }
    },
  };
}
