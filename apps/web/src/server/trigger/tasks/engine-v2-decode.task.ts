import { task, tasks } from "@trigger.dev/sdk/v3";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";

import { updateAnalysisRunProgress } from "@/server/analysis/analysis-run.repository";
import {
  ensureAbiForSeed,
  protocolBootstrapSeedsForChain,
  protocolKnownAddressRowsForSeeds,
} from "@/server/analysis/engine-v2/abi-registry";
import { readHistoryPage, readHistoryPages } from "@/server/analysis/engine-v2/collection/history-pages";
import { decodeCanonicalTransactionCalls } from "@/server/analysis/engine-v2/classification";
import { approvalLogs, transferLogs } from "@/server/analysis/decoded-history";
import type { AbiRegistryEntry, Address, ContractSeed, MoralisDecodedTransaction } from "@/server/analysis/decoded-history";
import { ERC20_APPROVAL_TOPIC, ERC20_TRANSFER_TOPIC } from "@/server/analysis/decoded-history/constants";
import { normalizeAddress } from "@/server/analysis/decoded-history/address";
import { parseStoredHistoryPage } from "@/server/history-source";
import { engineV2PagedWalletPayloadSchema, engineV2WalletPayloadSchema } from "@/server/analysis/engine-v2/payloads";
import { getDb } from "@/server/db/client";
import { canonicalCalls, canonicalTransactionLogs, canonicalTransactions, contractAbis } from "@/server/db/schema";
import {
  canonicalLogDecodeUpdates,
  canonicalLogKey,
  planCanonicalLogDecodeWrites,
  type CanonicalLogDecodeUpdate,
} from "@/server/history-source/decode-logs";
import { withBundledAbis } from "@/server/protocols/aero/bundledAbis";
import { withPipelineTask } from "@/server/trigger/tasks/pipeline-task";
import { taskInfo, taskLog, taskWarn } from "@/server/trigger/tasks/task-logging";

type AbiRegistryRepositoryLike = {
  getContractAbi(input: { chainId: number; address: string }): Promise<AbiRegistryEntry | null>;
  putFetchedAbi(input: {
    chainId: number;
    seed: ContractSeed;
    source: Record<string, unknown>;
    sourceUrl: string;
    sourceProvider?: string;
  }): Promise<AbiRegistryEntry | null>;
};

export type EngineV2DecodeDeps = {
  putKnownAddresses?: (rows: ReturnType<typeof protocolKnownAddressRowsForSeeds>) => Promise<void>;
  ensureAbi?: typeof ensureAbiForSeed;
  abiRegistryRepository?: AbiRegistryRepositoryLike;
  loadTransactions?: (input: { chainId: number; walletAddress: string }) => Promise<MoralisDecodedTransaction[]>;
  loadRegistry?: (input: { chainId: number; walletAddress: string }) => Promise<Map<Address, AbiRegistryEntry>>;
  loadTransactionPage?: (input: { position: number }) => Promise<{ transactions: MoralisDecodedTransaction[]; hasNext: boolean }>;
  persistDecodedCalls?: (calls: ReturnType<typeof decodeCanonicalTransactionCalls>) => Promise<void>;
  persistDecodedLogs?: (input: { chainId: number; updates: CanonicalLogDecodeUpdate[] }) => Promise<void>;
  trigger?: (taskId: string, payload: Record<string, unknown>, options: { idempotencyKey: string }) => Promise<unknown>;
  apiKey?: string | null;
};

/** Every stored page of the run, one at a time. */
async function* loadTransactionPages(payload: { chainId: number; walletAddress: string; collectionRunId?: string | null }, deps: EngineV2DecodeDeps) {
  if (deps.loadTransactions) {
    yield await deps.loadTransactions(payload);
  } else if (payload.collectionRunId) {
    for await (const page of readHistoryPages(getDb(), payload.collectionRunId)) {
      yield parseStoredHistoryPage(page.rawJson).transactions;
    }
  }
}

async function loadTransactionPage(
  payload: { chainId: number; walletAddress: string; collectionRunId?: string; stagePage: number },
  deps: EngineV2DecodeDeps,
) {
  if (deps.loadTransactionPage) return deps.loadTransactionPage({ position: payload.stagePage });
  if (deps.loadTransactions) return { transactions: await deps.loadTransactions(payload), hasNext: false };
  const { page, hasNext } = await readHistoryPage(getDb(), payload.collectionRunId!, payload.stagePage);
  return { transactions: page ? parseStoredHistoryPage(page.rawJson).transactions : [], hasNext };
}

async function loadAbiRegistryFromDb(input: { chainId: number }): Promise<Map<Address, AbiRegistryEntry>> {
  const rows = await getDb().select().from(contractAbis).where(eq(contractAbis.chainId, input.chainId));
  const registry = new Map<Address, AbiRegistryEntry>();
  for (const row of rows) {
    const address = normalizeAddress(row.address);
    if (!address || !Array.isArray(row.abiJson) || row.abiJson.length === 0) continue;
    registry.set(address, {
      chainId: row.chainId,
      address,
      label: row.contractName ?? row.address,
      protocol: row.protocol ?? "observed",
      expectedKind: row.contractKind as AbiRegistryEntry["expectedKind"],
      fetchedAt: row.fetchedAt.toISOString(),
      sources: {
        basescanApi: row.sourceUrl ?? "",
        basescanCode: row.sourceReference ?? `https://basescan.org/address/${address}#code`,
      },
      source: {
        contractName: row.contractName,
        compilerVersion: null,
        optimizationUsed: null,
        runs: null,
        constructorArguments: null,
        evmVersion: null,
        library: null,
        licenseType: null,
        proxy: row.isProxy,
        implementation: row.implementationAddress,
        swarmSource: null,
      },
      abi: row.abiJson,
      warnings: [],
    });
  }
  return withBundledAbis(input.chainId, registry);
}

function jsonSafe(value: unknown): unknown {
  if (typeof value === "bigint") return value.toString();
  if (Array.isArray(value)) return value.map(jsonSafe);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, jsonSafe(item)]));
  }
  return value;
}

function callDepth(callPath: string) {
  return callPath.split(".").length;
}

function parentCallPath(callPath: string) {
  const segments = callPath.split(".");
  if (segments.length <= 1) return null;
  return segments.slice(0, -1).join(".");
}

async function persistDecodedCallsForTransaction(input: {
  chainId: number;
  txHash: string;
  calls: ReturnType<typeof decodeCanonicalTransactionCalls>;
}) {
  if (input.calls.length === 0) return { decodedCallCount: 0 };
  const db = getDb();
  const txHash = input.txHash.toLowerCase();
  const [transaction] = await db
    .select({ id: canonicalTransactions.id })
    .from(canonicalTransactions)
    .where(and(eq(canonicalTransactions.chainId, input.chainId), eq(canonicalTransactions.txHash, txHash)))
    .limit(1);
  if (!transaction) return { decodedCallCount: 0 };

  const abiRows = await db
    .select({ id: contractAbis.id, address: contractAbis.address })
    .from(contractAbis)
    .where(eq(contractAbis.chainId, input.chainId));
  const abiIdByAddress = new Map(abiRows.map((row) => [row.address.toLowerCase(), row.id] as const));
  const persistedByPath = new Map<string, string>();

  for (const call of [...input.calls].sort((left, right) => callDepth(left.callPath) - callDepth(right.callPath))) {
    const parentPath = parentCallPath(call.callPath);
    const [row] = await db.insert(canonicalCalls).values({
      canonicalTransactionId: transaction.id,
      parentCallId: parentPath ? persistedByPath.get(parentPath) ?? null : null,
      chainId: input.chainId,
      txHash,
      callPath: call.callPath,
      targetAddress: call.targetAddress || null,
      selector: call.selector || null,
      functionName: call.functionName,
      decodedArgsJson: { args: jsonSafe(call.args) },
      rawCallData: call.rawCallData,
      abiId: call.entry?.address ? abiIdByAddress.get(call.entry.address.toLowerCase()) ?? null : null,
      decodeStatus: call.decodeStatus,
      decodeConfidence: call.decodeConfidence,
    }).onConflictDoUpdate({
      target: [canonicalCalls.chainId, canonicalCalls.txHash, canonicalCalls.callPath],
      set: {
        parentCallId: parentPath ? persistedByPath.get(parentPath) ?? null : null,
        targetAddress: sql`excluded.target_address`,
        selector: sql`excluded.selector`,
        functionName: sql`excluded.function_name`,
        decodedArgsJson: sql`excluded.decoded_args_json`,
        rawCallData: sql`excluded.raw_call_data`,
        abiId: sql`excluded.abi_id`,
        decodeStatus: sql`excluded.decode_status`,
        decodeConfidence: sql`excluded.decode_confidence`,
      },
    }).returning({ id: canonicalCalls.id });
    if (row?.id) persistedByPath.set(call.callPath, row.id);
  }

  return { decodedCallCount: input.calls.length };
}

const LOG_LOOKUP_CHUNK = 500;
const LOG_WRITE_BATCH = 200;

/**
 * Fills `decoded_event_json` only where it is still empty (never overwrites a
 * decode). Reads the undecoded identities first so reanalysis skips decoded
 * rows, then writes in batched `UPDATE ... FROM (VALUES ...)` statements.
 */
async function persistDecodedLogsToCanonical(input: { chainId: number; updates: CanonicalLogDecodeUpdate[] }) {
  if (input.updates.length === 0) return;
  const db = getDb();
  const txHashes = [...new Set(input.updates.map((update) => update.txHash))];
  const undecodedKeys = new Set<string>();
  for (let offset = 0; offset < txHashes.length; offset += LOG_LOOKUP_CHUNK) {
    const rows = await db
      .select({ txHash: canonicalTransactionLogs.txHash, logIndex: canonicalTransactionLogs.logIndex })
      .from(canonicalTransactionLogs)
      .where(and(
        eq(canonicalTransactionLogs.chainId, input.chainId),
        inArray(canonicalTransactionLogs.txHash, txHashes.slice(offset, offset + LOG_LOOKUP_CHUNK)),
        isNull(canonicalTransactionLogs.decodedEventJson),
      ));
    for (const row of rows) undecodedKeys.add(canonicalLogKey(row.txHash, row.logIndex));
  }

  for (const batch of planCanonicalLogDecodeWrites(input.updates, undecodedKeys, LOG_WRITE_BATCH)) {
    const values = sql.join(
      batch.map((update) => sql`(${update.txHash}::text, ${update.logIndex}::integer, ${JSON.stringify(update.decodedEventJson)}::jsonb)`),
      sql`, `,
    );
    await db.execute(sql`
      UPDATE canonical_transaction_logs AS target
      SET decoded_event_json = decoded.event, decode_status = 'decoded', decode_confidence = 'high'
      FROM (VALUES ${values}) AS decoded(tx_hash, log_index, event)
      WHERE target.chain_id = ${input.chainId}
        AND target.tx_hash = decoded.tx_hash
        AND target.log_index = decoded.log_index
        AND target.decoded_event_json IS NULL
    `);
  }
}

function observedContractSeeds(input: {
  chainId: number;
  transactions: MoralisDecodedTransaction[];
  registry: Map<Address, AbiRegistryEntry>;
}) {
  if (input.chainId !== 8453) return [] satisfies ContractSeed[];
  const seeds = new Map<Address, ContractSeed>();

  const append = (address: string | null | undefined, sourceHint: string) => {
    const normalized = normalizeAddress(address);
    if (!normalized || input.registry.has(normalized) || seeds.has(normalized)) return;
    seeds.set(normalized, {
      protocol: "observed",
      label: `Observed ${normalized.slice(0, 6)}...${normalized.slice(-4)}`,
      address: normalized,
      expectedKind: "observed-contract",
      sourceHint,
    });
  };

  const logSourceHint = (log: NonNullable<MoralisDecodedTransaction["logs"]>[number]) => {
    const signature = typeof log.decoded_event?.signature === "string" ? log.decoded_event.signature : null;
    if (signature) return `Observed log emitter ${signature}`;
    const label = typeof log.decoded_event?.label === "string" ? log.decoded_event.label : null;
    if (label) return `Observed log emitter ${label}`;
    const topic0 = typeof log.topic0 === "string" ? log.topic0.toLowerCase() : null;
    return topic0 ? `Observed log emitter topic0 ${topic0}` : "Observed log emitter";
  };

  const isTransferOrApprovalLog = (log: NonNullable<MoralisDecodedTransaction["logs"]>[number]) => {
    const signature = typeof log.decoded_event?.signature === "string" ? log.decoded_event.signature : null;
    if (signature === "Transfer(address,address,uint256)" || signature === "Approval(address,address,uint256)") {
      return true;
    }
    const topic0 = typeof log.topic0 === "string" ? log.topic0.toLowerCase() : null;
    return topic0 === ERC20_TRANSFER_TOPIC || topic0 === ERC20_APPROVAL_TOPIC;
  };

  for (const tx of input.transactions) {
    if (tx.input && tx.input !== "0x") {
      const selector = tx.input.slice(0, 10).toLowerCase();
      if (selector !== "0xa9059cbb" && selector !== "0x095ea7b3") {
        append(tx.to_address, `Observed transaction target selector ${selector}`);
      }
    }
    for (const log of tx.logs ?? []) {
      if (isTransferOrApprovalLog(log)) continue;
      append(log.address, logSourceHint(log));
    }
    for (const transfer of transferLogs(tx)) {
      append(transfer.token, "Observed transfer token contract");
    }
    for (const approval of approvalLogs(tx)) {
      append(approval.spender, "Observed approval spender");
    }
  }

  return [...seeds.values()];
}

export async function runEngineV2ProtocolBootstrap(rawPayload: unknown, deps: EngineV2DecodeDeps = {}) {
  const payload = engineV2WalletPayloadSchema.parse(rawPayload);
  if (payload.analysisRunId) {
    await updateAnalysisRunProgress(payload.analysisRunId, {
      status: "running",
      stage: "engine_v2_abi_registry",
      progressPct: 32,
    });
  }
  const rows = protocolKnownAddressRowsForSeeds(payload.chainId);
  taskInfo("engine-v2-protocol-bootstrap", "persisting protocol known addresses", {
    chainId: payload.chainId,
    walletAddress: payload.walletAddress,
    knownAddressCount: rows.length,
  });
  if (deps.putKnownAddresses) {
    await deps.putKnownAddresses(rows);
  } else {
    const { createEngineV2AbiRegistryRepository } = await import("@/server/analysis/engine-v2/abi-registry");
    await createEngineV2AbiRegistryRepository(getDb()).putKnownAddresses(rows);
  }
  const triggerTask = deps.trigger ?? ((taskId, taskPayload, options) => tasks.trigger(taskId, taskPayload, options));
  taskInfo("engine-v2-protocol-bootstrap", "queueing ABI registry ensure step", {
    chainId: payload.chainId,
    walletAddress: payload.walletAddress,
  });
  await triggerTask("engine-v2-ensure-abi-registry", payload, {
    idempotencyKey: `engine-v2-ensure-abi-registry:${payload.chainId}:${payload.walletAddress}`,
  });

  return { knownAddressCount: rows.length };
}

export async function runEngineV2EnsureAbiRegistry(rawPayload: unknown, deps: EngineV2DecodeDeps = {}) {
  const payload = engineV2WalletPayloadSchema.parse(rawPayload);
  if (payload.analysisRunId) {
    await updateAnalysisRunProgress(payload.analysisRunId, {
      status: "running",
      stage: "engine_v2_abi_registry",
      progressPct: 38,
    });
  }
  const baseSeeds = protocolBootstrapSeedsForChain(payload.chainId);
  const apiKey = deps.apiKey ?? process.env.ETHERSCAN_API_KEY ?? process.env.BASESCAN_API_KEY ?? null;
  const results = [];
  taskInfo("engine-v2-ensure-abi-registry", "ensuring ABI registry", {
    chainId: payload.chainId,
    walletAddress: payload.walletAddress,
    baseSeedCount: baseSeeds.length,
    hasApiKey: Boolean(apiKey),
  });
  if (apiKey) {
    const { createEngineV2AbiRegistryRepository } = await import("@/server/analysis/engine-v2/abi-registry");
    const registryRepository = deps.abiRegistryRepository ?? createEngineV2AbiRegistryRepository(getDb());
    for (const seed of baseSeeds) {
      results.push(await (deps.ensureAbi ?? ensureAbiForSeed)({ chainId: payload.chainId, seed, apiKey, repository: registryRepository }));
    }
    const registry = await (deps.loadRegistry?.(payload) ?? loadAbiRegistryFromDb(payload));
    // The first sighting of an address wins, as when all transactions were read together.
    const seedsByAddress = new Map<string, ContractSeed>();
    let transactionCount = 0;
    for await (const transactions of loadTransactionPages(payload, deps)) {
      transactionCount += transactions.length;
      for (const seed of observedContractSeeds({ chainId: payload.chainId, transactions, registry })) {
        if (!seedsByAddress.has(seed.address)) seedsByAddress.set(seed.address, seed);
      }
    }
    const observedSeeds = [...seedsByAddress.values()];
    taskInfo("engine-v2-ensure-abi-registry", "discovered observed ABI seeds", {
      transactionCount,
      existingRegistrySize: registry.size,
      observedSeedCount: observedSeeds.length,
    });
    for (const seed of observedSeeds) {
      results.push(await (deps.ensureAbi ?? ensureAbiForSeed)({ chainId: payload.chainId, seed, apiKey, repository: registryRepository }));
    }
  } else {
    taskWarn("engine-v2-ensure-abi-registry", "no explorer API key available; skipping external ABI fetch", {
      chainId: payload.chainId,
      walletAddress: payload.walletAddress,
    });
  }
  taskInfo("engine-v2-ensure-abi-registry", "ABI ensure summary", {
    baseSeedCount: baseSeeds.length,
    observedSeedCount: Math.max(results.length - baseSeeds.length, 0),
    resolvedCount: results.filter((result) => result.status !== "miss").length,
    missCount: results.filter((result) => result.status === "miss").length,
  });
  const triggerTask = deps.trigger ?? ((taskId, taskPayload, options) => tasks.trigger(taskId, taskPayload, options));
  taskInfo("engine-v2-ensure-abi-registry", "queueing canonical call decoding", {
    chainId: payload.chainId,
    walletAddress: payload.walletAddress,
  });
  await triggerTask("engine-v2-decode-canonical-calls", payload, {
    idempotencyKey: `engine-v2-decode-canonical-calls:${payload.chainId}:${payload.walletAddress}`,
  });

  return { abiSeedCount: baseSeeds.length, observedSeedCount: Math.max(results.length - baseSeeds.length, 0), resolvedCount: results.filter((result) => result.status !== "miss").length };
}

export async function runEngineV2DecodeCanonicalCalls(rawPayload: unknown, deps: EngineV2DecodeDeps = {}) {
  const payload = engineV2PagedWalletPayloadSchema.parse(rawPayload);
  if (!deps.loadTransactions && !deps.loadTransactionPage && !payload.collectionRunId) {
    throw new Error("ENGINE_V2_COLLECTION_RUN_ID_REQUIRED");
  }
  if (payload.analysisRunId) {
    await updateAnalysisRunProgress(payload.analysisRunId, {
      status: "running",
      stage: "engine_v2_decoding",
      progressPct: 46,
    });
  }
  // One history page per run: each starts with a clean memory and queues the next.
  const { stagePage, ...handoff } = payload;
  const { transactions, hasNext } = await loadTransactionPage(payload, deps);
  const registry = await (deps.loadRegistry?.(payload) ?? loadAbiRegistryFromDb(payload));
  taskInfo("engine-v2-decode-canonical-calls", "decoding canonical calls", {
    chainId: payload.chainId,
    walletAddress: payload.walletAddress,
    stagePage,
    transactionCount: transactions.length,
    registrySize: registry.size,
  });
  let decodedCallCount = 0;
  for (const [index, tx] of transactions.entries()) {
    const calls = decodeCanonicalTransactionCalls({ tx, registry });
    decodedCallCount += calls.length;
    if (deps.persistDecodedCalls) {
      await deps.persistDecodedCalls(calls);
    } else {
      await persistDecodedCallsForTransaction({
        chainId: payload.chainId,
        txHash: tx.hash,
        calls,
      });
    }
    if (index === 0 || (index + 1) % 100 === 0 || index + 1 === transactions.length) {
      taskLog("engine-v2-decode-canonical-calls", "decode progress", {
        processedTransactions: index + 1,
        totalTransactions: transactions.length,
        txHash: tx.hash,
        cumulativeDecodedCallCount: decodedCallCount,
      });
    }
  }
  // Canonical logs were stored before the ABI registry existed; decode the
  // non-standard events now so DB-based enrichment (e.g. GaugeCreated) sees them.
  const logUpdates = canonicalLogDecodeUpdates(transactions, registry);
  await (deps.persistDecodedLogs ?? persistDecodedLogsToCanonical)({ chainId: payload.chainId, updates: logUpdates });
  taskInfo("engine-v2-decode-canonical-calls", "decoded canonical logs", { decodedLogCount: logUpdates.length });

  const triggerTask = deps.trigger ?? ((taskId, taskPayload, options) => tasks.trigger(taskId, taskPayload, options));
  const key = `${payload.chainId}:${payload.walletAddress}`;
  if (hasNext) {
    await triggerTask("engine-v2-decode-canonical-calls", { ...handoff, stagePage: stagePage + 1 }, {
      idempotencyKey: `engine-v2-decode-canonical-calls:${key}:${payload.collectionRunId ?? "latest"}:${stagePage + 1}`,
    });
  } else {
    taskInfo("engine-v2-decode-canonical-calls", "queueing chronological classification", {
      chainId: payload.chainId,
      walletAddress: payload.walletAddress,
    });
    await triggerTask("engine-v2-classify-chronological", handoff, {
      idempotencyKey: `engine-v2-classify-chronological:${key}`,
    });
  }

  return { transactionCount: transactions.length, decodedCallCount };
}

export const engineV2ProtocolBootstrapTask = task({
  id: "engine-v2-protocol-bootstrap",
  run: async (payload: unknown) => withPipelineTask(
    "engine-v2-protocol-bootstrap",
    payload,
    () => runEngineV2ProtocolBootstrap(payload),
  ),
});

export const engineV2EnsureAbiRegistryTask = task({
  id: "engine-v2-ensure-abi-registry",
  run: async (payload: unknown) => withPipelineTask(
    "engine-v2-ensure-abi-registry",
    payload,
    () => runEngineV2EnsureAbiRegistry(payload),
  ),
});

export const engineV2DecodeCanonicalCallsTask = task({
  id: "engine-v2-decode-canonical-calls",
  run: async (payload: unknown) => withPipelineTask(
    "engine-v2-decode-canonical-calls",
    payload,
    () => runEngineV2DecodeCanonicalCalls(payload),
  ),
});
