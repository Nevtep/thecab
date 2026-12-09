import { parseStoredHistoryPage } from "@/server/history-source";
import { task, tasks } from "@trigger.dev/sdk/v3";

import { updateAnalysisRunProgress } from "@/server/analysis/analysis-run.repository";
import {
  dedupeDecodedTransactions,
  sortDecodedTransactionsChronologically,
} from "@/server/analysis/engine-v2/collection";
import {
  persistCanonicalEvidence,
  persistCanonicalMovements,
  persistRootCanonicalCall,
  upsertCanonicalTransaction,
} from "@/server/analysis/engine-v2/canonicalization";
import { readHistoryPage } from "@/server/analysis/engine-v2/collection/history-pages";
import { engineV2PagedCollectionPayloadSchema } from "@/server/analysis/engine-v2/payloads";
import { getDb } from "@/server/db/client";
import { withPipelineTask } from "@/server/trigger/tasks/pipeline-task";
import { taskInfo, taskLog, taskWarn } from "@/server/trigger/tasks/task-logging";

type EngineV2Db = ReturnType<typeof getDb>;

type ProviderPageRow = {
  rawJson: unknown;
  sourceProvider?: string;
};

export type EngineV2CanonicalizeTaskDeps = {
  db?: EngineV2Db;
  loadProviderPage?: (input: { db: EngineV2Db; collectionRunId: string; position: number }) => Promise<{ page: ProviderPageRow | null; hasNext: boolean }>;
  upsertCanonicalTransaction?: typeof upsertCanonicalTransaction;
  persistCanonicalEvidence?: typeof persistCanonicalEvidence;
  persistCanonicalMovements?: typeof persistCanonicalMovements;
  persistRootCanonicalCall?: typeof persistRootCanonicalCall;
  updateRunProgress?: typeof updateAnalysisRunProgress;
  trigger?: (
    taskId: string,
    payload: Record<string, unknown>,
    options: { idempotencyKey: string },
  ) => Promise<unknown>;
};

export async function runEngineV2CanonicalizeHistory(
  rawPayload: unknown,
  deps: EngineV2CanonicalizeTaskDeps = {},
) {
  const payload = engineV2PagedCollectionPayloadSchema.parse(rawPayload);
  if (!payload.collectionRunId) {
    throw new Error("ENGINE_V2_COLLECTION_RUN_ID_REQUIRED");
  }
  const updateRun = deps.updateRunProgress ?? updateAnalysisRunProgress;
  if (payload.analysisRunId) {
    await updateRun(payload.analysisRunId, {
      status: "running",
      stage: "engine_v2_canonicalization",
      progressPct: 24,
    });
  }

  const db = deps.db ?? getDb();
  const loadProviderPage = deps.loadProviderPage
    ?? ((input: { db: EngineV2Db; collectionRunId: string; position: number }) =>
      readHistoryPage(input.db, input.collectionRunId, input.position));
  const upsertCanonical = deps.upsertCanonicalTransaction ?? upsertCanonicalTransaction;
  const persistEvidence = deps.persistCanonicalEvidence ?? persistCanonicalEvidence;
  const persistMovements = deps.persistCanonicalMovements ?? persistCanonicalMovements;
  const persistCall = deps.persistRootCanonicalCall ?? persistRootCanonicalCall;
  const triggerTask = deps.trigger ?? ((taskId, taskPayload, options) => tasks.trigger(taskId, taskPayload, options));

  // One page per run: each starts with a clean memory and its own time limit, and queues the next.
  // Pages cover successive blocks, so sorting each keeps the whole history in order.
  const { stagePage, ...handoff } = payload;
  const { page, hasNext } = await loadProviderPage({ db, collectionRunId: payload.collectionRunId, position: stagePage });
  const transactions = page
    ? sortDecodedTransactionsChronologically(dedupeDecodedTransactions(parseStoredHistoryPage(page.rawJson).transactions))
    : [];
  taskInfo("engine-v2-canonicalize-history", "loaded provider page for canonicalization", {
    collectionRunId: payload.collectionRunId,
    stagePage,
    normalizedTransactionCount: transactions.length,
  });
  if (transactions.length === 0) {
    taskWarn("engine-v2-canonicalize-history", "no normalized transactions were produced for canonicalization", {
      collectionRunId: payload.collectionRunId,
      stagePage,
    });
  }

  let canonicalized = 0;
  for (const transaction of transactions) {
    const canonical = await upsertCanonical({
      db,
      chainId: payload.chainId,
      walletAddress: payload.walletAddress,
      transaction,
      sourceProvider: page?.sourceProvider ?? "unknown",
      sourceEndpoint: `/${payload.walletAddress}/verbose`,
      collectionRunId: payload.collectionRunId,
    });
    await persistEvidence({
      db,
      canonicalTransactionId: canonical.id,
      chainId: payload.chainId,
      transaction,
    });
    await persistMovements({
      db,
      canonicalTransactionId: canonical.id,
      chainId: payload.chainId,
      walletAddress: payload.walletAddress,
      transaction,
    });
    await persistCall({
      db,
      canonicalTransactionId: canonical.id,
      chainId: payload.chainId,
      transaction,
    });
    canonicalized += 1;
    if (canonicalized === 1 || canonicalized % 100 === 0 || canonicalized === transactions.length) {
      taskLog("engine-v2-canonicalize-history", "canonicalization progress", {
        canonicalized,
        total: transactions.length,
        txHash: transaction.hash,
      });
    }
  }

  const key = `${payload.chainId}:${payload.walletAddress}:${payload.collectionRunId}`;
  if (hasNext) {
    await triggerTask("engine-v2-canonicalize-history", { ...handoff, stagePage: stagePage + 1 }, {
      idempotencyKey: `engine-v2-canonicalize:${key}:${stagePage + 1}`,
    });
  } else {
    taskInfo("engine-v2-canonicalize-history", "queueing protocol bootstrap", {
      collectionRunId: payload.collectionRunId,
    });
    await triggerTask("engine-v2-protocol-bootstrap", handoff, {
      idempotencyKey: `engine-v2-protocol-bootstrap:${key}`,
    });
  }

  return { canonicalized };
}

export const engineV2CanonicalizeHistoryTask = task({
  id: "engine-v2-canonicalize-history",
  run: async (rawPayload: unknown) => withPipelineTask(
    "engine-v2-canonicalize-history",
    rawPayload,
    () => runEngineV2CanonicalizeHistory(rawPayload),
  ),
});
