import assert from "node:assert/strict";
import test from "node:test";

import {
  knownAddressKindToLockProvenance,
  pickClosestHistoricalPricePoint,
  planNeedsFromDomainEventRows,
  runEngineV2RunEnrichmentBatch,
} from "./engine-v2-enrichment.task";
import { enrichmentNeedNaturalKey } from "@/server/analysis/engine-v2/enrichment";

const walletAddress = "0x0000000000000000000000000000000000000001";

test("runEngineV2RunEnrichmentBatch respects bounded batches and unresolved outcomes", async () => {
  const result = await runEngineV2RunEnrichmentBatch({
    chainId: 8453,
    walletAddress,
    limit: 1,
  }, {
    loadQueuedNeeds: async () => [
      {
        chainId: 8453,
        walletAddress,
        needType: "historical_price",
        targetType: "transaction",
        targetId: "0x1",
      },
      {
        chainId: 8453,
        walletAddress,
        needType: "abi",
        targetType: "contract",
        targetId: "0x2",
      },
    ],
    resolveNeed: async () => "unresolved",
    trigger: async () => undefined,
  });

  assert.deepEqual(result, {
    attemptedCount: 1,
    resolvedCount: 0,
    unresolvedCount: 1,
    failedCount: 0,
  });
});

test("runEngineV2RunEnrichmentBatch requeues enrichment while blocking needs remain", async () => {
  const triggered: string[] = [];
  let loadCount = 0;

  const result = await runEngineV2RunEnrichmentBatch({
    chainId: 8453,
    walletAddress,
    limit: 1,
  }, {
    loadQueuedNeeds: async ({ needTypes }) => {
      loadCount += 1;
      if (loadCount === 1) {
        return [
          {
            id: "need-1",
            chainId: 8453,
            walletAddress,
            needType: "historical_price",
            targetType: "token",
            targetId: "0x1",
          },
          {
            id: "need-2",
            chainId: 8453,
            walletAddress,
            needType: "pool_definition",
            targetType: "pool",
            targetId: "0x2",
          },
        ];
      }

      assert.deepEqual(needTypes, [
        "abi",
        "selector",
        "log_decode",
        "historical_price",
        "pool_definition",
        "lock_identity",
        "distributor_pool_link",
        "strategy_state",
        "transaction_decoded_backfill",
      ]);
      return [{
        id: "need-2",
        chainId: 8453,
        walletAddress,
        needType: "pool_definition",
        targetType: "pool",
        targetId: "0x2",
      }];
    },
    resolveNeed: async () => "resolved",
    trigger: async (taskId) => {
      triggered.push(taskId);
    },
  });

  assert.deepEqual(result, {
    attemptedCount: 1,
    resolvedCount: 1,
    unresolvedCount: 0,
    failedCount: 0,
  });
  assert.deepEqual(triggered, ["engine-v2-run-enrichment-batch"]);
});

test("runEngineV2RunEnrichmentBatch triggers accounting once only non-blocking needs remain", async () => {
  const triggered: string[] = [];
  let loadCount = 0;

  const result = await runEngineV2RunEnrichmentBatch({
    chainId: 8453,
    walletAddress,
    limit: 1,
  }, {
    loadQueuedNeeds: async () => {
      loadCount += 1;
      if (loadCount === 1) {
        return [
          {
            id: "need-1",
            chainId: 8453,
            walletAddress,
            needType: "historical_price",
            targetType: "token",
            targetId: "0x1",
          },
          {
            id: "need-2",
            chainId: 8453,
            walletAddress,
            needType: "token_metadata",
            targetType: "token",
            targetId: "0x2",
          },
        ];
      }

      return [];
    },
    resolveNeed: async () => "resolved",
    trigger: async (taskId) => {
      triggered.push(taskId);
    },
  });

  assert.deepEqual(result, {
    attemptedCount: 1,
    resolvedCount: 1,
    unresolvedCount: 0,
    failedCount: 0,
  });
  assert.deepEqual(triggered, ["engine-v2-account-chronological"]);
});

test("pickClosestHistoricalPricePoint chooses the nearest provider point", () => {
  const point = pickClosestHistoricalPricePoint([
    { value: "0.9", timestamp: "2026-01-01T00:00:00.000Z" },
    { value: "1.1", timestamp: "2026-01-01T02:00:00.000Z" },
  ], new Date("2026-01-01T01:20:00.000Z"));

  assert.equal(point?.value, "1.1");
});

test("knownAddressKindToLockProvenance promotes protocol-grants style addresses", () => {
  assert.equal(knownAddressKindToLockProvenance("protocol-grants"), "protocol_grant");
  assert.equal(knownAddressKindToLockProvenance("governance-voter"), "unknown");
});

test("planNeedsFromDomainEventRows plans no provider needs for excluded events", () => {
  const event = (id: string, coverageStatus: string, tokenAddress: string) => ({
    id,
    chainId: 8453,
    walletAddress,
    txHash: `0x${id}`,
    sequenceIndex: 0,
    occurredAt: new Date("2026-01-01T00:00:00.000Z"),
    eventType: coverageStatus === "excluded" ? "excluded_unrecognized_asset_transfer" : "cash_in_token_transfer",
    eventFamily: coverageStatus === "excluded" ? "activity" : "cashflow",
    coverageStatus,
    confidence: "high",
    reasonCodes: ["third_party_transaction"],
    evidenceJson: { movements: [{ tokenAddress, direction: "in", amountRaw: "1" }] },
    metadataJson: { poolAddress: "0x00000000000000000000000000000000000000d1" },
  }) as never;
  const needs = planNeedsFromDomainEventRows([
    event("e1", "excluded", "0x00000000000000000000000000000000000000e1"),
    event("f1", "full", "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913"),
  ]);
  assert.ok(needs.length > 0);
  assert.ok(needs.every((need) => need.sourceDomainEventId === "f1"));
  assert.ok(!needs.some((need) => need.targetId.includes("0x00000000000000000000000000000000000000e1")));
});

const LEGACY_ESCROW = "0xebf418fe2512e7e6bd9b87a8f0f294acdc67e6b4";
const AERO_ESCROW = "0xbf7977e1521e9a3032bf7243ee4712f311f13915";
const LEGACY_AERO = "0x940181a94a35a4569e4529a3cdfb74e38fd98631";
const NEW_AERO = "0x3f5bf3edac59d650d8fdf9657a71f2f904a3a4ee";

function domainEvent(input: {
  id: string;
  eventType: string;
  eventFamily: string;
  metadataJson?: Record<string, unknown>;
  movements?: Array<Record<string, unknown>>;
}) {
  return {
    id: input.id,
    chainId: 8453,
    walletAddress,
    txHash: "0xaaa",
    sequenceIndex: 0,
    occurredAt: new Date("2026-11-01T00:00:00.000Z"),
    eventType: input.eventType,
    eventFamily: input.eventFamily,
    coverageStatus: "full",
    confidence: "high",
    reasonCodes: [],
    evidenceJson: { movements: input.movements ?? [] },
    metadataJson: input.metadataJson ?? {},
  } as never;
}

const lockEvent = (id: string, votingEscrowAddress: string | null) => domainEvent({
  id,
  eventType: "governance_vote",
  eventFamily: "governance",
  metadataJson: { lockTokenId: "7", ...(votingEscrowAddress ? { votingEscrowAddress } : {}) },
});

test("legacy veNFT #7 and sAERO #7 stay two lock identity needs", () => {
  const needs = planNeedsFromDomainEventRows([
    lockEvent("legacy", LEGACY_ESCROW),
    lockEvent("aero", AERO_ESCROW),
    lockEvent("legacy-again", LEGACY_ESCROW.toUpperCase().replace("0X", "0x")),
  ]).filter((need) => need.needType === "lock_identity");

  assert.deepEqual(needs.map((need) => need.targetId), [
    `8453:${LEGACY_ESCROW}:7`,
    `8453:${AERO_ESCROW}:7`,
  ]);
  assert.deepEqual(
    needs.map((need) => [need.requestJson?.lockTokenId, String(need.requestJson?.votingEscrowAddress).toLowerCase()]),
    [["7", LEGACY_ESCROW], ["7", AERO_ESCROW]],
  );
  assert.notEqual(enrichmentNeedNaturalKey(needs[0]!), enrichmentNeedNaturalKey(needs[1]!));
});

test("a lock event without an escrow never replaces the need that names one", () => {
  const needs = planNeedsFromDomainEventRows([
    lockEvent("legacy", LEGACY_ESCROW),
    lockEvent("no-escrow", null),
  ]).filter((need) => need.needType === "lock_identity");

  assert.deepEqual(needs.map((need) => [need.targetId, need.requestJson?.votingEscrowAddress]), [
    [`8453:${LEGACY_ESCROW}:7`, LEGACY_ESCROW],
    ["7", null],
  ]);
});

test("legacy AERO and new AERO are priced and described by their own token", () => {
  const needs = planNeedsFromDomainEventRows([
    domainEvent({
      id: "liquid",
      eventType: "liquid_migrated",
      eventFamily: "activity",
      metadataJson: { fromTokenAddress: LEGACY_AERO, toTokenAddress: NEW_AERO },
      movements: [
        { tokenAddress: LEGACY_AERO, direction: "out", amountRaw: "5" },
        { tokenAddress: NEW_AERO, direction: "in", amountRaw: "5" },
      ],
    }),
    // A second operation of the same transaction asks for the same prices only once.
    domainEvent({
      id: "second",
      eventType: "swap",
      eventFamily: "swap",
      movements: [{ tokenAddress: NEW_AERO, direction: "out", amountRaw: "5" }],
    }),
  ]);

  for (const needType of ["historical_price", "token_metadata"]) {
    const targets = needs.filter((need) => need.needType === needType).map((need) => need.targetId.split(":")[0]);
    assert.deepEqual(targets, [LEGACY_AERO, NEW_AERO]);
  }
});

test("planNeedsFromDomainEventRows asks the WETH price for a native ETH movement", () => {
  const needs = planNeedsFromDomainEventRows([{
    id: "native",
    chainId: 8453,
    walletAddress,
    txHash: "0xnative",
    sequenceIndex: 0,
    occurredAt: new Date("2026-01-01T00:00:00.000Z"),
    eventType: "cash_in_native",
    eventFamily: "cashflow",
    coverageStatus: "full",
    confidence: "high",
    reasonCodes: [],
    metadataJson: {},
    evidenceJson: { movements: [{ direction: "in", assetType: "native", tokenAddress: null, amountRaw: "1" }] },
  } as never]);

  assert.deepEqual(
    needs.filter((need) => need.needType === "historical_price").map((need) => need.targetId),
    ["0x4200000000000000000000000000000000000006:0xnative"],
  );
});

test("a native movement asks the price of its own chain's wrapped token, and none where the chain has no verified one", () => {
  const row = (chainId: number) => ({
    id: `native-${chainId}`, chainId, walletAddress, txHash: `0x${chainId}`, sequenceIndex: 0,
    occurredAt: new Date("2026-01-01T00:00:00.000Z"), eventType: "bridge_remote_call", eventFamily: "transfer",
    coverageStatus: "full", confidence: "high", reasonCodes: [], metadataJson: {},
    evidenceJson: { movements: [{ direction: "out", assetType: "native", tokenAddress: null, amountRaw: "1" }] },
  });
  const needs = planNeedsFromDomainEventRows([row(1), row(5042)] as never);
  assert.deepEqual(
    needs.filter((need) => need.needType === "historical_price").map((need) => [need.chainId, need.targetId]),
    [[1, "0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2:0x1"]],
  );
});
