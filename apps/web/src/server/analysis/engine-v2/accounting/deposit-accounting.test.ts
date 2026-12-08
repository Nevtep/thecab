import assert from "node:assert/strict";
import test from "node:test";

import { accountManualDeposits } from "./index";
import type { EngineV2DomainEventLike, EngineV2EntityLinkLike } from "./index";

const walletAddress = "0x0000000000000000000000000000000000000001";

function depositEvent(overrides: Partial<EngineV2DomainEventLike>): EngineV2DomainEventLike {
  return {
    id: "deposit-event",
    chainId: 8453,
    walletAddress,
    eventType: "manual_position_created",
    eventFamily: "deposit",
    occurredAt: new Date("2026-01-01T00:00:00.000Z"),
    txHash: "0xdep",
    sequenceIndex: 0,
    coverageStatus: "full",
    confidence: "high",
    reasonCodes: [],
    metadataJson: {
      positionManagerAddress: "0x00000000000000000000000000000000000000aa",
      tokenId: "123",
      valueUsd: "100",
    },
    ...overrides,
  };
}

test("accountManualDeposits projects lifecycle only with explicit tokenId identity", () => {
  const links: EngineV2EntityLinkLike[] = [
    { domainEventId: "deposit-event", entityType: "pool", entityId: "pool-1" },
  ];
  const rows = accountManualDeposits({
    links,
    events: [
      depositEvent({ id: "deposit-event" }),
      depositEvent({ id: "collect-event", eventType: "manual_position_fee_claim", sequenceIndex: 1, metadataJson: { tokenId: "123", valueUsd: "7" } }),
      depositEvent({ id: "close-event", eventType: "manual_position_withdraw", sequenceIndex: 2, metadataJson: { tokenId: "123", valueUsd: "80" } }),
      depositEvent({ id: "missing-token", metadataJson: { valueUsd: "999" } }),
    ],
  });

  assert.equal(rows.length, 1);
  assert.equal(rows[0]?.tokenId, "123");
  assert.equal(rows[0]?.status, "closed");
  assert.equal(rows[0]?.capitalInUsd, "100");
  assert.equal(rows[0]?.capitalOutUsd, "80");
  assert.equal(rows[0]?.rewardsUsd, "7");
});

test("accountManualDeposits keeps gauge reward claims on the known deposit identity for the same tokenId", () => {
  const rows = accountManualDeposits({
    events: [
      depositEvent({
        id: "open-event",
        eventType: "manual_position_created",
        metadataJson: {
          positionManagerAddress: "0x00000000000000000000000000000000000000aa",
          tokenId: "123",
        },
      }),
      depositEvent({
        id: "claim-event",
        eventType: "manual_gauge_reward_claim",
        sequenceIndex: 1,
        metadataJson: {
          positionManagerAddress: "0x00000000000000000000000000000000000000bb",
          tokenId: "123",
        },
      }),
    ],
  });

  assert.equal(rows.length, 1);
  assert.equal(rows[0]?.depositId, "8453:0x00000000000000000000000000000000000000aa:123");
  assert.equal(rows[0]?.tokenId, "123");
  assert.deepEqual(rows[0]?.lifecycle.map((event) => event.eventType), [
    "manual_position_created",
    "manual_gauge_reward_claim",
  ]);
});

test("accountManualDeposits groups basic amm lifecycle by pool when tokenId is absent", () => {
  const poolAddress = "0xb2cc224c1c9fee385f8ad6a55b4d94e92359dc59";
  const poolId = `8453:${poolAddress}`;
  const depositId = `8453:basic_amm:${poolAddress}`;
  const rows = accountManualDeposits({
    events: [
      depositEvent({
        id: "basic-open",
        eventType: "manual_pool_deposit_router",
        metadataJson: {
          depositKind: "basic_amm",
          depositId,
          poolAddress,
          poolId,
          poolType: "volatile",
          valueUsd: "10",
        },
      }),
      depositEvent({
        id: "basic-stake",
        eventType: "manual_gauge_stake",
        sequenceIndex: 1,
        metadataJson: {
          depositKind: "basic_amm",
          depositId,
          poolAddress,
          poolId,
        },
      }),
      depositEvent({
        id: "basic-unstake",
        eventType: "manual_gauge_unstake",
        sequenceIndex: 2,
        metadataJson: {
          depositKind: "basic_amm",
          depositId,
          poolAddress,
          poolId,
        },
      }),
      depositEvent({
        id: "basic-close",
        eventType: "manual_pool_withdraw_router",
        sequenceIndex: 3,
        metadataJson: {
          depositKind: "basic_amm",
          depositId,
          poolAddress,
          poolId,
          valueUsd: "8",
        },
      }),
    ],
  });

  assert.equal(rows.length, 1);
  assert.equal(rows[0]?.depositId, depositId);
  assert.equal(rows[0]?.tokenId, null);
  assert.equal(rows[0]?.poolId, poolId);
  assert.equal(rows[0]?.status, "closed");
  assert.deepEqual(rows[0]?.lifecycle.map((event) => event.eventType), [
    "manual_pool_deposit_router",
    "manual_gauge_stake",
    "manual_gauge_unstake",
    "manual_pool_withdraw_router",
  ]);
});

test("accountManualDeposits creates a new basic amm episode when the same pool reopens later", () => {
  const poolAddress = "0xb2cc224c1c9fee385f8ad6a55b4d94e92359dc59";
  const poolId = `8453:${poolAddress}`;
  const depositBaseId = `8453:basic_amm:${poolAddress}`;
  const rows = accountManualDeposits({
    events: [
      depositEvent({
        id: "episode-1-open",
        occurredAt: new Date("2026-01-01T00:00:00.000Z"),
        eventType: "manual_pool_deposit_router",
        metadataJson: { depositKind: "basic_amm", depositId: depositBaseId, poolAddress, poolId, valueUsd: "10" },
      }),
      depositEvent({
        id: "episode-1-close",
        occurredAt: new Date("2026-01-02T00:00:00.000Z"),
        sequenceIndex: 1,
        eventType: "manual_pool_withdraw_router",
        metadataJson: { depositKind: "basic_amm", depositId: depositBaseId, poolAddress, poolId, valueUsd: "8" },
      }),
      depositEvent({
        id: "episode-2-open",
        occurredAt: new Date("2026-01-03T00:00:00.000Z"),
        sequenceIndex: 2,
        eventType: "manual_pool_deposit_router",
        metadataJson: { depositKind: "basic_amm", depositId: depositBaseId, poolAddress, poolId, valueUsd: "12" },
      }),
    ],
  });

  assert.equal(rows.length, 2);
  assert.equal(rows[0]?.depositId, depositBaseId);
  assert.equal(rows[0]?.status, "closed");
  assert.equal(rows[1]?.depositId, `${depositBaseId}:2`);
  assert.equal(rows[1]?.status, "open");
});

const legacyPositionManager = "0x827922686190790b37229fd06084350e74485b72";
const aeroPositionManager = "0x4857db576ee0e45f10525ec59527bfd10beec60b";
const gaugeAddress = "0x00000000000000000000000000000000000000cc";

function positionEvent(id: string, positionManagerAddress: string, overrides: Partial<EngineV2DomainEventLike> = {}) {
  return depositEvent({
    id,
    eventType: "manual_position_created",
    metadataJson: { positionManagerAddress, tokenId: "123", valueUsd: "100" },
    ...overrides,
  });
}

test("accountManualDeposits keeps the same tokenId on two position managers as two deposits", () => {
  const rows = accountManualDeposits({
    events: [
      positionEvent("legacy-open", legacyPositionManager),
      positionEvent("aero-open", aeroPositionManager, { sequenceIndex: 1 }),
    ],
  });

  assert.deepEqual(rows.map((row) => row.depositId), [
    `8453:${legacyPositionManager}:123`,
    `8453:${aeroPositionManager}:123`,
  ]);
  assert.deepEqual(rows.map((row) => row.capitalInUsd), ["100", "100"]);
});

test("accountManualDeposits never joins the same tokenId across chains", () => {
  const rows = accountManualDeposits({
    events: [
      positionEvent("base-open", legacyPositionManager),
      positionEvent("other-chain-open", legacyPositionManager, { chainId: 10, sequenceIndex: 1 }),
    ],
  });

  assert.deepEqual(rows.map((row) => row.depositId), [
    `8453:${legacyPositionManager}:123`,
    `10:${legacyPositionManager}:123`,
  ]);
});

test("accountManualDeposits joins an unknown position manager to the only known deposit regardless of order", () => {
  const rows = accountManualDeposits({
    events: [
      positionEvent("claim", gaugeAddress, { eventType: "manual_gauge_reward_claim", metadataJson: { positionManagerAddress: gaugeAddress, tokenId: "123" } }),
      positionEvent("open", legacyPositionManager, { sequenceIndex: 1 }),
    ],
  });

  assert.equal(rows.length, 1);
  assert.equal(rows[0]?.depositId, `8453:${legacyPositionManager}:123`);
  assert.equal(rows[0]?.lifecycle.length, 2);
});

test("accountManualDeposits leaves an unknown position manager unresolved when the tokenId is ambiguous", () => {
  const rows = accountManualDeposits({
    events: [
      positionEvent("legacy-open", legacyPositionManager),
      positionEvent("aero-open", aeroPositionManager, { sequenceIndex: 1 }),
      positionEvent("close", gaugeAddress, {
        sequenceIndex: 2,
        eventType: "manual_position_withdraw",
        metadataJson: { tokenId: "123", valueUsd: "80" },
      }),
    ],
  });

  assert.equal(rows.length, 2);
  for (const row of rows) {
    assert.equal(row.status, "open");
    assert.equal(row.capitalOutUsd, "0");
    assert.equal(row.lifecycle.length, 1);
    assert.equal(row.coverageStatus, "partial");
    assert.deepEqual(row.reasonCodes, ["ambiguous_position_manager_token_id"]);
  }
});

test("an open deposit is worth all the capital still in it, not only its first add", () => {
  const base = { chainId: 8453, walletAddress: "0x0000000000000000000000000000000000000001", eventFamily: "deposit", coverageStatus: "full", confidence: "high", reasonCodes: [] };
  const add = (id: string, day: string, valueUsd: string) => ({
    ...base, id, eventType: "manual_position_increase", occurredAt: new Date(`2026-01-${day}T00:00:00.000Z`),
    txHash: `0x${id}`, sequenceIndex: Number(day), metadataJson: { depositId: "deposit-1", valueUsd },
  });

  const [deposit] = accountManualDeposits({ events: [add("a", "01", "100"), add("b", "02", "40")] as never, links: [] });

  assert.equal(deposit?.status, "open");
  assert.equal(Number(deposit?.currentOrCloseValueUsd), 140);
});
