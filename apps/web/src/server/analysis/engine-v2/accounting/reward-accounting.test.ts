import assert from "node:assert/strict";
import test from "node:test";

import { accountManualDeposits, accountRewards, runChronologicalAccounting } from "./index";
import type { EngineV2DepositProjection } from "./deposit-accounting";
import type { EngineV2DomainEventLike, EngineV2EntityLinkLike } from "./index";

const walletAddress = "0x0000000000000000000000000000000000000001";

function rewardEvent(overrides: Partial<EngineV2DomainEventLike>): EngineV2DomainEventLike {
  return {
    id: "reward-event",
    chainId: 8453,
    walletAddress,
    eventType: "governance_claimBribes",
    eventFamily: "governance",
    occurredAt: new Date("2026-01-01T00:00:00.000Z"),
    txHash: "0xreward",
    sequenceIndex: 0,
    coverageStatus: "full",
    confidence: "high",
    reasonCodes: [],
    metadataJson: { rewardId: "reward-1", rewardType: "governance_bribe", amountUsd: "12" },
    ...overrides,
  };
}

test("accountRewards counts each reward once and preserves unresolved/excluded contribution states", () => {
  const links: EngineV2EntityLinkLike[] = [
    { domainEventId: "reward-event", entityType: "governance_lock", entityId: "lock-1" },
    { domainEventId: "reward-event", entityType: "pool", entityId: "pool-1" },
  ];
  const rows = accountRewards({
    links,
    events: [
      rewardEvent({ id: "reward-event" }),
      rewardEvent({ id: "duplicate-event" }),
      rewardEvent({ id: "rebase", eventType: "governance_rebase_claim", metadataJson: { rewardId: "rebase-1", rewardType: "rebase", amountUsd: "3" } }),
      rewardEvent({ id: "excluded", coverageStatus: "excluded", metadataJson: { rewardId: "excluded-1", rewardType: "airdrop", amountUsd: "99" } }),
    ],
  });

  assert.equal(rows.length, 3);
  assert.equal(rows.find((row) => row.rewardId === "reward-1")?.poolContribution, "contributes");
  assert.equal(rows.find((row) => row.rewardId === "rebase-1")?.affectsTotals, true);
  assert.equal(rows.find((row) => row.rewardId === "excluded-1")?.poolContribution, "excluded");
});

test("accountRewards resolves closed manual deposit claims from explicit tokenId", () => {
  const deposits: EngineV2DepositProjection[] = [{
    depositId: "8453:0x00000000000000000000000000000000000000aa:71251309",
    tokenId: "71251309",
    poolId: "pool-1",
    status: "closed",
    openedAt: new Date("2026-01-01T00:00:00.000Z"),
    closedAt: new Date("2026-01-10T00:00:00.000Z"),
    openedValueUsd: "100",
    currentOrCloseValueUsd: "120",
    capitalInUsd: "100",
    capitalOutUsd: "120",
    rewardsUsd: "0",
    lifecycle: [],
    coverageStatus: "full",
    confidence: "high",
    reasonCodes: [],
  }];

  const rows = accountRewards({
    deposits,
    events: [
      rewardEvent({
        id: "deposit-claim",
        eventType: "manual_gauge_reward_claim",
        eventFamily: "deposit",
        txHash: "0xc479d7b01c3b0b2ab620c42a47ce4e5850dbde60d93a3a98a6d16b522271bd93",
        metadataJson: {
          rewardId: "deposit-claim-1",
          rewardType: "manual_reward",
          amountUsd: "454.40",
          tokenId: "71251309",
        },
      }),
    ],
  });

  assert.equal(rows[0]?.ownerStatus, "manual_deposit");
  assert.equal(rows[0]?.linkedEntityId, deposits[0]?.depositId);
  assert.equal(rows[0]?.rewardType, "reward_claim");
  assert.equal(rows[0]?.poolId, deposits[0]?.poolId);
  assert.equal(rows[0]?.poolContribution, "contributes");
  assert.deepEqual(rows[0]?.reasonCodes ?? [], []);
});

test("accountRewards infers reward_claim when manual deposit metadata still says unknown", () => {
  const deposits: EngineV2DepositProjection[] = [{
    depositId: "8453:0x00000000000000000000000000000000000000aa:71251309",
    tokenId: "71251309",
    poolId: "pool-1",
    status: "closed",
    openedAt: new Date("2026-01-01T00:00:00.000Z"),
    closedAt: new Date("2026-01-10T00:00:00.000Z"),
    openedValueUsd: "100",
    currentOrCloseValueUsd: "120",
    capitalInUsd: "100",
    capitalOutUsd: "120",
    rewardsUsd: "0",
    lifecycle: [],
    coverageStatus: "full",
    confidence: "high",
    reasonCodes: [],
  }];

  const rows = accountRewards({
    deposits,
    events: [
      rewardEvent({
        id: "deposit-claim-unknown",
        eventType: "manual_gauge_reward_claim",
        eventFamily: "deposit",
        txHash: "0xa33e299ea21434b3bc7ec8b23f2480e29fda573dbc254eee48422bdec7c398d0",
        metadataJson: {
          rewardId: "deposit-claim-unknown-1",
          rewardType: "unknown",
          amountUsd: "454.40",
          tokenId: "71251309",
        },
      }),
    ],
  });

  assert.equal(rows[0]?.ownerStatus, "manual_deposit");
  assert.equal(rows[0]?.rewardType, "reward_claim");
  assert.equal(rows[0]?.poolId, "pool-1");
});

test("accountRewards resolves basic gauge claims to the active deposit episode for that pool", () => {
  const poolId = "8453:0xb2cc224c1c9fee385f8ad6a55b4d94e92359dc59";
  const deposits: EngineV2DepositProjection[] = [
    {
      depositId: "8453:basic_amm:0xb2cc224c1c9fee385f8ad6a55b4d94e92359dc59",
      tokenId: null,
      poolId,
      status: "closed",
      openedAt: new Date("2026-01-01T00:00:00.000Z"),
      closedAt: new Date("2026-01-10T00:00:00.000Z"),
      openedValueUsd: "100",
      currentOrCloseValueUsd: "120",
      capitalInUsd: "100",
      capitalOutUsd: "120",
      rewardsUsd: "0",
      lifecycle: [],
      coverageStatus: "full",
      confidence: "high",
      reasonCodes: [],
    },
    {
      depositId: "8453:basic_amm:0xb2cc224c1c9fee385f8ad6a55b4d94e92359dc59:2",
      tokenId: null,
      poolId,
      status: "open",
      openedAt: new Date("2026-01-20T00:00:00.000Z"),
      closedAt: null,
      openedValueUsd: "150",
      currentOrCloseValueUsd: "180",
      capitalInUsd: "150",
      capitalOutUsd: "0",
      rewardsUsd: "0",
      lifecycle: [],
      coverageStatus: "full",
      confidence: "high",
      reasonCodes: [],
    },
  ];

  const rows = accountRewards({
    deposits,
    gaugePoolIdByGaugeAddress: new Map([["0x00000000000000000000000000000000000000bb", poolId]]),
    events: [
      rewardEvent({
        id: "basic-gauge-claim",
        eventType: "manual_gauge_reward_claim",
        eventFamily: "deposit",
        occurredAt: new Date("2026-01-25T00:00:00.000Z"),
        metadataJson: {
          rewardId: "basic-gauge-claim-1",
          rewardType: "unknown",
          amountUsd: "5",
          claimContract: "0x00000000000000000000000000000000000000bb",
        },
      }),
    ],
  });

  assert.equal(rows[0]?.ownerStatus, "manual_deposit");
  assert.equal(rows[0]?.linkedEntityId, "8453:basic_amm:0xb2cc224c1c9fee385f8ad6a55b4d94e92359dc59:2");
  assert.equal(rows[0]?.poolId, poolId);
  assert.equal(rows[0]?.rewardType, "reward_claim");
});

test("accountRewards resolves basic gauge claims to the latest closed basic episode after removeLiquidity", () => {
  const poolId = "8453:0xcdac0d6c6c59727a65f871236188350531885c43";
  const closedDepositId = "8453:basic_amm:0xcdac0d6c6c59727a65f871236188350531885c43";
  const deposits: EngineV2DepositProjection[] = [{
    depositId: closedDepositId,
    tokenId: null,
    poolId,
    status: "closed",
    openedAt: new Date("2026-02-22T21:12:53.000Z"),
    closedAt: new Date("2026-03-05T16:51:01.000Z"),
    openedValueUsd: "100",
    currentOrCloseValueUsd: "95",
    capitalInUsd: "100",
    capitalOutUsd: "95",
    rewardsUsd: "0",
    lifecycle: [],
    coverageStatus: "full",
    confidence: "high",
    reasonCodes: [],
  }];

  const rows = accountRewards({
    deposits,
    gaugePoolIdByGaugeAddress: new Map([["0x519bbd1dd8c6a94c46080e24f316c14ee758c025", poolId]]),
    events: [
      rewardEvent({
        id: "basic-gauge-claim-post-close",
        eventType: "manual_gauge_reward_claim",
        eventFamily: "deposit",
        occurredAt: new Date("2026-03-05T16:52:35.000Z"),
        txHash: "0xbf1129574cc93a84c213991aada4dacf7672e9b08cfe1fbfc51d9cf7fc7b9a3a",
        metadataJson: {
          rewardId: "basic-gauge-claim-post-close-1",
          rewardType: "unknown",
          claimContract: "0x519bbd1dd8c6a94c46080e24f316c14ee758c025",
        },
      }),
    ],
  });

  assert.equal(rows[0]?.ownerStatus, "manual_deposit");
  assert.equal(rows[0]?.linkedEntityId, closedDepositId);
  assert.equal(rows[0]?.poolId, poolId);
  assert.equal(rows[0]?.rewardType, "reward_claim");
  assert.deepEqual(rows[0]?.reasonCodes ?? [], []);
});

test("accountRewards expands basic pool claimFees into one fee item per inbound token and resolves the closed episode", () => {
  const poolAddress = "0xcdac0d6c6c59727a65f871236188350531885c43";
  const poolId = `8453:${poolAddress}`;
  const closedDepositId = `8453:basic_amm:${poolAddress}`;
  const deposits: EngineV2DepositProjection[] = [{
    depositId: closedDepositId,
    tokenId: null,
    poolId,
    status: "closed",
    openedAt: new Date("2026-02-22T21:12:53.000Z"),
    closedAt: new Date("2026-03-05T16:51:01.000Z"),
    openedValueUsd: "100",
    currentOrCloseValueUsd: "95",
    capitalInUsd: "100",
    capitalOutUsd: "95",
    rewardsUsd: "0",
    lifecycle: [],
    coverageStatus: "full",
    confidence: "high",
    reasonCodes: [],
  }];

  const rows = accountRewards({
    deposits,
    events: [
      rewardEvent({
        id: "basic-pool-fee-claim",
        eventType: "manual_pool_fee_claim",
        eventFamily: "deposit",
        occurredAt: new Date("2026-03-05T16:51:49.000Z"),
        txHash: "0xd1e9dd394439266e57449cf8dbc22325000523f910ec6b61b24f645bf3799792",
        metadataJson: {
          rewardId: "basic-pool-fee-claim-1",
          rewardType: "fee_claim",
          claimContract: poolAddress,
        },
        evidenceJson: {
          movements: [
            {
              assetType: "erc20",
              direction: "in",
              tokenAddress: "0x4200000000000000000000000000000000000006",
              amountRaw: "10135986357961343",
              valueUsdAtEvent: "24.10",
            },
            {
              assetType: "erc20",
              direction: "in",
              tokenAddress: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
              amountRaw: "20953414",
              valueUsdAtEvent: "20.95",
            },
          ],
        },
      }),
    ],
  });

  assert.equal(rows.length, 2);
  assert.deepEqual(rows.map((row) => row.rewardId), [
    "basic-pool-fee-claim-1:0",
    "basic-pool-fee-claim-1:1",
  ]);
  assert.deepEqual(rows.map((row) => row.tokenAddress), [
    "0x4200000000000000000000000000000000000006",
    "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
  ]);
  assert.deepEqual(rows.map((row) => row.amountUsd), ["24.10", "20.95"]);
  assert.deepEqual(rows.map((row) => row.ownerStatus), ["manual_deposit", "manual_deposit"]);
  assert.deepEqual(rows.map((row) => row.linkedEntityId), [closedDepositId, closedDepositId]);
  assert.deepEqual(rows.map((row) => row.poolId), [poolId, poolId]);
  assert.deepEqual(rows.map((row) => row.rewardType), ["fee_claim", "fee_claim"]);
  assert.deepEqual(rows.map((row) => row.reasonCodes), [[], []]);
});

test("accountRewards normalizes manual fee claims away from governance_fee", () => {
  const rows = accountRewards({
    events: [
      rewardEvent({
        id: "manual-fee-claim",
        eventType: "manual_position_fee_claim",
        eventFamily: "deposit",
        metadataJson: {
          rewardId: "manual-fee-claim-1",
          rewardType: "governance_fee",
          amountUsd: "7",
          poolId: "pool-1",
        },
      }),
    ],
  });

  assert.equal(rows[0]?.ownerStatus, "unresolved");
  assert.equal(rows[0]?.rewardType, "fee_claim");
  assert.equal(rows[0]?.poolId, "pool-1");
  assert.equal(rows[0]?.poolContribution, "contributes");
  assert.deepEqual(rows[0]?.reasonCodes ?? [], ["missing_explicit_owner"]);
});

test("accountRewards keeps governance fee claims as governance_fee", () => {
  const rows = accountRewards({
    events: [
      rewardEvent({
        id: "governance-fee-claim",
        eventType: "governance_fee_claim",
        eventFamily: "governance",
        metadataJson: {
          rewardId: "governance-fee-claim-1",
          rewardType: "governance_fee",
          amountUsd: "9",
        },
      }),
    ],
  });

  assert.equal(rows[0]?.ownerStatus, "governance");
  assert.equal(rows[0]?.rewardType, "governance_fee");
  assert.deepEqual(rows[0]?.reasonCodes ?? [], ["missing_distributor_pool_link"]);
});

test("accountRewards resolves manual position fee claims from explicit tokenId", () => {
  const deposits: EngineV2DepositProjection[] = [{
    depositId: "8453:0x827922686190790b37229fd06084350e74485b72:56109602",
    tokenId: "56109602",
    poolId: "8453:0x4e962bb3889bf030368f56810a9c96b83cb3e778",
    status: "open",
    openedAt: new Date("2026-01-01T00:00:00.000Z"),
    closedAt: null,
    openedValueUsd: "100",
    currentOrCloseValueUsd: "120",
    capitalInUsd: "100",
    capitalOutUsd: "0",
    rewardsUsd: "0",
    lifecycle: [],
    coverageStatus: "full",
    confidence: "high",
    reasonCodes: [],
  }];

  const rows = accountRewards({
    deposits,
    events: [
      rewardEvent({
        id: "manual-position-fee-claim",
        eventType: "manual_position_fee_claim",
        eventFamily: "deposit",
        metadataJson: {
          rewardId: "manual-position-fee-claim-1",
          rewardType: "fee_claim",
          amountUsd: "3",
          tokenId: "56109602",
          poolId: "8453:0x4e962bb3889bf030368f56810a9c96b83cb3e778",
        },
      }),
    ],
  });

  assert.equal(rows[0]?.ownerStatus, "manual_deposit");
  assert.equal(rows[0]?.linkedEntityId, "8453:0x827922686190790b37229fd06084350e74485b72:56109602");
  assert.equal(rows[0]?.rewardType, "fee_claim");
  assert.equal(rows[0]?.poolContribution, "contributes");
});

const collisionLegacyManager = "0x827922686190790b37229fd06084350e74485b72";
const collisionAeroManager = "0x4857db576ee0e45f10525ec59527bfd10beec60b";

function collisionClaim(metadataJson: Record<string, unknown>) {
  return {
    id: "collision-claim",
    chainId: 8453,
    walletAddress: "0x0000000000000000000000000000000000000001",
    eventType: "manual_gauge_reward_claim",
    eventFamily: "deposit",
    occurredAt: new Date("2026-01-02T00:00:00.000Z"),
    txHash: "0xclaim",
    sequenceIndex: 1,
    coverageStatus: "full",
    confidence: "high",
    reasonCodes: [],
    metadataJson,
  };
}

function collisionDeposits(...positionManagers: string[]) {
  return accountManualDeposits({
    events: positionManagers.map((positionManagerAddress, index) => ({
      ...collisionClaim({ positionManagerAddress, tokenId: "123", poolId: `8453:pool-${index}` }),
      id: `open-${index}`,
      eventType: "manual_position_created",
      occurredAt: new Date("2026-01-01T00:00:00.000Z"),
      sequenceIndex: index,
    })),
  });
}

test("accountRewards resolves a colliding tokenId through the event position manager", () => {
  const deposits = collisionDeposits(collisionLegacyManager, collisionAeroManager);
  const rows = accountRewards({
    deposits,
    events: [collisionClaim({ positionManagerAddress: collisionLegacyManager, tokenId: "123" })],
  });

  assert.equal(rows[0]?.linkedEntityId, `8453:${collisionLegacyManager}:123`);
});

test("accountRewards leaves an ambiguous tokenId unresolved without a pool fallback", () => {
  const deposits = collisionDeposits(collisionLegacyManager, collisionAeroManager);
  const rows = accountRewards({
    deposits,
    events: [collisionClaim({ tokenId: "123", poolId: deposits[0]?.poolId })],
  });

  assert.equal(rows[0]?.ownerStatus, "unresolved");
  assert.equal(rows[0]?.linkedEntityId, null);
  assert.ok(rows[0]?.reasonCodes.includes("ambiguous_position_manager_token_id"));
});

test("accountRewards does not give a reward to the other position manager's deposit", () => {
  const deposits = collisionDeposits(collisionLegacyManager);
  const rows = accountRewards({
    deposits,
    events: [collisionClaim({ positionManagerAddress: collisionAeroManager, tokenId: "123", poolId: deposits[0]?.poolId })],
  });

  assert.equal(rows[0]?.ownerStatus, "unresolved");
  assert.equal(rows[0]?.linkedEntityId, null);
  assert.ok(rows[0]?.reasonCodes.includes("unknown_deposit_for_position_manager"));
});

test("accountRewards does not resolve a tokenId from another chain", () => {
  const rows = accountRewards({
    deposits: collisionDeposits(collisionLegacyManager),
    events: [{ ...collisionClaim({ tokenId: "123" }), chainId: 10 }],
  });

  assert.equal(rows[0]?.linkedEntityId, null);
});

const AERO_NPM = "0x4857db576ee0e45f10525ec59527bfd10beec60b";
const AERO_GAUGE = "0x14018f5afaeca44bb49d5036267d836723b57c91";

function aeroEvent(id: string, eventType: string, metadataJson: Record<string, unknown>) {
  return {
    id,
    chainId: 8453,
    walletAddress: "0x0000000000000000000000000000000000000001",
    eventType,
    eventFamily: "deposit",
    occurredAt: new Date("2026-11-01T00:00:00.000Z"),
    txHash: `0x${id}`,
    sequenceIndex: 0,
    coverageStatus: "full",
    confidence: "high",
    reasonCodes: [] as string[],
    metadataJson: { protocolVersion: "aero", ...metadataJson },
  };
}

const aeroClaim = aeroEvent("claim", "manual_gauge_reward_claim", {
  claimContract: AERO_GAUGE, claimTokenIds: ["7"], tokenAddress: "0xaero", amountRaw: "100",
});

test("an Aero gauge claim is owned by the deposit the wallet staked in that gauge", () => {
  const stake = aeroEvent("stake", "manual_gauge_stake", { gaugeAddress: AERO_GAUGE, tokenId: "7", depositId: `8453:${AERO_NPM}:7` });
  const [reward] = accountRewards({ events: [stake, aeroClaim] });

  assert.equal(reward!.ownerStatus, "manual_deposit");
  assert.equal(reward!.linkedEntityId, `8453:${AERO_NPM}:7`);
});

test("an Aero gauge claim without stake evidence is unresolved, never matched by pool and time", () => {
  const [reward] = accountRewards({
    events: [aeroClaim],
    gaugePoolIdByGaugeAddress: new Map([[AERO_GAUGE, "8453:0xpool"]]),
    deposits: [{
      depositId: `8453:${AERO_NPM}:7`, tokenId: "7", poolId: "8453:0xpool", status: "open",
      openedAt: new Date("2026-10-01T00:00:00.000Z"), closedAt: null, openedValueUsd: null, currentOrCloseValueUsd: null,
      capitalInUsd: "0", capitalOutUsd: "0", rewardsUsd: "0", lifecycle: [], coverageStatus: "full", confidence: "high", reasonCodes: [],
    }],
  });

  assert.equal(reward!.ownerStatus, "unresolved");
  assert.equal(reward!.linkedEntityId, null);
  assert.ok(reward!.reasonCodes.includes("missing_gauge_position_evidence"));
});

test("an event listing several reward items produces one reward per token", () => {
  const rewards = accountRewards({
    events: [aeroEvent("fees", "manual_position_fee_claim", {
      depositId: `8453:${AERO_NPM}:7`, rewardId: "0xfees:1",
      rewardItems: [{ tokenAddress: "0xa", amountRaw: "3" }, { tokenAddress: "0xb", amountRaw: "2" }],
    })],
  });

  assert.deepEqual(rewards.map((reward) => [reward.rewardId, reward.tokenAddress, reward.amountRaw]), [
    ["0xfees:1:0", "0xa", "3"], ["0xfees:1:1", "0xb", "2"],
  ]);
});

const stakedDeposit = [
  aeroEvent("created", "manual_position_created", {
    depositId: `8453:${AERO_NPM}:7`, tokenId: "7", positionManagerAddress: AERO_NPM, poolId: "8453:0xpool",
  }),
  aeroEvent("stake", "manual_gauge_stake", { gaugeAddress: AERO_GAUGE, tokenId: "7", depositId: `8453:${AERO_NPM}:7` }),
];

test("an Aero single-token claim without a historical price leaves its deposit and pool partial", () => {
  const { rewards, deposits, pools } = runChronologicalAccounting({ events: [...stakedDeposit, aeroClaim] });

  for (const row of [rewards[0]!, deposits[0]!, pools[0]!]) {
    assert.equal(row.coverageStatus, "partial");
    assert.ok(row.reasonCodes.includes("missing_historical_price"));
  }
});

test("a priced Aero single-token claim stays full", () => {
  const priced = { ...aeroClaim, metadataJson: { ...aeroClaim.metadataJson, amountUsd: "2" } };
  const { rewards, deposits, pools } = runChronologicalAccounting({ events: [...stakedDeposit, priced] });

  for (const row of [rewards[0]!, deposits[0]!, pools[0]!]) assert.equal(row.coverageStatus, "full");
});

test("an Aerodrome claim without a historical price is computed as before", () => {
  const legacy = { ...aeroClaim, metadataJson: { ...aeroClaim.metadataJson, protocolVersion: "aerodrome", depositId: `8453:${AERO_NPM}:7` } };
  const [reward] = accountRewards({ events: [legacy] });

  assert.equal(reward!.coverageStatus, "full");
  assert.equal(reward!.priceUnavailable, undefined);
});

test("an Aero basic pool fee claim read from movements is partial without a historical price", () => {
  const claim = {
    ...aeroEvent("fees", "manual_pool_fee_claim", { depositId: `8453:${AERO_NPM}:7`, poolId: "8453:0xpool" }),
    evidenceJson: { movements: [{ assetType: "erc20", direction: "in", tokenAddress: "0xa", amountRaw: "3" }] },
  };
  const [reward] = accountRewards({ events: [claim] });

  assert.equal(reward!.coverageStatus, "partial");
  assert.ok(reward!.reasonCodes.includes("missing_historical_price"));
});

test("a governance claim paying several transfers produces one reward per transfer", () => {
  const rewards = accountRewards({
    events: [rewardEvent({
      eventType: "governance_bribe_claim",
      metadataJson: { rewardId: "0xclaim:governance_bribe_claim", rewardType: "governance_bribe", tokenAddress: "0xusdc", amountRaw: "81", rewardItems: [
        { tokenAddress: "0xusdc", amountRaw: "81", valueUsdAtEvent: "0.0001" },
        { tokenAddress: "0xweth", amountRaw: "25", valueUsdAtEvent: "40" },
        { tokenAddress: "0xusdc", amountRaw: "56416491", valueUsdAtEvent: "56.41" },
      ] },
    })],
  });

  assert.deepEqual(rewards.map((reward) => [reward.tokenAddress, reward.amountRaw, reward.amountUsd]), [
    ["0xusdc", "81", "0.0001"], ["0xweth", "25", "40"], ["0xusdc", "56416491", "56.41"],
  ]);
  assert.equal(new Set(rewards.map((reward) => reward.rewardId)).size, 3);
});

test("accountRewards books the emissions a strategy exit pays, unless AERO may be pool principal", () => {
  const aero = "0x940181a94a35a4569e4529a3cdfb74e38fd98631";
  const weth = "0x4200000000000000000000000000000000000006";
  const usdc = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913";
  const inbound = (tokenAddress: string, valueUsdAtEvent: string) => (
    { assetType: "erc20", direction: "in", movementKind: "transfer", tokenAddress, amountRaw: "1000", valueUsdAtEvent }
  );
  const withdraw = (id: string, movements: unknown[]) => rewardEvent({
    id,
    txHash: `0x${id}`,
    eventType: "strategy_withdraw",
    eventFamily: "strategy",
    metadataJson: { strategyExposureId: "8453:0xwrapper", primaryPoolId: "pool-1", poolId: "pool-1", wrapperAddress: "0xwrapper" },
    evidenceJson: { movements },
  });

  const rows = accountRewards({
    events: [
      withdraw("pair-exit", [inbound(weth, "100"), inbound(usdc, "200"), inbound(aero, "37")]),
      // One non-AERO leg: the pool could hold AERO, so the AERO may be principal.
      withdraw("ambiguous-exit", [inbound(usdc, "200"), inbound(aero, "900")]),
    ],
  });

  assert.equal(rows.length, 1);
  assert.equal(rows[0]!.ownerStatus, "strategy");
  assert.equal(rows[0]!.linkedEntityId, "8453:0xwrapper");
  assert.equal(rows[0]!.rewardType, "strategy_reward");
  assert.equal(rows[0]!.poolId, "pool-1");
  assert.equal(rows[0]!.amountUsd, "37");
  assert.equal(rows[0]!.tokenAddress, aero);
  assert.equal(rows[0]!.affectsTotals, true);
});

test("a strategy claim without pool evidence counts in the pool of its strategy", () => {
  const accounting = runChronologicalAccounting({
    events: [
      rewardEvent({
        id: "strategy-in",
        txHash: "0xin",
        eventType: "strategy_deposit",
        eventFamily: "strategy",
        metadataJson: { strategyExposureId: "8453:0xwrapper", poolId: "pool-1", wrapperAddress: "0xwrapper" },
      }),
      rewardEvent({
        id: "strategy-claim",
        txHash: "0xclaim",
        eventType: "strategy_reward_claim",
        eventFamily: "strategy",
        occurredAt: new Date("2026-01-02T00:00:00.000Z"),
        metadataJson: { strategyExposureId: "8453:0xwrapper", amountUsd: "12" },
      }),
    ],
  });

  const reward = accounting.rewards.find((row) => row.txHash === "0xclaim")!;
  assert.equal(reward.poolId, "pool-1");
  assert.equal(reward.poolContribution, "contributes");
  assert.equal(Number(accounting.pools.find((pool) => pool.poolId === "pool-1")!.rewardValueUsd), 12);
});
