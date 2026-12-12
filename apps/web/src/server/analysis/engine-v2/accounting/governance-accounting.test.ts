import assert from "node:assert/strict";
import test from "node:test";

import { accountGovernance } from "./index";
import type { EngineV2DomainEventLike } from "./index";

const walletAddress = "0x0000000000000000000000000000000000000001";

function govEvent(overrides: Partial<EngineV2DomainEventLike>): EngineV2DomainEventLike {
  return {
    id: "gov-event",
    chainId: 8453,
    walletAddress,
    eventType: "governance_create_lock",
    eventFamily: "governance",
    occurredAt: new Date("2026-01-01T00:00:00.000Z"),
    txHash: "0xgov",
    sequenceIndex: 0,
    coverageStatus: "full",
    confidence: "high",
    reasonCodes: [],
    metadataJson: {
      votingEscrowAddress: "0x00000000000000000000000000000000000000aa",
      lockTokenId: "110971",
      epochId: "1",
    },
    ...overrides,
  };
}

test("accountGovernance separates direct locks from managed links and tracks epochs", () => {
  const result = accountGovernance({
    events: [
      govEvent({}),
      govEvent({ id: "managed", eventType: "governance_deposit_managed", sequenceIndex: 1, metadataJson: { votingEscrowAddress: "0x00000000000000000000000000000000000000aa", lockTokenId: "113464", managedTokenId: "10298", managerAddress: "0x00000000000000000000000000000000000000bb", epochId: "2" } }),
    ],
  });

  assert.equal(result.locks.length, 2);
  assert.equal(result.locks.find((lock) => lock.tokenId === "113464")?.managedTokenId, "10298");
  assert.equal(result.managedLinks[0]?.userTokenId, "113464");
  assert.equal(result.epochs.length, 2);
});

test("accountGovernance derives observed epoch buckets when protocol epoch id is absent", () => {
  const result = accountGovernance({
    events: [
      govEvent({
        id: "vote-without-epoch",
        eventType: "governance_vote",
        occurredAt: new Date("2026-05-29T21:06:33.000Z"),
        metadataJson: {
          votingEscrowAddress: "0x00000000000000000000000000000000000000aa",
          lockTokenId: "110971",
        },
      }),
    ],
  });

  assert.equal(result.epochs.length, 1);
  assert.equal(result.epochs[0]?.epochId, "observed:2026-05-28");
  assert.equal(result.epochs[0]?.epochStartAt?.toISOString(), "2026-05-28T00:00:00.000Z");
  assert.equal(result.epochs[0]?.epochEndAt?.toISOString(), "2026-06-04T00:00:00.000Z");
  assert.deepEqual(result.epochs[0]?.reasonCodes, ["derivedEpochFromEventTimestamp"]);
  assert.equal(result.epochs[0]?.coverageStatus, "partial");
});

const VE_AERO = "0xebf418fe2512e7e6bd9b87a8f0f294acdc67e6b4";

test("receiving a lock NFT starts that lock's history", () => {
  const result = accountGovernance({
    events: [govEvent({
      eventType: "nft_received_by_transfer",
      eventFamily: "activity",
      metadataJson: {},
      evidenceJson: { movements: [{ assetType: "erc721", direction: "in", tokenAddress: VE_AERO, tokenId: "110971", amountRaw: "1" }] },
    })],
  });

  assert.equal(result.locks[0]?.lockKey, `8453:${VE_AERO}:110971`);
  assert.equal(result.events[0]?.eventType, "nft_received_by_transfer");
});

test("a merge closes the merged lock and a lock increase keeps its quantity", () => {
  const meta = (extra: Record<string, unknown>) => ({ votingEscrowAddress: VE_AERO, ...extra });
  const result = accountGovernance({
    events: [
      govEvent({ id: "a", eventType: "governance_lock_created", metadataJson: meta({ lockTokenId: "4", lockAmountRaw: "300" }) }),
      govEvent({ id: "b", eventType: "governance_lock_increase", metadataJson: meta({ lockTokenId: "9", lockAmountRaw: "20" }) }),
      govEvent({ id: "c", eventType: "governance_lock_merge", metadataJson: meta({ lockTokenId: "9", mergedLockTokenId: "4", mergedAmountRaw: "300" }) }),
    ],
  });

  assert.equal(result.locks.find((lock) => lock.tokenId === "4")?.status, "withdrawn");
  assert.deepEqual(result.events.map((event) => event.amountRaw), ["300", "20", "300"]);
});

test("receiving two locks in one transfer starts both histories", () => {
  const movement = (tokenId: string) => ({ assetType: "erc721", direction: "in", tokenAddress: VE_AERO, tokenId, amountRaw: "1" });
  const result = accountGovernance({
    events: [govEvent({ eventType: "nft_received_by_transfer", eventFamily: "activity", metadataJson: {}, evidenceJson: { movements: [movement("4"), movement("9")] } })],
  });

  assert.deepEqual(result.locks.map((lock) => lock.tokenId), ["4", "9"]);
  assert.equal(result.events.length, 2);
});

test("moving a stake to an Autopilot Relay is not a withdrawal", () => {
  // Shape of the real join 0xf29a981d…: sAERO #10137 deposited into a MaxiRelay for its shares.
  const meta = (extra: Record<string, unknown>) => ({ votingEscrowAddress: VE_AERO, lockTokenId: "10137", ...extra });
  const result = accountGovernance({
    events: [
      govEvent({ id: "created", eventType: "governance_lock_created", metadataJson: meta({ lockAmountRaw: "12742" }) }),
      govEvent({
        id: "join",
        eventType: "governance_relay_join",
        sequenceIndex: 1,
        metadataJson: meta({ relayAddress: "0xafa7ca53e0a63d94218728842ed286308435dd86", relaySourceTokenId: "10137", relayAmountRaw: "12742" }),
      }),
    ],
  });

  const lock = result.locks.find((item) => item.tokenId === "10137");
  assert.notEqual(lock?.status, "withdrawn");
  // The join moves no AERO out of the wallet: it carries no quantity change of its own.
  assert.deepEqual(result.events.map((event) => [event.eventType, event.amountRaw]), [
    ["governance_lock_created", "12742"],
    ["governance_relay_join", null],
  ]);
});
