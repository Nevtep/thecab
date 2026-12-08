import assert from "node:assert/strict";
import test from "node:test";

import { accountStrategies } from "./index";
import type { EngineV2DomainEventLike, EngineV2EntityLinkLike } from "./index";

const walletAddress = "0x0000000000000000000000000000000000000001";

function strategyEvent(overrides: Partial<EngineV2DomainEventLike>): EngineV2DomainEventLike {
  return {
    id: "strategy-event",
    chainId: 8453,
    walletAddress,
    eventType: "strategy_deposit",
    eventFamily: "strategy",
    occurredAt: new Date("2026-01-01T00:00:00.000Z"),
    txHash: "0xstrat",
    sequenceIndex: 0,
    coverageStatus: "full",
    confidence: "high",
    reasonCodes: [],
    metadataJson: { sharesRaw: "10", valueUsd: "100" },
    ...overrides,
  };
}

test("accountStrategies tracks share-level lifecycle and rewards without manual deposit ownership", () => {
  const links: EngineV2EntityLinkLike[] = [
    { domainEventId: "strategy-event", entityType: "strategy_exposure", entityId: "exposure-1" },
    { domainEventId: "strategy-event", entityType: "pool", entityId: "pool-1" },
  ];
  const rows = accountStrategies({
    links,
    events: [
      strategyEvent({ id: "strategy-event" }),
      strategyEvent({ id: "reward-event", eventType: "strategy_reward_claim", sequenceIndex: 1, metadataJson: { strategyExposureId: "exposure-1", valueUsd: "11" } }),
      strategyEvent({ id: "withdraw-event", eventType: "strategy_withdraw", sequenceIndex: 2, metadataJson: { strategyExposureId: "exposure-1", sharesRaw: "4", valueUsd: "40" } }),
    ],
  });

  assert.equal(rows.length, 1);
  assert.equal(rows[0]?.strategyExposureId, "exposure-1");
  assert.equal(rows[0]?.poolId, "pool-1");
  assert.equal(rows[0]?.currentSharesRaw, "6");
  assert.equal(rows[0]?.rewardsUsd, "11");
  assert.equal(rows[0]?.coverageStatus, "share_level");
});

const wrapper = "0xcd975e6a5f55137755487f0918b8ca74acce7925";

function shareMovement(direction: "in" | "out", amountRaw: string) {
  return { movements: [{ assetType: "erc20", direction, amountRaw, tokenAddress: wrapper, movementKind: "transfer" }] };
}

test("accountStrategies counts shares received by plain transfer, so a full redemption leaves zero", () => {
  const rows = accountStrategies({
    events: [
      strategyEvent({
        id: "received", eventType: "cash_in_token_transfer", eventFamily: "cashflow", txHash: "0xin",
        metadataJson: {}, evidenceJson: shareMovement("in", "30"),
      }),
      strategyEvent({
        id: "withdraw", eventType: "strategy_withdraw", sequenceIndex: 1, txHash: "0xout",
        metadataJson: { strategyExposureId: `8453:${wrapper}`, wrapperAddress: wrapper, sharesRaw: "30" },
        evidenceJson: shareMovement("out", "30"),
      }),
    ],
  });

  assert.equal(rows.length, 1);
  assert.equal(rows[0]?.sharesReceivedRaw, "30");
  assert.equal(rows[0]?.sharesRedeemedRaw, "30");
  assert.equal(rows[0]?.currentSharesRaw, "0");
  assert.equal(rows[0]?.depositedValueUsd, "0");
  assert.equal(rows[0]?.coverageStatus, "partial");
});

test("accountStrategies does not count the share movement twice when the deposit already carries the shares", () => {
  const metadataJson = { strategyExposureId: `8453:${wrapper}`, wrapperAddress: wrapper, sharesRaw: "10" };
  const rows = accountStrategies({
    events: [
      strategyEvent({ id: "deposit", txHash: "0xdep", metadataJson, evidenceJson: shareMovement("in", "10") }),
      strategyEvent({
        id: "sibling", eventType: "cash_in_token_transfer", eventFamily: "cashflow", txHash: "0xdep",
        metadataJson: {}, evidenceJson: shareMovement("in", "10"),
      }),
    ],
  });

  assert.equal(rows[0]?.currentSharesRaw, "10");
});
