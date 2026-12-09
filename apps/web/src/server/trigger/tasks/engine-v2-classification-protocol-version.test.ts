import assert from "node:assert/strict";
import test, { mock } from "node:test";

import { getTableName, type Table } from "drizzle-orm";
import { encodeFunctionData, type Abi } from "viem";

import type { AbiRegistryEntry, Address, MoralisDecodedTransaction } from "@/server/analysis/decoded-history";
import { loadSnapshotAbiRegistry } from "@/server/analysis/engine-v2/regression/classification-snapshot";
import { withBundledAbis } from "@/server/protocols/aero/bundledAbis";

type Row = Record<string, unknown>;

const WALLET = "0x0000000000000000000000000000000000000001";
const LEGACY_ESCROW = "0xebf418fe2512e7e6bd9b87a8f0f294acdc67e6b4";
const SAERO = "0xbf7977e1521e9a3032bf7243ee4712f311f13915";
const LEGACY_VOTER = "0x16613524e02ad97edfef371bc883f2f5d6c480a5";

const written = new Map<string, Row[]>();
mock.module("@/server/db/client", {
  namedExports: {
    getDb: () => ({
      select: () => ({ from: () => ({ where: async () => [{ id: "canonical-1", txHash: "0x1" }] }) }),
      async transaction(run: (trx: unknown) => Promise<unknown>) {
        return run(this);
      },
      delete: () => ({ where: async () => undefined }),
      insert: (table: Table) => ({
        values: (value: Row | Row[]) => {
          const name = getTableName(table);
          const rows = Array.isArray(value) ? value : [value];
          written.set(name, [...(written.get(name) ?? []), ...rows]);
          return {
            onConflictDoNothing: async () => undefined,
            onConflictDoUpdate: () => Object.assign(Promise.resolve(), { returning: async () => [{ id: "event-1" }] }),
          };
        },
      }),
    }),
  },
});

test("the persisted domain event carries protocolVersion and the escrow of the called contract", async () => {
  const { runEngineV2ClassifyChronological } = await import("./engine-v2-classification.task");
  const bundled = withBundledAbis(8453, loadSnapshotAbiRegistry());
  const registry = new Map<Address, AbiRegistryEntry>([[SAERO as Address, bundled.get(SAERO as Address)!], ...bundled]);
  const spies = (["info", "log"] as const).map((name) => mock.method(console, name, () => undefined));
  try {
    await runEngineV2ClassifyChronological({
      chainId: 8453,
      walletAddress: WALLET,
      collectionRunId: "00000000-0000-4000-8000-000000000000",
    }, {
      loadTransactions: async () => [{
        hash: "0x1",
        from_address: WALLET,
        to_address: LEGACY_VOTER,
        receipt_status: "1",
        input: encodeFunctionData({
          abi: registry.get(LEGACY_VOTER as Address)!.abi as Abi,
          functionName: "vote",
          args: [7n, ["0x00000000000000000000000000000000000000aa"], [1n]],
        }),
        logs: [],
      } as MoralisDecodedTransaction],
      loadRegistry: async () => registry,
      trigger: async () => undefined,
    });
  } finally {
    spies.forEach((spy) => spy.mock.restore());
  }

  const event = written.get("engine_v2_domain_events")![0]!;
  assert.equal((event.metadataJson as Row).protocolVersion, "aerodrome");
  assert.equal((event.evidenceJson as Row).protocolVersion, "aerodrome");
  assert.equal((event.metadataJson as Row).votingEscrowAddress, LEGACY_ESCROW);
  const lockLinks = written.get("engine_v2_domain_event_links")!.filter((link) => link.entityType === "governance_lock");
  assert.deepEqual(lockLinks.map((link) => link.entityId), [`8453:${LEGACY_ESCROW}:7`]);
});
