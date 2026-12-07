import assert from "node:assert/strict";
import test from "node:test";

import * as schema from "@/server/db/schema";

const requiredTables = [
  "engineV2CollectionRuns",
  "engineV2ProviderPages",
  "canonicalTransactions",
  "canonicalTransactionLogs",
  "canonicalInternalTransactions",
  "canonicalAssetMovements",
  "canonicalCalls",
  "contractAbis",
  "contractAbiSelectors",
  "engineV2ProtocolKnownAddresses",
  "engineV2ProtocolStateSnapshots",
  "engineV2DomainEvents",
  "engineV2DomainEventLinks",
  "engineV2ClassificationTraces",
  "engineV2EnrichmentNeeds",
  "engineV2GovernanceLocks",
  "engineV2ManagedLockLinks",
  "engineV2GovernanceClaimItems",
  "engineV2DistributorPoolLinks",
  "engineV2AccountingLots",
  "engineV2ResidualInventory",
  "engineV2ReadModelRows",
] as const;

test("Engine V2 schema exports required foundational tables", () => {
  for (const tableName of requiredTables) {
    assert.ok(schema[tableName], `${tableName} should be exported`);
  }
});

test("domain events are identified by transaction and position inside it, not by the shifting wallet-wide sequence", async () => {
  const { getTableConfig } = await import("drizzle-orm/pg-core");
  const { readFileSync } = await import("node:fs");
  const { resolve } = await import("node:path");
  const config = getTableConfig(schema.engineV2DomainEvents);
  const unique = config.indexes.filter((index) => index.config.unique);
  assert.deepEqual(
    unique.map((index) => index.config.columns.map((column) => (column as { name: string }).name)),
    [["chain_id", "wallet_address", "tx_hash", "tx_event_index"]],
  );
  const { DOMAIN_EVENT_IDENTITY_COLUMNS } = await import("@/server/analysis/engine-v2/classification/domain-events.repository");
  assert.deepEqual(DOMAIN_EVENT_IDENTITY_COLUMNS.map((column) => column.name), unique[0]?.config.columns.map((column) => (column as { name: string }).name));
  const migration = readFileSync(resolve(process.cwd(), "src/server/db/migrations/0016_domain_event_tx_identity.sql"), "utf8");
  const dedupeAt = migration.indexOf("DELETE FROM \"engine_v2_domain_events\"");
  const uniqueAt = migration.indexOf("CREATE UNIQUE INDEX \"engine_v2_domain_events_tx_identity_uidx\"");
  assert.ok(dedupeAt > 0 && uniqueAt > dedupeAt, "duplicates are removed before the new unique index is created");
});
