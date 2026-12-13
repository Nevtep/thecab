import { task } from "@trigger.dev/sdk/v3";
import { and, eq, gte, inArray, ne } from "drizzle-orm";

import { updateAnalysisRunProgress } from "@/server/analysis/analysis-run.repository";
import { normalizeAddress } from "@/server/analysis/decoded-history/address";
import { decodeTransactionInput } from "@/server/analysis/decoded-history";
import { getHistorySource, parseStoredHistoryPage } from "@/server/history-source";
import type { ContractLogRequest } from "@/server/history-source/types";
import { decodeTransactionLogs } from "@/server/history-source/decode-logs";
import { extractCanonicalMovements } from "@/server/analysis/engine-v2/canonicalization";
import {
  classifyTransactionsChronologically,
  DOMAIN_EVENT_IDENTITY_COLUMNS,
  isThirdPartyTransaction,
  thirdPartyEventMovements,
  toClassifiedTransactionValues,
  toClassificationTraceValues,
  toDomainEventValues,
  type EngineV2Classification,
} from "@/server/analysis/engine-v2/classification";
import { aeroTouchedContracts, mayInvolveAeroContracts } from "@/server/analysis/engine-v2/classification/aero-basic-contracts";
import { basicAmmIdentity } from "@/server/analysis/engine-v2/classification/basic-amm-identity";
import { NO_CROSS_CHAIN_MESSAGES, type CrossChainMessages } from "@/server/analysis/engine-v2/classification/chronological-classifier";
import { crossChainMessagesFromEvents } from "@/server/analysis/engine-v2/classification/cross-chain-messages";
import type { AbiRegistryEntry, Address, MoralisDecodedTransaction } from "@/server/analysis/decoded-history";
import { engineV2WalletPayloadSchema } from "@/server/analysis/engine-v2/payloads";
import { getDb } from "@/server/db/client";
import {
  canonicalTransactions,
  contractAbis,
  engineV2ClassifiedTransactions,
  engineV2ClassificationTraces,
  engineV2DomainEventLinks,
  engineV2DomainEvents,
} from "@/server/db/schema";
import { loadAeroCatalog, resolveAeroFacts, type AeroCatalogSource, type EthCall } from "@/server/protocols/aero/catalog";
import { aeroCatalogDbStore } from "@/server/protocols/aero/catalogStore";
import { withBundledAbis } from "@/server/protocols/aero/bundledAbis";
import { lookupProtocolContract, resolveVotingEscrowAddress } from "@/server/protocols/registry";
import { alchemyRpc } from "@/server/providers/alchemy";
import { withPipelineTask } from "@/server/trigger/tasks/pipeline-task";
import { taskInfo } from "@/server/trigger/tasks/task-logging";

export type EngineV2ClassificationDeps = {
  loadTransactions?: (input: { chainId: number; walletAddress: string }) => Promise<MoralisDecodedTransaction[]>;
  loadPositionHistory?: (input: { chainId: number; walletAddress: string }) => Promise<MoralisDecodedTransaction[]>;
  loadRegistry?: (input: { chainId: number; walletAddress: string }) => Promise<Map<Address, AbiRegistryEntry>>;
  persistClassifications?: (items: ReturnType<typeof classifyTransactionsChronologically>) => Promise<void>;
  trigger?: (taskId: string, payload: Record<string, unknown>, options: { idempotencyKey: string }) => Promise<unknown>;
  /** Hyperlane messages the wallet's other chains recorded; they link the ends of its bridges. */
  loadCrossChainMessages?: (input: { chainId: number; walletAddress: string }) => Promise<CrossChainMessages>;
  /** Reads that verify basic pools and gauges on chain. */
  ethCall?: EthCall;
  aeroCatalog?: AeroCatalogSource;
};

const alchemyEthCall: EthCall = (chainId, to, data) =>
  alchemyRpc<`0x${string}`>("eth_call", [{ to, data }, "latest"], { chainId });

/** The wallet's bridge events on every other chain, as their own runs persisted them. */
async function loadCrossChainMessagesFromDb(input: { chainId: number; walletAddress: string }): Promise<CrossChainMessages> {
  const rows = await getDb().select({
    eventType: engineV2DomainEvents.eventType,
    metadataJson: engineV2DomainEvents.metadataJson,
  }).from(engineV2DomainEvents).where(and(
    eq(engineV2DomainEvents.walletAddress, input.walletAddress.toLowerCase()),
    ne(engineV2DomainEvents.chainId, input.chainId),
    inArray(engineV2DomainEvents.eventType, [
      "bridge_transfer_out", "bridge_remote_call", "bridge_transfer_in", "third_party_transaction_unattributed",
    ]),
  ));
  return crossChainMessagesFromEvents(rows.map((row) => ({ eventType: row.eventType, metadataJson: row.metadataJson as Record<string, unknown> | null })));
}

async function loadTransactionsFromProviderPages(input: { collectionRunId?: string | null }) {
  if (!input.collectionRunId) return [];
  const pages = await getDb().query.engineV2ProviderPages.findMany({
    where: (table, { eq }) => eq(table.collectionRunId, input.collectionRunId as string),
    orderBy: (table, { asc }) => [asc(table.pageIndex)],
  });
  return pages.flatMap((page) => parseStoredHistoryPage(page.rawJson).transactions);
}

/** Every stored page of the wallet: an incremental run only holds the new transactions. */
async function loadWalletHistoryFromProviderPages(input: { chainId: number; walletAddress: string }) {
  const pages = await getDb().query.engineV2ProviderPages.findMany({
    where: (table, { and, eq }) => and(
      eq(table.chainId, input.chainId),
      eq(table.walletAddress, input.walletAddress.toLowerCase()),
    ),
  });
  return pages.flatMap((page) => parseStoredHistoryPage(page.rawJson).transactions);
}

async function loadAbiRegistryFromDb(input: { chainId: number }) {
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

async function persistClassificationsToDb(input: {
  chainId: number;
  walletAddress: string;
  items: ReturnType<typeof classifyTransactionsChronologically>;
  registry: Map<Address, AbiRegistryEntry>;
}) {
  const db = getDb();
  const canonicalRows = await db.select({
    id: canonicalTransactions.id,
    txHash: canonicalTransactions.txHash,
  }).from(canonicalTransactions).where(and(
    eq(canonicalTransactions.chainId, input.chainId),
    eq(canonicalTransactions.walletAddress, input.walletAddress.toLowerCase()),
  ));
  const canonicalIdByHash = new Map(canonicalRows.map((row) => [row.txHash, row.id] as const));
  for (const item of input.items) {
    const txHash = item.tx.hash.toLowerCase();
    const canonicalTransactionId = canonicalIdByHash.get(txHash) ?? null;
    if (!canonicalTransactionId) {
      throw new Error(`ENGINE_V2_CANONICAL_TRANSACTION_REQUIRED_FOR_CLASSIFIED_TX:${txHash}`);
    }
    const isThirdParty = isThirdPartyTransaction(item.tx, input.walletAddress as Address);
    const allMovements = extractCanonicalMovements({
      chainId: input.chainId,
      walletAddress: input.walletAddress,
      transaction: item.tx,
    }).map((movement) => ({
      direction: movement.direction,
      tokenAddress: movement.tokenAddress ?? null,
      tokenId: movement.tokenId ?? null,
      amountRaw: movement.amountRaw ?? null,
      valueUsdAtEvent: movement.valueUsdAtEvent ?? null,
      movementKind: movement.movementKind,
      assetType: movement.assetType,
    }));
    const classifications = [item.classification, ...(item.additionalClassifications ?? [])];
    // Replacing a transaction's events and links is atomic: a failure keeps the previous ones.
    await db.transaction(async (trx) => {
      for (const [txEventIndex, eventClassification] of classifications.entries()) {
        const selfContained = eventClassification.movements !== undefined;
        const movements = eventClassification.movements ?? (isThirdParty
          ? thirdPartyEventMovements(allMovements, eventClassification.coverageStatus)
          : allMovements);
        const classification = {
          ...eventClassification,
          evidence: {
            ...eventClassification.evidence,
            movements,
          },
          metadataJson: {
            ...(selfContained ? {} : extractDomainMetadata({
              chainId: input.chainId,
              tx: item.tx,
              registry: input.registry,
              eventType: eventClassification.eventType,
              eventFamily: eventClassification.eventFamily,
              movements,
            })),
            ...(eventClassification.metadataJson ?? {}),
          },
        };
        const values = toDomainEventValues({
          chainId: input.chainId,
          walletAddress: input.walletAddress,
          canonicalTransactionId,
          txHash,
          occurredAt: item.tx.block_timestamp ? new Date(item.tx.block_timestamp) : new Date(0),
          sequenceIndex: item.sequenceIndex,
          txEventIndex,
          classification,
        });
        const [event] = await trx.insert(engineV2DomainEvents).values(values).onConflictDoUpdate({
          target: DOMAIN_EVENT_IDENTITY_COLUMNS,
          set: {
            // The wallet-wide position shifts when history grows; the event keeps its identity.
            sequenceIndex: values.sequenceIndex,
            occurredAt: values.occurredAt,
            canonicalTransactionId: values.canonicalTransactionId,
            eventType: values.eventType,
            eventFamily: values.eventFamily,
            coverageStatus: values.coverageStatus,
            confidence: values.confidence,
            reasonCodes: values.reasonCodes,
            evidenceJson: values.evidenceJson,
            metadataJson: values.metadataJson,
          },
        }).returning();
        if (canonicalTransactionId) {
          await trx.insert(engineV2ClassificationTraces).values(toClassificationTraceValues({
            canonicalTransactionId,
            chainId: input.chainId,
            txHash,
            classification,
          })).onConflictDoNothing();
        }
        const links = event ? linksFromMetadata({
          chainId: input.chainId,
          metadata: classification.metadataJson,
          eventType: classification.eventType,
          evidence: classification.evidence,
        }) : [];
        // An event keeps its identity across runs, so its links are replaced with
        // the ones of the current classification instead of accumulating.
        if (event) {
          await trx.delete(engineV2DomainEventLinks).where(eq(engineV2DomainEventLinks.domainEventId, event.id));
        }
        if (event && links.length > 0) {
          await trx.insert(engineV2DomainEventLinks).values(links.map((link) => ({
            domainEventId: event.id,
            chainId: input.chainId,
            entityType: link.entityType,
            entityId: link.entityId,
            linkKind: link.linkKind,
            confidence: link.confidence,
            evidenceJson: link.evidenceJson,
          }))).onConflictDoNothing();
        }
      }
      // Events keep their identity by position inside the transaction, so positions
      // that the current classification no longer produces are removed.
      await trx.delete(engineV2DomainEvents).where(and(
        eq(engineV2DomainEvents.chainId, input.chainId),
        eq(engineV2DomainEvents.walletAddress, input.walletAddress.toLowerCase()),
        eq(engineV2DomainEvents.txHash, txHash),
        gte(engineV2DomainEvents.txEventIndex, classifications.length),
      ));
      const classifiedValues = toClassifiedTransactionValues({
        canonicalTransactionId,
        chainId: input.chainId,
        walletAddress: input.walletAddress as Address,
        tx: item.tx,
        registry: input.registry,
        sequenceIndex: item.sequenceIndex,
        thirdPartyClassification: isThirdParty ? item.classification : undefined,
        operationClassification: summarizeOperations(classifications),
      });
      const {
        canonicalTransactionId: _classifiedCanonicalTransactionId,
        ...classifiedUpdateValues
      } = classifiedValues;
      await trx.insert(engineV2ClassifiedTransactions).values(classifiedValues).onConflictDoUpdate({
        target: [engineV2ClassifiedTransactions.canonicalTransactionId],
        set: classifiedUpdateValues,
      });
    });
  }
}

/** The transaction-level row of a self-contained classification: first event, every reason, weakest coverage. */
function summarizeOperations(classifications: EngineV2Classification[]): EngineV2Classification | undefined {
  const [first] = classifications;
  if (!first?.movements) return undefined;
  const incomplete = classifications.find((item) => item.coverageStatus !== "full");
  return {
    ...first,
    coverageStatus: incomplete?.coverageStatus ?? first.coverageStatus,
    reasonCodes: [...new Set(classifications.flatMap((item) => item.reasonCodes))],
  };
}

function asString(value: unknown) {
  if (typeof value === "bigint") return value.toString();
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return typeof value === "string" && value.length > 0 ? value : null;
}

function asBoolean(value: unknown) {
  return typeof value === "boolean" ? value : null;
}

function firstMovement(input: {
  movements: Array<Record<string, unknown>>;
  assetType?: string;
  direction?: string;
  movementKind?: string;
  tokenAddress?: string | null;
}) {
  return input.movements.find((movement) => (
    (input.assetType ? movement.assetType === input.assetType : true) &&
    (input.direction ? movement.direction === input.direction : true) &&
    (input.movementKind ? movement.movementKind === input.movementKind : true) &&
    (input.tokenAddress ? asString(movement.tokenAddress)?.toLowerCase() === input.tokenAddress.toLowerCase() : true)
  )) ?? null;
}

function findProtocolPoolAddress(tx: MoralisDecodedTransaction, positionManagerAddress: string | null) {
  const labels = new Set(["Mint", "Burn", "Collect", "Swap"]);
  for (const log of tx.logs ?? []) {
    const address = normalizeAddress(log.address);
    if (!address || address === positionManagerAddress) continue;
    const label = log.decoded_event?.label ?? "";
    const signature = log.decoded_event?.signature ?? "";
    if (labels.has(label) || signature.startsWith("Mint(") || signature.startsWith("Burn(") || signature.startsWith("Collect(")) {
      return address;
    }
  }
  return null;
}

export function basicPoolMetadata(input: {
  chainId: number;
  eventType: string;
  decodedFunction: string | null;
  decodedArgs: unknown[];
  movements: Array<Record<string, unknown>>;
  tx: MoralisDecodedTransaction;
}) {
  const supportedEventTypes = new Set([
    "manual_pool_deposit_router",
    "manual_pool_withdraw_router",
    "manual_gauge_stake",
    "manual_gauge_unstake",
  ]);
  if (!supportedEventTypes.has(input.eventType)) {
    return null;
  }
  // A concentrated gauge shares the stake/withdraw names but moves the position NFT, not an LP token.
  if (input.movements.some((movement) => movement.assetType === "erc721")) {
    return null;
  }

  const routerPoolAddress = input.decodedFunction === "addLiquidity" || input.decodedFunction === "removeLiquidity"
    ? findProtocolPoolAddress(input.tx, null)
    : null;
  const lpDirection = input.eventType.includes("unstake") ? "in" : input.eventType.includes("stake") ? "out" : null;
  const lpMovement = lpDirection
    ? firstMovement({
      movements: input.movements,
      assetType: "erc20",
      direction: lpDirection,
    })
    : null;
  const poolAddress = routerPoolAddress ?? asString(lpMovement?.tokenAddress);
  if (!poolAddress) {
    return null;
  }

  const stable = input.decodedFunction === "addLiquidity" || input.decodedFunction === "removeLiquidity"
    ? asBoolean(input.decodedArgs[2])
    : null;
  return basicAmmIdentity(input.chainId, poolAddress, stable);
}

function linksFromMetadata(input: {
  chainId: number;
  metadata: Record<string, unknown> | undefined;
  eventType: string;
  evidence: Record<string, unknown>;
}) {
  const metadata = input.metadata ?? {};
  const links: Array<{
    entityType: string;
    entityId: string;
    linkKind: string;
    confidence: "high" | "medium" | "low";
    evidenceJson: Record<string, unknown>;
  }> = [];
  const append = (entityType: string, entityId: string | null, role: string, confidence: "high" | "medium" | "low" = "high") => {
    if (!entityId) return;
    links.push({
      entityType,
      entityId,
      linkKind: role,
      confidence,
      evidenceJson: {
        source: "engine_v2_classification_metadata",
        eventType: input.eventType,
        reason: input.evidence.reason,
      },
    });
  };

  append("deposit", asString(metadata.depositId), "explicit_deposit_identity");
  append("pool", asString(metadata.poolId), "explicit_pool_identity", asString(metadata.poolId) ? "high" : "medium");
  append("strategy_exposure", asString(metadata.strategyExposureId), "explicit_strategy_identity");
  append("strategy", asString(metadata.strategyId), "explicit_strategy_identity");

  // `migrated_from` names the old identity; the event's other links name the new one.
  const appendMigratedFrom = (entityType: string, fromEntityId: string | null, toEntityId: string | null) => {
    if (!fromEntityId || !toEntityId) return;
    links.push({
      entityType,
      entityId: fromEntityId,
      linkKind: "migrated_from",
      confidence: "high",
      evidenceJson: {
        source: "engine_v2_migration_logs",
        eventType: input.eventType,
        migratedToEntityId: toEntityId,
      },
    });
  };
  appendMigratedFrom("deposit", asString(metadata.migratedFromDepositId), asString(metadata.depositId));

  const tokenId = asString(metadata.lockTokenId) ?? asString(metadata.tokenId);
  const votingEscrowAddress = asString(metadata.votingEscrowAddress);
  const lockKey = votingEscrowAddress && tokenId ? `${input.chainId}:${votingEscrowAddress.toLowerCase()}:${tokenId}` : null;
  append("governance_lock", lockKey, "explicit_lock_identity");
  appendMigratedFrom("governance_lock", asString(metadata.migratedFromLockKey), lockKey);
  append(
    "managed_lock",
    asString(metadata.managedTokenId) ? `${input.chainId}:${asString(metadata.managedTokenId)}` : null,
    "explicit_managed_lock_identity",
    "medium",
  );

  return links;
}

function extractDomainMetadata(input: {
  chainId: number;
  tx: MoralisDecodedTransaction;
  registry: Map<Address, AbiRegistryEntry>;
  eventType: string;
  eventFamily: string;
  movements: Array<Record<string, unknown>>;
}) {
  const metadata: Record<string, unknown> = {};
  const decoded = decodeTransactionInput(input.tx, input.registry);
  const erc721In = firstMovement({ movements: input.movements, assetType: "erc721", direction: "in" });
  const erc721Out = firstMovement({ movements: input.movements, assetType: "erc721", direction: "out" });
  const primaryErc721 = erc721In ?? erc721Out;
  const primaryErc20 = firstMovement({ movements: input.movements, assetType: "erc20" });
  const basicPool = basicPoolMetadata({
    chainId: input.chainId,
    eventType: input.eventType,
    decodedFunction: decoded.functionName ?? null,
    decodedArgs: Array.isArray(decoded.args) ? decoded.args : [],
    movements: input.movements,
    tx: input.tx,
  });

  if (input.eventFamily === "deposit" || input.eventType.startsWith("manual_")) {
    const tokenId = asString(primaryErc721?.tokenId);
    const positionManagerAddress = basicPool
      ? null
      : asString(primaryErc721?.tokenAddress) ?? normalizeAddress(input.tx.to_address);
    const poolAddress = asString(basicPool?.poolAddress) ?? findProtocolPoolAddress(input.tx, positionManagerAddress);
    if (tokenId) metadata.tokenId = tokenId;
    if (positionManagerAddress) metadata.positionManagerAddress = positionManagerAddress;
    if (positionManagerAddress && tokenId) metadata.depositId = `${input.chainId}:${positionManagerAddress.toLowerCase()}:${tokenId}`;
    if (poolAddress) {
      metadata.poolAddress = poolAddress;
      metadata.poolId = `${input.chainId}:${poolAddress}`;
      metadata.primaryPoolId = metadata.poolId;
    }
    if (basicPool) Object.assign(metadata, basicPool);
    metadata.sourceSurface = "deposit";
  }

  if (input.eventFamily === "governance" || input.eventType.startsWith("governance_")) {
    const functionName = decoded.functionName;
    const tokenId = asString(decoded.args[0]) ?? asString(primaryErc721?.tokenId);
    const managedTokenId = functionName === "depositManaged" ? asString(decoded.args[1]) : null;
    const votingEscrowAddress = decoded.entry?.expectedKind === "governance-lock"
      ? decoded.entry.address
      : resolveVotingEscrowAddress({
        chainId: input.chainId,
        targetAddress: input.tx.to_address,
        logAddresses: (input.tx.logs ?? []).map((log) => log.address),
      });
    if (tokenId) metadata.lockTokenId = tokenId;
    if (tokenId) metadata.tokenId = tokenId;
    if (managedTokenId) metadata.managedTokenId = managedTokenId;
    if (votingEscrowAddress) metadata.votingEscrowAddress = votingEscrowAddress;
    metadata.protocolSurface =
      decoded.entry?.expectedKind === "governance-voter" ? "voter" :
      decoded.entry?.expectedKind === "governance-lock" ? "voting_escrow" :
      decoded.entry?.expectedKind === "governance-rebase" ? "reward_distributor" :
      input.eventType.includes("bribe") ? "briber" :
      input.eventType.includes("fee") ? "fee_distributor" :
      "unknown";
    metadata.governanceEventId = `${input.tx.hash.toLowerCase()}:${input.eventType}`;
    metadata.sourceSurface = "governance";
  }

  if (input.eventFamily === "strategy" || input.eventType.startsWith("strategy_")) {
    const wrapperAddress = normalizeAddress(input.tx.to_address);
    const shareMint = firstMovement({
      movements: input.movements,
      assetType: "erc20",
      direction: "in",
      movementKind: "mint",
      tokenAddress: wrapperAddress,
    }) ?? firstMovement({
      movements: input.movements,
      assetType: "erc20",
      direction: "out",
      movementKind: "burn",
      tokenAddress: wrapperAddress,
    });
    const poolAddress = findProtocolPoolAddress(input.tx, wrapperAddress);
    if (wrapperAddress) metadata.wrapperAddress = wrapperAddress;
    if (wrapperAddress) metadata.strategyExposureId = `${input.chainId}:${wrapperAddress}`;
    if (poolAddress) {
      metadata.poolAddress = poolAddress;
      metadata.poolId = `${input.chainId}:${poolAddress}`;
      metadata.primaryPoolId = metadata.poolId;
    }
    if (shareMint?.amountRaw) {
      metadata.sharesRaw = shareMint.amountRaw;
      metadata.shareDeltaRaw = shareMint.amountRaw;
    }
    metadata.sourceSurface = "strategy";
  }

  if (input.eventType.includes("claim") || input.eventType.includes("reward") || input.eventType.includes("fee") || input.eventType.includes("bribe")) {
    if (primaryErc20?.tokenAddress) metadata.tokenAddress = primaryErc20.tokenAddress;
    if (primaryErc20?.amountRaw) metadata.amountRaw = primaryErc20.amountRaw;
    const claimContract = normalizeAddress(input.tx.to_address);
    if (claimContract) metadata.claimContract = claimContract;
    if (claimContract) metadata.toAddress = claimContract;
    metadata.rewardId = `${input.tx.hash.toLowerCase()}:${input.eventType}`;
    metadata.rewardType =
      input.eventType.includes("bribe") ? "governance_bribe" :
      input.eventType.includes("fee")
        ? (input.eventFamily === "governance" || input.eventType.startsWith("governance_") ? "governance_fee" : "fee_claim")
        :
      input.eventType.includes("rebase") ? "rebase" :
      input.eventType.includes("strategy") ? "strategy_reward" :
      "unknown";
  }

  if (input.eventType === "manual_gauge_stake" || input.eventType === "manual_gauge_unstake") {
    const gaugeAddress = normalizeAddress(input.tx.to_address);
    if (gaugeAddress) metadata.toAddress = gaugeAddress;
  }

  if (primaryErc20?.tokenAddress) metadata.tokenAddress ??= primaryErc20.tokenAddress;
  return metadata;
}

export async function runEngineV2ClassifyChronological(
  rawPayload: unknown,
  deps: EngineV2ClassificationDeps = {},
) {
  const payload = engineV2WalletPayloadSchema.parse(rawPayload);
  if (!deps.loadTransactions && !payload.collectionRunId) {
    throw new Error("ENGINE_V2_COLLECTION_RUN_ID_REQUIRED");
  }
  if (payload.analysisRunId) {
    await updateAnalysisRunProgress(payload.analysisRunId, {
      status: "running",
      stage: "engine_v2_classification",
      progressPct: 56,
    });
  }
  const loadedTransactions = await (deps.loadTransactions?.(payload) ?? loadTransactionsFromProviderPages(payload));
  const registry = await (deps.loadRegistry?.(payload) ?? loadAbiRegistryFromDb(payload));
  // History normalization only decodes standard Transfer/Approval logs; every
  // other event is decoded here with the persisted ABI of its emitter.
  const transactions = loadedTransactions.map((tx) => decodeTransactionLogs(tx, registry));
  taskInfo("engine-v2-classify-chronological", "classifying transactions chronologically", {
    chainId: payload.chainId,
    walletAddress: payload.walletAddress,
    transactionCount: transactions.length,
    registrySize: registry.size,
  });
  // Only a position collect or decrease depends on what happened in earlier runs.
  const needsHistory = transactions.some((tx) => tx.logs?.some((log) => (
    (log.decoded_event?.label === "Collect" || log.decoded_event?.label === "DecreaseLiquidity")
    && lookupProtocolContract(payload.chainId, log.address)?.role === "position_manager"
  )));
  const history = needsHistory
    ? await (deps.loadPositionHistory?.(payload)
      ?? (deps.loadTransactions ? Promise.resolve([]) : loadWalletHistoryFromProviderPages(payload)))
    : [];
  // Like the stored history, Aero is only read for the stored transactions or when readers are given.
  const ethCall = deps.ethCall ?? (deps.loadTransactions ? null : alchemyEthCall);
  const aeroCatalog = deps.aeroCatalog ?? (deps.loadTransactions ? null : {
    store: aeroCatalogDbStore,
    findLogs: (request: ContractLogRequest) => getHistorySource().findContractLogs(request),
  });
  const historyTransactions = history.map((tx) => decodeTransactionLogs(tx, registry));
  // What this run needs recognized: it can refresh a catalog that is behind it.
  const references = transactions.flatMap((tx) => aeroTouchedContracts({
    tx, walletAddress: payload.walletAddress as Address, chainId: payload.chainId,
  }).map((address) => ({ address, blockNumber: tx.block_number ? BigInt(tx.block_number) : null })));
  // A failed scan or read throws here, before anything is persisted, so the task is retried.
  const basicFacts = ethCall && aeroCatalog
    && [...transactions, ...historyTransactions].some((tx) => mayInvolveAeroContracts(payload.chainId, tx))
    ? await resolveAeroFacts({
      chainId: payload.chainId,
      catalog: await loadAeroCatalog({ chainId: payload.chainId, references, ...aeroCatalog }),
      touched: references.map((reference) => reference.address),
      ethCall,
      store: aeroCatalog.store,
    })
    : undefined;
  // Injected transactions mean no live environment: other chains are only read when asked.
  const crossChainMessages = await (deps.loadCrossChainMessages?.({ chainId: payload.chainId, walletAddress: payload.walletAddress })
    ?? (deps.loadTransactions ? Promise.resolve(NO_CROSS_CHAIN_MESSAGES)
      : loadCrossChainMessagesFromDb({ chainId: payload.chainId, walletAddress: payload.walletAddress })));
  const classified = classifyTransactionsChronologically({
    basicFacts,
    crossChainMessages,
    historyTransactions,
    transactions,
    walletAddress: payload.walletAddress as Address,
    chainId: payload.chainId,
    registry,
  });
  if (deps.persistClassifications) {
    await deps.persistClassifications(classified);
  } else {
    await persistClassificationsToDb({
      chainId: payload.chainId,
      walletAddress: payload.walletAddress,
      items: classified,
      registry,
    });
  }
  const events = classified.flatMap((item) => [item.classification, ...(item.additionalClassifications ?? [])]);
  const eventTypeCounts = events.reduce<Record<string, number>>((acc, classification) => {
    acc[classification.eventType] = (acc[classification.eventType] ?? 0) + 1;
    return acc;
  }, {});
  taskInfo("engine-v2-classify-chronological", "classification summary", {
    classifiedCount: classified.length,
    eventTypeCounts,
  });
  const triggerTask = deps.trigger ?? (async (taskId, taskPayload, options) => {
    const { tasks } = await import("@trigger.dev/sdk/v3");
    await tasks.trigger(taskId, taskPayload, options);
  });
  taskInfo("engine-v2-classify-chronological", "queueing enrichment planning", {
    chainId: payload.chainId,
    walletAddress: payload.walletAddress,
  });
  await triggerTask("engine-v2-plan-enrichment", payload, {
    idempotencyKey: `engine-v2-plan-enrichment:${payload.chainId}:${payload.walletAddress}:${payload.collectionRunId ?? "latest"}`,
  });

  return {
    classifiedCount: classified.length,
    eventTypes: classified.flatMap((item) => [item.classification, ...(item.additionalClassifications ?? [])]
      .map((classification) => classification.eventType)),
  };
}

export const engineV2ClassifyChronologicalTask = task({
  id: "engine-v2-classify-chronological",
  // Verification reads can fail for a while; nothing is persisted until all of them succeed.
  // The only stage that still holds the whole history in memory. It gets 1 GB, and 2 GB only if that runs out.
  machine: "small-2x",
  retry: { maxAttempts: 5, minTimeoutInMs: 5_000, maxTimeoutInMs: 60_000, factor: 2, outOfMemory: { machine: "medium-1x" } },
  run: async (payload: unknown) => withPipelineTask(
    "engine-v2-classify-chronological",
    payload,
    () => runEngineV2ClassifyChronological(payload),
  ),
});
