// Read-only: compares the persisted read models of one wallet with each other and with
// one live position read; writes no accounting.
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

import { and, asc, eq, inArray } from "drizzle-orm";

import { runChronologicalAccounting } from "@/server/analysis/engine-v2/accounting";
import { lockHistoryEventIds, reconcileAccounting, type ReconcileInput } from "@/server/analysis/engine-v2/accounting/reconcile";
import { loadPoolTokensByPoolId, readEngineV2SurfaceRows } from "@/server/analysis/engine-v2/materializers";
import { closeDb, getDb } from "@/server/db/client";
import { engineV2DomainEventLinks, engineV2DomainEvents } from "@/server/db/schema";
import { compareLivePositions } from "@/server/live/overlay";
import { getLiveSnapshot } from "@/server/live/snapshot";
import { listPoolSummaries } from "@/server/pools/pools.repository";
import { findStrategyExposures } from "@/server/strategies/strategies.repository";

function loadLocalEnvFile() {
  const envFilePath = resolve(process.cwd(), ".env.local");
  if (!existsSync(envFilePath)) {
    return;
  }

  for (const line of readFileSync(envFilePath, "utf8").split(/\r?\n/)) {
    const trimmedLine = line.trim();
    if (!trimmedLine || trimmedLine.startsWith("#")) {
      continue;
    }

    const separatorIndex = trimmedLine.indexOf("=");
    if (separatorIndex <= 0) {
      continue;
    }

    const key = trimmedLine.slice(0, separatorIndex).trim();
    const value = trimmedLine.slice(separatorIndex + 1).trim().replace(/^['"]|['"]$/g, "");
    if (!process.env[key]) {
      process.env[key] = value;
    }
  }
}

loadLocalEnvFile();

async function loadAccountingInput(input: { chainId: number; walletAddress: string }) {
  const db = getDb();
  const events = await db.select().from(engineV2DomainEvents).where(and(
    eq(engineV2DomainEvents.chainId, input.chainId),
    eq(engineV2DomainEvents.walletAddress, input.walletAddress.toLowerCase()),
  )).orderBy(asc(engineV2DomainEvents.occurredAt), asc(engineV2DomainEvents.sequenceIndex), asc(engineV2DomainEvents.txEventIndex));
  const eventIds = events.map((event) => event.id);
  const links = eventIds.length > 0
    ? await db.select().from(engineV2DomainEventLinks).where(and(
      eq(engineV2DomainEventLinks.chainId, input.chainId),
      inArray(engineV2DomainEventLinks.domainEventId, eventIds),
    ))
    : [];

  const poolTokensByPoolId = await loadPoolTokensByPoolId({
    chainId: input.chainId,
    poolIds: Array.from(new Set(links.filter((link) => link.entityType === "pool").map((link) => link.entityId))),
  });

  return {
    poolTokensByPoolId,
    events: events.map((event) => ({
      id: event.id,
      chainId: event.chainId,
      walletAddress: event.walletAddress,
      canonicalTransactionId: event.canonicalTransactionId,
      eventType: event.eventType,
      eventFamily: event.eventFamily,
      occurredAt: event.occurredAt,
      txHash: event.txHash,
      sequenceIndex: event.sequenceIndex,
      coverageStatus: event.coverageStatus,
      confidence: event.confidence,
      reasonCodes: event.reasonCodes,
      valueEffectJson: event.valueEffectJson,
      evidenceJson: event.evidenceJson,
      metadataJson: event.metadataJson,
    })),
    links: links.map((link) => ({
      domainEventId: link.domainEventId,
      entityType: link.entityType,
      entityId: link.entityId,
      linkKind: link.linkKind,
      confidence: link.confidence,
      evidenceJson: link.evidenceJson,
    })),
  };
}

async function main() {
  const walletAddress = process.argv[2]?.toLowerCase();
  const chainId = Number(process.argv[3] ?? 8453);
  if (!walletAddress) {
    throw new Error("usage: npm run accounting:reconcile -- <wallet> [chainId]");
  }

  const accounting = runChronologicalAccounting(await loadAccountingInput({ chainId, walletAddress }));
  const rows = async <T>(surface: string) => await readEngineV2SurfaceRows<T>({ chainId, walletAddress, surface, enabled: true }) ?? [];
  const results = reconcileAccounting({
    pools: await rows<ReconcileInput["pools"][number]>("pools"),
    deposits: await rows<ReconcileInput["deposits"][number]>("deposits"),
    strategies: await rows<ReconcileInput["strategies"][number]>("strategies"),
    events: accounting.events,
    positionEventIds: [...accounting.deposits, ...accounting.strategies]
      .map((position) => position.lifecycle.flatMap((item) => item.eventId ?? [])),
    rewardEventIds: accounting.rewards.flatMap((reward) => reward.sourceDomainEventId ?? []),
    cashFlowEventIds: accounting.cashFlows.flatMap((flow) => flow.eventId ?? []),
    governanceEventIds: lockHistoryEventIds(await rows<Parameters<typeof lockHistoryEventIds>[0][number]>("governance")),
  });
  // The one network read of this command: the same live positions the screens use.
  const [poolRows, exposures, live] = await Promise.all([
    listPoolSummaries({ chainId, walletAddress }),
    findStrategyExposures({ chainId, walletAddress }),
    getLiveSnapshot({ chainId, walletAddress }).catch(() => null),
  ]);
  results.push({ invariant: "pools match the live positions Overview shows", failures: compareLivePositions(poolRows, live, exposures) });

  for (const { invariant, failures } of results) {
    console.log(`${failures.length === 0 ? "PASS" : "FAIL"} ${invariant}`);
    for (const failure of failures) console.log(`  ${failure}`);
  }
  if (results.some((item) => item.failures.length > 0)) process.exitCode = 1;
}

main()
  .catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await closeDb();
  });
