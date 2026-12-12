import assert from "node:assert/strict";
import test from "node:test";

import { runChronologicalAccounting } from "@/server/analysis/engine-v2/accounting";

import { latestVotedPools, materializeDepositRows, materializePoolRows, materializePortfolioRows, materializeResidualRows, materializeStrategyRows } from "./dataview-materializers";
import { materializeAllDataViewRows } from "./index";
import {
  collectMaterializationPoolIds,
  type EngineV2MaterializationContext,
} from "./load-materialization-context";

function buildContext(): EngineV2MaterializationContext {
  return {
    poolStateByPoolId: new Map([
      ["8453:0xpool", {
        poolId: "8453:0xpool",
        poolAddress: "0xpool",
        token0Address: "0x00000000000000000000000000000000000000aa",
        token1Address: "0x00000000000000000000000000000000000000bb",
        tickSpacing: 100,
        feeTierBps: null,
      }],
    ]),
    tokenMetadataByAddress: new Map([
      ["0x00000000000000000000000000000000000000aa", {
        tokenAddress: "0x00000000000000000000000000000000000000aa",
        symbol: "WETH",
        decimals: 18,
      }],
      ["0x00000000000000000000000000000000000000bb", {
        tokenAddress: "0x00000000000000000000000000000000000000bb",
        symbol: "USDC",
        decimals: 6,
      }],
      ["0x00000000000000000000000000000000000000dd", {
        tokenAddress: "0x00000000000000000000000000000000000000dd",
        symbol: "mweth-usdc",
        decimals: 18,
      }],
    ]),
    governanceLockByLockKey: new Map(),
    governanceLockByTokenId: new Map(),
    strategyStateByExposureId: new Map(),
    strategyStateByWrapperAddress: new Map(),
  };
}

test("collectMaterializationPoolIds includes strategy-only pool ids", () => {
  const accounting = runChronologicalAccounting({
    events: [
      {
        id: "strategy-open",
        chainId: 8453,
        walletAddress: "0x0000000000000000000000000000000000000001",
        eventType: "strategy_deposit",
        eventFamily: "strategy",
        occurredAt: new Date("2026-01-01T00:00:00.000Z"),
        txHash: "0x1",
        sequenceIndex: 0,
        coverageStatus: "full",
        confidence: "high",
        reasonCodes: [],
        metadataJson: {
          strategyExposureId: "strategy-1",
          poolId: "8453:0xpool",
          wrapperAddress: "0x00000000000000000000000000000000000000dd",
          valueUsd: "1250",
          sharesRaw: "1000",
        },
      },
    ],
    links: [],
  });

  assert.deepEqual(collectMaterializationPoolIds(accounting), ["8453:0xpool"]);
});

test("materializers prefer normalized pool labels and avoid raw pool ids", () => {
  const accounting = runChronologicalAccounting({
    events: [
      {
        id: "deposit-open",
        chainId: 8453,
        walletAddress: "0x0000000000000000000000000000000000000001",
        eventType: "manual_position_created",
        eventFamily: "deposit",
        occurredAt: new Date("2026-01-01T00:00:00.000Z"),
        txHash: "0xdep",
        sequenceIndex: 0,
        coverageStatus: "full",
        confidence: "high",
        reasonCodes: [],
        metadataJson: {
          depositId: "dep-1",
          tokenId: "71093441",
          poolId: "8453:0xpool",
          valueUsd: "2600",
        },
      },
      {
        id: "strategy-open",
        chainId: 8453,
        walletAddress: "0x0000000000000000000000000000000000000001",
        eventType: "strategy_deposit",
        eventFamily: "strategy",
        occurredAt: new Date("2026-01-02T00:00:00.000Z"),
        txHash: "0xstrat",
        sequenceIndex: 1,
        coverageStatus: "full",
        confidence: "high",
        reasonCodes: [],
        metadataJson: {
          strategyExposureId: "strategy-1",
          poolId: "8453:0xpool",
          wrapperAddress: "0x00000000000000000000000000000000000000dd",
          valueUsd: "1250",
          sharesRaw: "1000",
        },
      },
    ],
    links: [],
  });

  const context = buildContext();
  const [depositRow] = materializeDepositRows(accounting, context);
  const [strategyRow] = materializeStrategyRows(accounting, context);
  const unresolvedDepositRow = materializeDepositRows(accounting, {
    ...context,
    poolStateByPoolId: new Map(),
    tokenMetadataByAddress: new Map(),
  })[0];

  assert.equal((depositRow?.rowJson as { poolLabel?: string }).poolLabel, "WETH / USDC 100");
  assert.equal((depositRow?.rowJson as { positionLabel?: string }).positionLabel, "WETH / USDC 100 · CL #71093441");
  assert.equal((strategyRow?.rowJson as { poolLabel?: string | null }).poolLabel, "WETH / USDC 100");
  assert.equal((strategyRow?.rowJson as { strategyLabel?: string }).strategyLabel, "Mellow WETH / USDC 100");
  assert.equal((unresolvedDepositRow?.rowJson as { poolLabel?: string }).poolLabel, "Unresolved pool");
});

test("materializePoolRows applies same-pool rebalances as capital delta in history", () => {
  const poolId = "8453:0xpool";
  const token0 = "0x00000000000000000000000000000000000000aa";
  const token1 = "0x00000000000000000000000000000000000000bb";
  const baseEvent = {
    chainId: 8453,
    walletAddress: "0x0000000000000000000000000000000000000001",
    eventFamily: "deposit",
    coverageStatus: "full",
    confidence: "high",
    reasonCodes: [],
  };
  const accounting = runChronologicalAccounting({
    poolTokensByPoolId: new Map([[poolId, [token0, token1]]]),
    events: [
      {
        ...baseEvent,
        id: "initial-deposit",
        eventType: "manual_position_created",
        occurredAt: new Date("2026-01-01T00:00:00.000Z"),
        txHash: "0xinitial",
        sequenceIndex: 0,
        metadataJson: { depositId: "dep-1", tokenId: "1", poolId, valueUsd: "100" },
        evidenceJson: { movements: [{ direction: "out", tokenAddress: token0, amountRaw: "100", amountUsd: "100" }] },
      },
      {
        ...baseEvent,
        id: "withdraw-1",
        eventType: "manual_position_withdraw",
        occurredAt: new Date("2026-01-02T00:00:00.000Z"),
        txHash: "0xwithdraw",
        sequenceIndex: 1,
        metadataJson: { depositId: "dep-1", tokenId: "1", poolId, valueUsd: "100" },
        evidenceJson: { movements: [{ direction: "in", tokenAddress: token0, amountRaw: "100", amountUsd: "100" }] },
      },
      {
        ...baseEvent,
        id: "swap-1",
        eventType: "swap",
        eventFamily: "swap",
        occurredAt: new Date("2026-01-02T00:01:00.000Z"),
        txHash: "0xswap",
        sequenceIndex: 2,
        evidenceJson: {
          movements: [
            { direction: "out", tokenAddress: token0, amountRaw: "100", amountUsd: "100" },
            { direction: "in", tokenAddress: token1, amountRaw: "90", amountUsd: "90" },
          ],
        },
      },
      {
        ...baseEvent,
        id: "redeposit-1",
        eventType: "manual_position_created",
        occurredAt: new Date("2026-01-03T00:00:00.000Z"),
        txHash: "0xredeposit",
        sequenceIndex: 3,
        metadataJson: { depositId: "dep-2", tokenId: "2", poolId, valueUsd: "90" },
        evidenceJson: { movements: [{ direction: "out", tokenAddress: token1, amountRaw: "90", amountUsd: "90" }] },
      },
    ],
  });

  const [poolRow] = materializePoolRows(accounting, buildContext());
  const pool = poolRow?.rowJson as {
    history?: { points?: Array<{ dayUtc: string; deployedValueUsd: number; residualValueUsd: number; totalValueUsd: number; capitalOutUsd: number }> };
    timeline?: { items?: Array<{ eventType: string; metadataJson?: Record<string, unknown> }> };
  };

  // Between the withdrawal and the redeposit the value is idle in the pool, not gone.
  assert.deepEqual(
    pool.history?.points?.map((point) => [point.dayUtc, point.deployedValueUsd, point.residualValueUsd, point.totalValueUsd, point.capitalOutUsd]),
    [
      ["2026-01-01", 100, 0, 100, 0],
      ["2026-01-02", 0, 90, 90, 0],
      ["2026-01-03", 90, 0, 90, 10],
    ],
  );
  assert.ok(pool.timeline?.items?.some((item) => item.eventType === "rebalance_same_pool"));
});

test("materializePoolRows keeps the part of a rebalanced flow that was not reused", () => {
  const poolId = "8453:0xpool";
  const token0 = "0x00000000000000000000000000000000000000aa";
  const token1 = "0x00000000000000000000000000000000000000bb";
  const baseEvent = {
    chainId: 8453,
    walletAddress: "0x0000000000000000000000000000000000000001",
    eventFamily: "deposit",
    coverageStatus: "full",
    confidence: "high",
    reasonCodes: [],
  };
  const accounting = runChronologicalAccounting({
    poolTokensByPoolId: new Map([[poolId, [token0, token1]]]),
    events: [
      {
        ...baseEvent,
        id: "initial-deposit",
        eventType: "manual_position_created",
        occurredAt: new Date("2026-01-01T00:00:00.000Z"),
        txHash: "0xinitial",
        sequenceIndex: 0,
        metadataJson: { depositId: "dep-1", tokenId: "1", poolId, valueUsd: "100" },
        evidenceJson: { movements: [{ direction: "out", tokenAddress: token0, amountRaw: "100", amountUsd: "100" }] },
      },
      {
        ...baseEvent,
        id: "withdraw-1",
        eventType: "manual_position_withdraw",
        occurredAt: new Date("2026-01-02T00:00:00.000Z"),
        txHash: "0xwithdraw",
        sequenceIndex: 1,
        metadataJson: { depositId: "dep-1", tokenId: "1", poolId, valueUsd: "100" },
        evidenceJson: { movements: [{ direction: "in", tokenAddress: token0, amountRaw: "100", amountUsd: "100" }] },
      },
      {
        ...baseEvent,
        id: "swap-1",
        eventType: "swap",
        eventFamily: "swap",
        occurredAt: new Date("2026-01-02T00:01:00.000Z"),
        txHash: "0xswap",
        sequenceIndex: 2,
        evidenceJson: {
          movements: [
            { direction: "out", tokenAddress: token0, amountRaw: "100", amountUsd: "100" },
            { direction: "in", tokenAddress: token1, amountRaw: "90", amountUsd: "90" },
          ],
        },
      },
      {
        ...baseEvent,
        id: "redeposit-1",
        eventType: "manual_position_created",
        occurredAt: new Date("2026-01-03T00:00:00.000Z"),
        txHash: "0xredeposit",
        sequenceIndex: 3,
        metadataJson: { depositId: "dep-2", tokenId: "2", poolId, valueUsd: "140" },
        evidenceJson: { movements: [{ direction: "out", tokenAddress: token1, amountRaw: "90", amountUsd: "90" }] },
      },
    ],
  });

  const [poolRow] = materializePoolRows(accounting, buildContext());
  const pool = poolRow?.rowJson as {
    history?: { points?: Array<{ dayUtc: string; deployedValueUsd: number; residualValueUsd: number; totalValueUsd: number; capitalOutUsd: number }> };
    timeline?: { items?: Array<{ eventType: string; metadataJson?: Record<string, unknown> }> };
  };

  // Between the withdrawal and the redeposit the value is idle in the pool, not gone.
  assert.deepEqual(
    pool.history?.points?.map((point) => [point.dayUtc, point.deployedValueUsd, point.residualValueUsd, point.totalValueUsd, point.capitalOutUsd]),
    [
      ["2026-01-01", 100, 0, 100, 0],
      ["2026-01-02", 0, 90, 90, 0],
      ["2026-01-03", 140, 0, 140, 10],
    ],
  );
  // 90 came from the idle balance; the other 50 is new capital.
  assert.equal((pool.history?.points?.at(-1) as { capitalInUsd?: number }).capitalInUsd, 50);
});

test("materializeResidualRows keeps same withdrawal token lots unique by source event", () => {
  const accounting = {
    events: [{
      chainId: 8453,
      walletAddress: "0x0000000000000000000000000000000000000001",
    }],
    residualInventory: [
      {
        tokenAddress: "0x00000000000000000000000000000000000000aa",
        amountRaw: "100",
        poolId: "8453:0xpool",
        sourceWithdrawalId: "withdrawal-1",
        sourceEventId: "event-1",
        consumedByEventIds: [],
        valueUsdAtEvent: "1",
        coverageStatus: "full",
        confidence: "high",
        reasonCodes: [],
      },
      {
        tokenAddress: "0x00000000000000000000000000000000000000aa",
        amountRaw: "200",
        poolId: "8453:0xpool",
        sourceWithdrawalId: "withdrawal-1",
        sourceEventId: "event-2",
        consumedByEventIds: [],
        valueUsdAtEvent: "2",
        coverageStatus: "full",
        confidence: "high",
        reasonCodes: [],
      },
    ],
  } as unknown as Parameters<typeof materializeResidualRows>[0];

  const rowKeys = materializeResidualRows(accounting, buildContext()).map((row) => row.rowKey);

  assert.equal(new Set(rowKeys).size, 2);
  assert.ok(rowKeys.every((rowKey) => rowKey.includes("withdrawal-1")));
  assert.ok(rowKeys.some((rowKey) => rowKey.includes("event-1")));
  assert.ok(rowKeys.some((rowKey) => rowKey.includes("event-2")));
});

test("materializeResidualRows aggregates exact same source token balance identity", () => {
  const accounting = {
    events: [{
      chainId: 8453,
      walletAddress: "0x0000000000000000000000000000000000000001",
    }],
    residualInventory: [
      {
        tokenAddress: "0x00000000000000000000000000000000000000aa",
        amountRaw: "100",
        poolId: "8453:0xpool",
        sourceWithdrawalId: "withdrawal-1",
        sourceEventId: "event-1",
        consumedByEventIds: ["consume-1"],
        valueUsdAtEvent: "1.5",
        coverageStatus: "full",
        confidence: "high",
        reasonCodes: ["first_reason"],
      },
      {
        tokenAddress: "0x00000000000000000000000000000000000000aa",
        amountRaw: "200",
        poolId: "8453:0xpool",
        sourceWithdrawalId: "withdrawal-1",
        sourceEventId: "event-1",
        consumedByEventIds: ["consume-2"],
        valueUsdAtEvent: "2.5",
        coverageStatus: "partial",
        confidence: "high",
        reasonCodes: ["second_reason"],
      },
    ],
  } as unknown as Parameters<typeof materializeResidualRows>[0];

  const [row] = materializeResidualRows(accounting, buildContext());
  const residual = row?.rowJson as {
    openAmountRaw?: string;
    openValueUsd?: string | null;
    consumedByEventIds?: string[];
    reasonCodes?: string[];
  };

  assert.equal(row?.coverageStatus, "partial");
  assert.equal(residual.openAmountRaw, "300");
  assert.equal(residual.openValueUsd, "4");
  assert.deepEqual(residual.consumedByEventIds, ["consume-1", "consume-2"]);
  assert.deepEqual(residual.reasonCodes, ["first_reason", "second_reason"]);
});

const walletAddress = "0x0000000000000000000000000000000000000001";

test("materializeDepositRows derives closed deposit APR from opened value, rewards, and invested days", () => {
  const depositId = "8453:0x00000000000000000000000000000000000000aa:1";
  const accounting = {
    events: [{
      id: "deposit-open",
      chainId: 8453,
      walletAddress,
      eventType: "manual_position_created",
      eventFamily: "deposit",
      occurredAt: new Date("2026-01-01T00:00:00.000Z"),
      txHash: "0xdeposit-open",
      sequenceIndex: 0,
      coverageStatus: "full",
      confidence: "high",
      reasonCodes: [],
      metadataJson: {},
      evidenceJson: {},
    }],
    deposits: [{
      depositId,
      tokenId: "1",
      poolId: "8453:0xpool",
      status: "closed",
      openedAt: new Date("2026-01-01T00:00:00.000Z"),
      closedAt: new Date("2026-01-11T00:00:00.000Z"),
      openedValueUsd: "1000",
      currentOrCloseValueUsd: "1000",
      capitalInUsd: "1000",
      capitalOutUsd: "1000",
      rewardsUsd: "100",
      lifecycle: [{
        eventId: "deposit-open",
        eventType: "manual_position_created",
        occurredAt: new Date("2026-01-01T00:00:00.000Z"),
        txHash: "0xdeposit-open",
        valueUsd: "1000",
        reasonCodes: [],
      }],
      coverageStatus: "full",
      confidence: "high",
      reasonCodes: [],
    }],
    rewards: [{
      rewardId: "reward-1",
      rewardType: "reward_claim",
      tokenAddress: null,
      amountRaw: null,
      amountUsd: "100",
      ownerStatus: "manual_deposit",
      linkedEntityId: depositId,
      poolId: "8453:0xpool",
      affectsTotals: true,
      poolContribution: "contributes",
      coverageStatus: "full",
      confidence: "high",
      reasonCodes: [],
      txHash: "0xreward",
      occurredAt: new Date("2026-01-05T00:00:00.000Z"),
    }],
    strategies: [],
    pools: [],
    residualInventory: [],
  } as unknown as Parameters<typeof materializeDepositRows>[0];

  const [row] = materializeDepositRows(accounting, buildContext());
  const deposit = row?.rowJson as Record<string, unknown>;

  assert.equal(deposit.totalRewardsUsd, 100);
  assert.equal(deposit.totalReturnPct, 0.1);
  assert.equal(deposit.investedDays, 10);
  assert.ok(Math.abs(Number(deposit.estimatedAnnualizedReturnPct) - 3.65) < 0.0000001);
});

test("materializeStrategyRows uses close value for closed strategies and annualizes rewards", () => {
  const strategyExposureId = "8453:0x00000000000000000000000000000000000000dd";
  const accounting = {
    events: [{
      id: "strategy-open",
      chainId: 8453,
      walletAddress,
      eventType: "strategy_deposit",
      eventFamily: "strategy",
      occurredAt: new Date("2026-01-01T00:00:00.000Z"),
      txHash: "0xstrategy-open",
      sequenceIndex: 0,
      coverageStatus: "full",
      confidence: "high",
      reasonCodes: [],
      metadataJson: {},
      evidenceJson: {},
    }],
    deposits: [],
    strategies: [{
      strategyExposureId,
      strategyId: strategyExposureId,
      wrapperAddress: "0x00000000000000000000000000000000000000dd",
      poolId: "8453:0xpool",
      currentSharesRaw: "0",
      sharesReceivedRaw: "100",
      sharesRedeemedRaw: "100",
      depositedValueUsd: "1000",
      withdrawnValueUsd: "900",
      lifecycle: [
        {
          eventId: "strategy-open",
          eventType: "strategy_deposit",
          occurredAt: new Date("2026-01-01T00:00:00.000Z"),
          txHash: "0xstrategy-open",
          valueUsd: "1000",
          reasonCodes: [],
        },
        {
          eventId: "strategy-close",
          eventType: "strategy_withdraw",
          occurredAt: new Date("2026-01-11T00:00:00.000Z"),
          txHash: "0xstrategy-close",
          valueUsd: "900",
          reasonCodes: [],
        },
      ],
      coverageStatus: "full",
      confidence: "high",
      reasonCodes: [],
    }],
    rewards: [{
      rewardId: "strategy-reward-1",
      rewardType: "strategy_reward",
      tokenAddress: "0x00000000000000000000000000000000000000aa",
      amountRaw: "120000000000000000000",
      amountUsd: "120",
      ownerStatus: "strategy",
      linkedEntityId: strategyExposureId,
      poolId: "8453:0xpool",
      affectsTotals: true,
      poolContribution: "contributes",
      coverageStatus: "full",
      confidence: "high",
      reasonCodes: [],
      txHash: "0xreward",
      occurredAt: new Date("2026-01-05T00:00:00.000Z"),
    }],
    pools: [],
    residualInventory: [],
  } as unknown as Parameters<typeof materializeStrategyRows>[0];

  const [row] = materializeStrategyRows(accounting, buildContext());
  const strategy = row?.rowJson as Record<string, unknown>;

  assert.equal(strategy.status, "closed");
  // B-12: claimed rewards and total return are different figures.
  assert.equal(strategy.totalRewardsUsd, 120);
  assert.equal(strategy.currentEstimatedValueUsd, 900);
  assert.equal(strategy.closeValueUsd, 900);
  assert.equal(strategy.displayValueUsd, 900);
  assert.equal(strategy.totalReturnUsd, -100);
  assert.equal(strategy.totalReturnPct, -0.1);
  assert.equal(strategy.investedDays, 10);
  assert.equal(strategy.estimatedAnnualizedReturnPct, 4.38);
});

test("materializeAllDataViewRows emits Activity, Deposits, Strategies, Pools, Rewards, and Governance rows", () => {
  const accounting = runChronologicalAccounting({
    events: [
      {
        id: "deposit-event",
        chainId: 8453,
        walletAddress,
        eventType: "manual_deposit_open",
        eventFamily: "deposit",
        occurredAt: new Date("2026-01-01T00:00:00.000Z"),
        txHash: "0xdep",
        sequenceIndex: 0,
        coverageStatus: "full",
        confidence: "high",
        reasonCodes: [],
        metadataJson: { positionManagerAddress: "0x00000000000000000000000000000000000000aa", tokenId: "1", valueUsd: "10" },
      },
      {
        id: "strategy-event",
        chainId: 8453,
        walletAddress,
        eventType: "strategy_deposit",
        eventFamily: "strategy",
        occurredAt: new Date("2026-01-02T00:00:00.000Z"),
        txHash: "0xstrat",
        sequenceIndex: 1,
        coverageStatus: "full",
        confidence: "high",
        reasonCodes: [],
        metadataJson: { strategyExposureId: "strat-1", sharesRaw: "1", valueUsd: "20" },
      },
      {
        id: "reward-event",
        chainId: 8453,
        walletAddress,
        eventType: "governance_claimFees",
        eventFamily: "governance",
        occurredAt: new Date("2026-01-03T00:00:00.000Z"),
        txHash: "0xreward",
        sequenceIndex: 2,
        coverageStatus: "partial",
        confidence: "medium",
        reasonCodes: ["missing_distributor_pool_link"],
        metadataJson: { rewardId: "reward-1", rewardType: "governance_fee", lockTokenId: "110971", amountUsd: "5" },
      },
    ],
    links: [
      { domainEventId: "deposit-event", entityType: "pool", entityId: "pool-1" },
      { domainEventId: "strategy-event", entityType: "strategy_exposure", entityId: "strat-1" },
      { domainEventId: "strategy-event", entityType: "pool", entityId: "pool-1" },
      { domainEventId: "reward-event", entityType: "governance_lock", entityId: "lock-1" },
    ],
  });

  const surfaces = new Set(materializeAllDataViewRows(accounting).map((row) => row.surface));
  assert.ok(surfaces.has("activity"));
  assert.ok(surfaces.has("deposits"));
  assert.ok(surfaces.has("strategies"));
  assert.ok(surfaces.has("pools"));
  assert.ok(surfaces.has("rewards"));
  assert.ok(surfaces.has("governance"));
});

test("materializeAllDataViewRows enriches deposit rows from pool snapshots and token metadata", () => {
  const poolId = "8453:0xb2cc224c1c9fee385f8ad6a55b4d94e92359dc59";
  const accounting = runChronologicalAccounting({
    events: [
      {
        id: "deposit-open",
        chainId: 8453,
        walletAddress,
        eventType: "manual_pool_deposit_router",
        eventFamily: "deposit",
        occurredAt: new Date("2026-01-01T00:00:00.000Z"),
        txHash: "0xdep-open",
        sequenceIndex: 0,
        coverageStatus: "full",
        confidence: "high",
        reasonCodes: [],
        metadataJson: {
          positionManagerAddress: "0x00000000000000000000000000000000000000aa",
          tokenId: "1",
          poolId,
          valueUsd: "10",
        },
        evidenceJson: {
          movements: [
            {
              assetType: "erc20",
              direction: "out",
              tokenAddress: "0x4200000000000000000000000000000000000006",
              amountRaw: "1000000000000000000",
            },
            {
              assetType: "erc20",
              direction: "out",
              tokenAddress: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
              amountRaw: "1000000",
            },
          ],
        },
      },
      {
        id: "deposit-stake",
        chainId: 8453,
        walletAddress,
        eventType: "manual_gauge_stake",
        eventFamily: "deposit",
        occurredAt: new Date("2026-01-02T00:00:00.000Z"),
        txHash: "0xdep-stake",
        sequenceIndex: 1,
        coverageStatus: "full",
        confidence: "high",
        reasonCodes: [],
        metadataJson: {
          positionManagerAddress: "0x00000000000000000000000000000000000000aa",
          tokenId: "1",
          poolId,
          rangeLowerTick: -266400,
          rangeUpperTick: -265900,
          rangeLowerPrice: "0.0269757447",
          rangeUpperPrice: "0.0283587498",
          isInRange: true,
          rangeQuoteTokenSymbol: "USDC",
          rangeDisplayFractionDigits: 4,
        },
        evidenceJson: {
          movements: [
            {
              assetType: "erc20",
              direction: "out",
              tokenAddress: poolId.split(":").at(-1),
              amountRaw: "123000",
            },
          ],
        },
      },
    ],
    links: [
      { domainEventId: "deposit-open", entityType: "deposit", entityId: "8453:0x00000000000000000000000000000000000000aa:1" },
      { domainEventId: "deposit-open", entityType: "pool", entityId: poolId },
      { domainEventId: "deposit-stake", entityType: "deposit", entityId: "8453:0x00000000000000000000000000000000000000aa:1" },
      { domainEventId: "deposit-stake", entityType: "pool", entityId: poolId },
    ],
  });

  const context: EngineV2MaterializationContext = {
    poolStateByPoolId: new Map([[poolId, {
      poolId,
      poolAddress: poolId.split(":").at(-1) ?? "",
      token0Address: "0x4200000000000000000000000000000000000006",
      token1Address: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
      tickSpacing: 100,
      feeTierBps: 100,
    }]]),
    tokenMetadataByAddress: new Map([
      ["0x4200000000000000000000000000000000000006", { tokenAddress: "0x4200000000000000000000000000000000000006", symbol: "WETH", decimals: 18 }],
      ["0x833589fcd6edb6e08f4c7c32d4f71b54bda02913", { tokenAddress: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913", symbol: "USDC", decimals: 6 }],
      [poolId.split(":").at(-1) ?? "", { tokenAddress: poolId.split(":").at(-1) ?? "", symbol: "AERO-LP", decimals: 18 }],
    ]),
    governanceLockByLockKey: new Map(),
    governanceLockByTokenId: new Map(),
    strategyStateByExposureId: new Map(),
    strategyStateByWrapperAddress: new Map(),
  };

  const depositRow = materializeAllDataViewRows(accounting, context).find((row) => row.surface === "deposits");
  const rowJson = depositRow?.rowJson as Record<string, unknown> | undefined;
  const lifecycle = Array.isArray(rowJson?.lifecycle) ? rowJson.lifecycle as Array<Record<string, unknown>> : [];
  const firstDelta = Array.isArray(lifecycle[0]?.signedTokenDeltas)
    ? lifecycle[0]?.signedTokenDeltas as Array<Record<string, unknown>>
    : [];

  assert.equal(rowJson?.poolLabel, "WETH / USDC 100");
  assert.equal(rowJson?.positionLabel, "WETH / USDC 100 · CL #1");
  assert.equal(rowJson?.poolKind, "cl");
  assert.equal(rowJson?.token0Symbol, "WETH");
  assert.equal(rowJson?.token1Symbol, "USDC");
  assert.equal(rowJson?.token0Address, "0x4200000000000000000000000000000000000006");
  assert.equal(rowJson?.token1Address, "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913");
  assert.equal(rowJson?.feeTierBps, 100);
  assert.equal(rowJson?.tickLower, -266400);
  assert.equal(rowJson?.tickUpper, -265900);
  assert.equal(rowJson?.rangeLowerPrice, 0.0269757447);
  assert.equal(rowJson?.rangeUpperPrice, 0.0283587498);
  assert.equal(rowJson?.isInRange, true);
  assert.equal(lifecycle[0]?.eventType, "mint_position");
  assert.equal(lifecycle[1]?.eventType, "stake");
  assert.equal(firstDelta[0]?.symbol, "WETH");
  assert.equal(firstDelta[0]?.amountFormatted, "1");

  const poolRow = materializeAllDataViewRows(accounting, context).find((row) => row.surface === "pools");
  const poolRowJson = poolRow?.rowJson as Record<string, unknown> | undefined;
  const poolHistory = (poolRowJson?.history as { points: Array<Record<string, unknown>> }).points;
  const poolTimeline = (poolRowJson?.timeline as { items: Array<Record<string, unknown>> }).items;
  assert.equal(poolRowJson?.label, "WETH / USDC 100");
  assert.deepEqual(poolRowJson?.tokenSymbols, ["WETH", "USDC"]);
  assert.equal(poolRowJson?.feeTierLabel, "100");
  assert.equal(poolRowJson?.poolType, "cl");
  assert.equal(poolRowJson?.latestActivityAt, "2026-01-02T00:00:00.000Z");
  assert.equal((poolRowJson?.positions as { manualDeposits: Array<Record<string, unknown>> }).manualDeposits[0]?.depositId, "8453:0x00000000000000000000000000000000000000aa:1");
  assert.equal((poolRowJson?.positions as { manualDeposits: Array<Record<string, unknown>> }).manualDeposits[0]?.tickLower, -266400);
  assert.equal((poolRowJson?.positions as { manualDeposits: Array<Record<string, unknown>> }).manualDeposits[0]?.tickUpper, -265900);
  assert.equal((poolRowJson?.positions as { manualDeposits: Array<Record<string, unknown>> }).manualDeposits[0]?.rangeLowerPrice, 0.0269757447);
  assert.equal((poolRowJson?.positions as { manualDeposits: Array<Record<string, unknown>> }).manualDeposits[0]?.rangeUpperPrice, 0.0283587498);
  assert.equal((poolRowJson?.positions as { manualDeposits: Array<Record<string, unknown>> }).manualDeposits[0]?.isInRange, true);
  assert.equal(poolHistory[0]?.dayUtc, "2026-01-01");
  assert.equal(poolHistory[1]?.dayUtc, "2026-01-02");
  assert.equal(poolHistory[1]?.totalValueUsd, 10);
  assert.equal(poolTimeline[0]?.eventType, "stake");
  assert.equal(poolTimeline[1]?.eventType, "mint_position");
});

test("materializeAllDataViewRows labels basic volatile deposits without inventing tokenId", () => {
  const poolId = "8453:0xb2cc224c1c9fee385f8ad6a55b4d94e92359dc59";
  const poolAddress = poolId.split(":").at(-1) ?? "";
  const depositId = `8453:basic_amm:${poolAddress}`;
  const accounting = runChronologicalAccounting({
    events: [
      {
        id: "basic-open",
        chainId: 8453,
        walletAddress,
        eventType: "manual_pool_deposit_router",
        eventFamily: "deposit",
        occurredAt: new Date("2026-01-01T00:00:00.000Z"),
        txHash: "0xbasic-open",
        sequenceIndex: 0,
        coverageStatus: "full",
        confidence: "high",
        reasonCodes: [],
        metadataJson: {
          depositKind: "basic_amm",
          depositId,
          poolId,
          poolAddress,
          poolType: "volatile",
          valueUsd: "10",
        },
        evidenceJson: {
          movements: [
            {
              assetType: "erc20",
              direction: "out",
              tokenAddress: "0x4200000000000000000000000000000000000006",
              amountRaw: "1000000000000000000",
            },
            {
              assetType: "erc20",
              direction: "out",
              tokenAddress: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
              amountRaw: "7000000000",
            },
          ],
        },
      },
      {
        id: "basic-close",
        chainId: 8453,
        walletAddress,
        eventType: "manual_pool_withdraw_router",
        eventFamily: "deposit",
        occurredAt: new Date("2026-01-02T00:00:00.000Z"),
        txHash: "0xbasic-close",
        sequenceIndex: 1,
        coverageStatus: "full",
        confidence: "high",
        reasonCodes: [],
        metadataJson: {
          depositKind: "basic_amm",
          depositId,
          poolId,
          poolAddress,
          poolType: "volatile",
          valueUsd: "8",
        },
        evidenceJson: {
          movements: [
            {
              assetType: "erc20",
              direction: "in",
              tokenAddress: "0x4200000000000000000000000000000000000006",
              amountRaw: "900000000000000000",
            },
          ],
        },
      },
    ],
    links: [
      { domainEventId: "basic-open", entityType: "deposit", entityId: depositId },
      { domainEventId: "basic-open", entityType: "pool", entityId: poolId },
      { domainEventId: "basic-close", entityType: "deposit", entityId: depositId },
      { domainEventId: "basic-close", entityType: "pool", entityId: poolId },
    ],
  });

  const context: EngineV2MaterializationContext = {
    poolStateByPoolId: new Map([[poolId, {
      poolId,
      poolAddress,
      token0Address: "0x4200000000000000000000000000000000000006",
      token1Address: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
      tickSpacing: null,
      feeTierBps: null,
      poolType: "volatile",
    }]]),
    tokenMetadataByAddress: new Map([
      ["0x4200000000000000000000000000000000000006", { tokenAddress: "0x4200000000000000000000000000000000000006", symbol: "WETH", decimals: 18 }],
      ["0x833589fcd6edb6e08f4c7c32d4f71b54bda02913", { tokenAddress: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913", symbol: "USDC", decimals: 6 }],
      [poolAddress, { tokenAddress: poolAddress, symbol: "vAMM-WETH/USDC", decimals: 18 }],
    ]),
    governanceLockByLockKey: new Map(),
    governanceLockByTokenId: new Map(),
    strategyStateByExposureId: new Map(),
    strategyStateByWrapperAddress: new Map(),
  };

  const rows = materializeAllDataViewRows(accounting, context);
  const depositRow = rows.find((row) => row.surface === "deposits");
  const poolRow = rows.find((row) => row.surface === "pools");
  const depositJson = depositRow?.rowJson as Record<string, unknown> | undefined;
  const poolJson = poolRow?.rowJson as Record<string, unknown> | undefined;

  assert.equal(depositJson?.poolLabel, "WETH / USDC Volatile");
  assert.equal(depositJson?.positionLabel, "WETH / USDC Volatile");
  assert.equal(depositJson?.poolKind, "basic_volatile");
  assert.equal(depositJson?.tokenId, null);
  assert.equal(poolJson?.label, "WETH / USDC Volatile");
  assert.equal(poolJson?.poolType, "volatile");
});

test("materializeAllDataViewRows enriches strategy rows from pool context and owned rewards", () => {
  const poolId = "8453:0xb2cc224c1c9fee385f8ad6a55b4d94e92359dc59";
  const wrapperAddress = "0xcd975e6a5f55137755487f0918b8ca74acce7925";
  const accounting = runChronologicalAccounting({
    events: [
      {
        id: "strategy-deposit",
        chainId: 8453,
        walletAddress,
        eventType: "strategy_deposit",
        eventFamily: "strategy",
        occurredAt: new Date("2026-01-01T00:00:00.000Z"),
        txHash: "0xstrategy-deposit",
        sequenceIndex: 0,
        coverageStatus: "full",
        confidence: "high",
        reasonCodes: [],
        metadataJson: {
          strategyExposureId: `8453:${wrapperAddress}`,
          wrapperAddress,
          poolId,
          shareDeltaRaw: "1000000000000000000",
          valueUsd: "100",
        },
        evidenceJson: {
          movements: [{
            assetType: "erc20",
            direction: "out",
            tokenAddress: "0x4200000000000000000000000000000000000006",
            amountRaw: "1000000000000000000",
          }],
        },
      },
      {
        id: "strategy-reward",
        chainId: 8453,
        walletAddress,
        eventType: "strategy_reward_claim",
        eventFamily: "strategy",
        occurredAt: new Date("2026-01-02T00:00:00.000Z"),
        txHash: "0xstrategy-reward",
        sequenceIndex: 1,
        coverageStatus: "share_level",
        confidence: "high",
        reasonCodes: [],
        metadataJson: {
          strategyExposureId: `8453:${wrapperAddress}`,
          wrapperAddress,
          rewardId: "reward-1",
          rewardType: "strategy_reward",
          tokenAddress: "0x940181a94a35a4569e4529a3cdfb74e38fd98631",
          amountRaw: "2500000000000000000",
          amountUsd: "5",
        },
        evidenceJson: {
          movements: [{
            assetType: "erc20",
            direction: "in",
            tokenAddress: "0x940181a94a35a4569e4529a3cdfb74e38fd98631",
            amountRaw: "2500000000000000000",
          }],
        },
      },
    ],
    links: [
      { domainEventId: "strategy-deposit", entityType: "strategy_exposure", entityId: `8453:${wrapperAddress}` },
      { domainEventId: "strategy-deposit", entityType: "pool", entityId: poolId },
      { domainEventId: "strategy-reward", entityType: "strategy_exposure", entityId: `8453:${wrapperAddress}` },
    ],
  });

  const context: EngineV2MaterializationContext = {
    poolStateByPoolId: new Map([[poolId, {
      poolId,
      poolAddress: poolId.split(":").at(-1) ?? "",
      token0Address: "0x4200000000000000000000000000000000000006",
      token1Address: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
      tickSpacing: 100,
      feeTierBps: 100,
    }]]),
    tokenMetadataByAddress: new Map([
      [wrapperAddress, { tokenAddress: wrapperAddress, symbol: "MVS:WETH-USDC-100", decimals: 18 }],
      ["0x4200000000000000000000000000000000000006", { tokenAddress: "0x4200000000000000000000000000000000000006", symbol: "WETH", decimals: 18 }],
      ["0x833589fcd6edb6e08f4c7c32d4f71b54bda02913", { tokenAddress: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913", symbol: "USDC", decimals: 6 }],
      ["0x940181a94a35a4569e4529a3cdfb74e38fd98631", { tokenAddress: "0x940181a94a35a4569e4529a3cdfb74e38fd98631", symbol: "AERO", decimals: 18 }],
    ]),
    governanceLockByLockKey: new Map(),
    governanceLockByTokenId: new Map(),
    strategyStateByExposureId: new Map([[
      `8453:${wrapperAddress}`,
      {
        strategyExposureId: `8453:${wrapperAddress}`,
        wrapperAddress,
        underlyingPoolAddress: poolId.split(":").at(-1) ?? null,
        currentSharesRaw: "1000000000000000000",
        currentEstimatedValueUsd: 135,
      },
    ]]),
    strategyStateByWrapperAddress: new Map(),
  };

  const strategyRow = materializeAllDataViewRows(accounting, context).find((row) => row.surface === "strategies");
  const rewardRow = materializeAllDataViewRows(accounting, context).find((row) => row.surface === "rewards");
  const rowJson = strategyRow?.rowJson as Record<string, unknown> | undefined;
  const rewardRowJson = rewardRow?.rowJson as Record<string, unknown> | undefined;
  const lifecycle = Array.isArray(rowJson?.lifecycle) ? rowJson.lifecycle as Array<Record<string, unknown>> : [];
  const rewards = Array.isArray(rowJson?.rewards) ? rowJson.rewards as Array<Record<string, unknown>> : [];
  const history = Array.isArray(rowJson?.history) ? rowJson.history as Array<Record<string, unknown>> : [];

  assert.equal(rowJson?.strategyLabel, "Mellow WETH / USDC 100");
  assert.equal(rowJson?.poolLabel, "WETH / USDC 100");
  assert.equal(rowJson?.shareSymbol, "MVS:WETH-USDC-100");
  assert.equal(rowJson?.currentEstimatedValueUsd, 135);
  // B-2: the pool counts what the shares are worth now, not what was paid for them.
  const b2Pool = materializeAllDataViewRows(accounting, context).find((row) => row.surface === "pools");
  assert.equal((b2Pool?.rowJson as Record<string, unknown> | undefined)?.currentStrategyValueUsd, 135);
  assert.notEqual(rowJson?.depositedValueUsd, 135);
  assert.equal(rowJson?.resolvedRewardCount, 1);
  assert.equal(rowJson?.unresolvedRewardCount, 0);
  assert.equal(lifecycle[1]?.eventType, "strategy_claim");
  assert.equal(rewards[0]?.tokenSymbol, "AERO");
  assert.equal(rewards[0]?.amountFormatted, "2.5");
  assert.equal(history[1]?.cumulativeRewardsUsd, 5);
  assert.equal((rewardRowJson?.token as Record<string, unknown>)?.symbol, "AERO");
  assert.equal((rewardRowJson?.poolContribution as Record<string, unknown>)?.status, "contributes");
  assert.equal((rewardRowJson?.poolContribution as Record<string, unknown>)?.poolLabel, "WETH / USDC 100");

  const poolRow = materializeAllDataViewRows(accounting, context).find((row) => row.surface === "pools");
  const poolRowJson = poolRow?.rowJson as Record<string, unknown> | undefined;
  const automatedStrategies = (poolRowJson?.positions as { automatedStrategies: Array<Record<string, unknown>> }).automatedStrategies;
  const poolHistory = (poolRowJson?.history as { points: Array<Record<string, unknown>> }).points;
  const poolTimeline = (poolRowJson?.timeline as { items: Array<Record<string, unknown>> }).items;
  assert.equal(automatedStrategies[0]?.strategyLabel, "Mellow WETH / USDC 100");
  assert.equal(automatedStrategies[0]?.valueUsd, 135);
  assert.equal(poolHistory[1]?.rewardValueUsd, 5);
  assert.equal(poolHistory[1]?.cumulativeRewardsUsd, 5);
  assert.equal(poolTimeline[0]?.eventType, "strategy_reward");
  assert.equal(poolTimeline[0]?.relatedStrategyId, `8453:${wrapperAddress}`);
});

test("materializeAllDataViewRows keeps closed manual deposits in pool detail positions", () => {
  const poolId = "8453:0xb2cc224c1c9fee385f8ad6a55b4d94e92359dc59";
  const depositId = "8453:0x00000000000000000000000000000000000000aa:71093441";
  const accounting = runChronologicalAccounting({
    events: [
      {
        id: "deposit-open",
        chainId: 8453,
        walletAddress,
        eventType: "manual_position_created",
        eventFamily: "deposit",
        occurredAt: new Date("2026-01-01T00:00:00.000Z"),
        txHash: "0xdeposit-open",
        sequenceIndex: 0,
        coverageStatus: "full",
        confidence: "high",
        reasonCodes: [],
        metadataJson: {
          depositId,
          tokenId: "71093441",
          poolId,
          valueUsd: "1200",
          rangeLowerTick: -210000,
          rangeUpperTick: -209000,
          rangeLowerPrice: "1.25",
          rangeUpperPrice: "1.5",
          isInRange: false,
        },
      },
      {
        id: "deposit-close",
        chainId: 8453,
        walletAddress,
        eventType: "manual_position_withdraw",
        eventFamily: "deposit",
        occurredAt: new Date("2026-01-02T00:00:00.000Z"),
        txHash: "0xdeposit-close",
        sequenceIndex: 1,
        coverageStatus: "full",
        confidence: "high",
        reasonCodes: [],
        metadataJson: {
          depositId,
          tokenId: "71093441",
          poolId,
          valueUsd: "800",
        },
      },
    ],
    links: [],
  });

  const context: EngineV2MaterializationContext = {
    poolStateByPoolId: new Map([[poolId, {
      poolId,
      poolAddress: poolId.split(":").at(-1) ?? "",
      token0Address: "0x4200000000000000000000000000000000000006",
      token1Address: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
      tickSpacing: 100,
      feeTierBps: 100,
    }]]),
    tokenMetadataByAddress: new Map([
      ["0x4200000000000000000000000000000000000006", { tokenAddress: "0x4200000000000000000000000000000000000006", symbol: "WETH", decimals: 18 }],
      ["0x833589fcd6edb6e08f4c7c32d4f71b54bda02913", { tokenAddress: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913", symbol: "USDC", decimals: 6 }],
    ]),
    governanceLockByLockKey: new Map(),
    governanceLockByTokenId: new Map(),
    strategyStateByExposureId: new Map(),
    strategyStateByWrapperAddress: new Map(),
  };

  const poolRow = materializeAllDataViewRows(accounting, context).find((row) => row.surface === "pools");
  const manualDeposits = ((poolRow?.rowJson as { positions?: { manualDeposits?: Array<Record<string, unknown>> } })?.positions?.manualDeposits) ?? [];

  assert.equal(manualDeposits.length, 1);
  assert.equal(manualDeposits[0]?.depositId, depositId);
  assert.equal(manualDeposits[0]?.status, "closed");
  assert.equal(manualDeposits[0]?.valueUsd, 800);
  assert.equal(manualDeposits[0]?.tickLower, -210000);
  assert.equal(manualDeposits[0]?.tickUpper, -209000);
  assert.equal(manualDeposits[0]?.rangeLowerPrice, 1.25);
  assert.equal(manualDeposits[0]?.rangeUpperPrice, 1.5);
  assert.equal(manualDeposits[0]?.isInRange, false);
});

test("materializeAllDataViewRows enriches governance rows from persisted lock metadata and explicit source evidence", () => {
  const poolId = "8453:0xb2cc224c1c9fee385f8ad6a55b4d94e92359dc59";
  const votingEscrowAddress = "0xebf418fe2512e7e6bd9b87a8f0f294acdc67e6b4";
  const accounting = runChronologicalAccounting({
    events: [
      {
        id: "gov-create",
        chainId: 8453,
        walletAddress,
        eventType: "governance_create_lock",
        eventFamily: "governance",
        occurredAt: new Date("2026-01-01T00:00:00.000Z"),
        txHash: "0xgov-create",
        sequenceIndex: 0,
        coverageStatus: "full",
        confidence: "high",
        reasonCodes: [],
        metadataJson: {
          lockTokenId: "170",
          tokenId: "170",
          votingEscrowAddress,
          amountRaw: "2203245000000000000000",
          lockEnd: "2027-01-01T00:00:00.000Z",
        },
        evidenceJson: {
          movements: [{
            assetType: "erc20",
            direction: "out",
            tokenAddress: "0x940181a94a35a4569e4529a3cdfb74e38fd98631",
            amountRaw: "2203245000000000000000",
            valueUsdAtEvent: "48264.31",
          }],
        },
      },
      {
        id: "gov-vote",
        chainId: 8453,
        walletAddress,
        eventType: "governance_vote",
        eventFamily: "governance",
        occurredAt: new Date("2026-01-02T00:00:00.000Z"),
        txHash: "0xgov-vote",
        sequenceIndex: 1,
        coverageStatus: "partial",
        confidence: "medium",
        reasonCodes: ["missingVoteWeight"],
        metadataJson: {
          lockTokenId: "170",
          tokenId: "170",
          votingEscrowAddress,
          epochId: "170",
          epochStartAt: "2026-01-02T00:00:00.000Z",
          epochEndAt: "2026-01-09T00:00:00.000Z",
          poolId,
          governanceClassification: {
            protocolSurface: "voter",
            evidenceBasis: [{ kind: "decodedVoterCall" }],
            reasonCodes: ["missingVoteWeight"],
          },
          sourceEvidenceRefs: [{ provider: "moralis", kind: "tx" }],
        },
        evidenceJson: {
          movements: [{
            assetType: "erc20",
            direction: "none",
            tokenAddress: "0x940181a94a35a4569e4529a3cdfb74e38fd98631",
            amountRaw: "0",
          }],
        },
      },
      {
        id: "gov-fee",
        chainId: 8453,
        walletAddress,
        eventType: "governance_fee_claim",
        eventFamily: "governance",
        occurredAt: new Date("2026-01-03T00:00:00.000Z"),
        txHash: "0xgov-fee",
        sequenceIndex: 2,
        coverageStatus: "full",
        confidence: "high",
        reasonCodes: [],
        metadataJson: {
          lockTokenId: "170",
          tokenId: "170",
          votingEscrowAddress,
          epochId: "170",
          poolId,
          rewardId: "reward-governance-1",
          rewardType: "governance_fee",
          tokenAddress: "0x940181a94a35a4569e4529a3cdfb74e38fd98631",
          amountRaw: "1000000000000000000",
          amountUsd: "2.5",
          sourceEvidenceRefs: [{ provider: "moralis", kind: "tx" }],
        },
        evidenceJson: {
          movements: [{
            assetType: "erc20",
            direction: "in",
            tokenAddress: "0x940181a94a35a4569e4529a3cdfb74e38fd98631",
            amountRaw: "1000000000000000000",
            valueUsdAtEvent: "2.5",
          }],
        },
      },
    ],
    links: [
      { domainEventId: "gov-create", entityType: "governance_lock", entityId: `8453:${votingEscrowAddress}:170` },
      { domainEventId: "gov-vote", entityType: "governance_lock", entityId: `8453:${votingEscrowAddress}:170` },
      { domainEventId: "gov-vote", entityType: "pool", entityId: poolId },
      { domainEventId: "gov-fee", entityType: "governance_lock", entityId: `8453:${votingEscrowAddress}:170` },
      { domainEventId: "gov-fee", entityType: "pool", entityId: poolId },
    ],
  });

  const context: EngineV2MaterializationContext = {
    poolStateByPoolId: new Map([[poolId, {
      poolId,
      poolAddress: poolId.split(":").at(-1) ?? "",
      token0Address: "0x4200000000000000000000000000000000000006",
      token1Address: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
      tickSpacing: 100,
      feeTierBps: 100,
    }]]),
    tokenMetadataByAddress: new Map([
      ["0x4200000000000000000000000000000000000006", { tokenAddress: "0x4200000000000000000000000000000000000006", symbol: "WETH", decimals: 18 }],
      ["0x833589fcd6edb6e08f4c7c32d4f71b54bda02913", { tokenAddress: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913", symbol: "USDC", decimals: 6 }],
      ["0x940181a94a35a4569e4529a3cdfb74e38fd98631", { tokenAddress: "0x940181a94a35a4569e4529a3cdfb74e38fd98631", symbol: "AERO", decimals: 18 }],
    ]),
    governanceLockByLockKey: new Map([[`8453:${votingEscrowAddress}:170`, {
      lockKey: `8453:${votingEscrowAddress}:170`,
      lockTokenId: "170",
      votingEscrowAddress,
      originTxHash: "0xgov-create",
      originKind: "create_lock",
      status: "unknown",
      coverageStatus: "full",
      confidence: "high",
      reasonCodes: [],
      metadataJson: {
        lockKey: `8453:${votingEscrowAddress}:170`,
        lockedAeroValueUsd: "48264.31",
        veAeroExposure: "1845.771",
      },
    }]]),
    governanceLockByTokenId: new Map([["170", {
      lockKey: `8453:${votingEscrowAddress}:170`,
      lockTokenId: "170",
      votingEscrowAddress,
      originTxHash: "0xgov-create",
      originKind: "create_lock",
      status: "unknown",
      coverageStatus: "full",
      confidence: "high",
      reasonCodes: [],
      metadataJson: {
        lockKey: `8453:${votingEscrowAddress}:170`,
        lockedAeroValueUsd: "48264.31",
        veAeroExposure: "1845.771",
      },
    }]]),
    strategyStateByExposureId: new Map(),
    strategyStateByWrapperAddress: new Map(),
  };

  const rows = materializeAllDataViewRows(accounting, context).filter((row) => row.surface === "governance");
  const lockRow = rows.find((row) => (row.rowJson as Record<string, unknown>)?.kind === "lock");
  const eventRow = rows.find((row) => {
    const rowJson = row.rowJson as Record<string, unknown>;
    const event = rowJson?.event as Record<string, unknown> | undefined;
    return rowJson?.kind === "event" && event?.txHash === "0xgov-vote";
  });
  const rewardRow = rows.find((row) => (row.rowJson as Record<string, unknown>)?.kind === "reward");
  const epochRow = rows.find((row) => (row.rowJson as Record<string, unknown>)?.kind === "epoch");
  const metricRow = rows.find((row) => (row.rowJson as Record<string, unknown>)?.kind === "metric");

  const lockPanel = (lockRow?.rowJson as { lockPanel: Record<string, unknown> }).lockPanel;
  const governanceEvent = (eventRow?.rowJson as { event: Record<string, unknown> }).event;
  const governanceReward = (rewardRow?.rowJson as { reward: Record<string, unknown> }).reward;
  const governanceEpoch = (epochRow?.rowJson as { epoch: Record<string, unknown> }).epoch;
  const metricSnapshot = (metricRow?.rowJson as { metricSnapshot: { summary: Record<string, unknown> } }).metricSnapshot;
  const eventMetadata = governanceEvent.metadata as Record<string, unknown>;

  assert.equal(lockPanel.lockedAeroAmount, "2203.245");
  assert.equal(lockPanel.lockedAeroValueUsd, "48264.31");
  assert.equal(lockPanel.veAeroExposure, "1845.771");
  assert.equal(lockPanel.lockKind, "direct");
  assert.equal(lockPanel.status, "active");
  assert.equal((lockPanel.lifecycle as Array<Record<string, unknown>>)[0]?.durationDeltaDays, 365);
  assert.equal(governanceEvent.protocolSurface, "voter");
  assert.equal(eventMetadata.poolLabel, "WETH / USDC 100");
  assert.equal((eventMetadata.tokenMovements as Array<Record<string, unknown>>)[0]?.tokenSymbol, "AERO");
  assert.equal(governanceReward.rewardType, "fee");
  assert.equal(((governanceReward.token as Record<string, unknown>).symbol), "AERO");
  assert.equal((((governanceReward.pool as Record<string, unknown>).label)), "WETH / USDC 100");
  assert.equal(governanceEpoch.epochStartAt, "2026-01-02T00:00:00.000Z");
  assert.equal(governanceEpoch.epochEndAt, "2026-01-09T00:00:00.000Z");
  assert.equal(metricSnapshot.summary.lockedAero, "2203.245");
  assert.equal(metricSnapshot.summary.veAeroExposure, "1845.771");
});

test("materializeAllDataViewRows preserves observed governance epoch buckets without explicit protocol epoch ids", () => {
  const votingEscrowAddress = "0x00000000000000000000000000000000000000aa";
  const lockKey = `8453:${votingEscrowAddress}:110971`;
  const accounting = runChronologicalAccounting({
    events: [
      {
        id: "gov-vote-without-epoch",
        chainId: 8453,
        walletAddress,
        eventType: "governance_vote",
        eventFamily: "governance",
        occurredAt: new Date("2026-05-29T21:06:33.000Z"),
        txHash: "0xgov-vote-without-epoch",
        sequenceIndex: 0,
        coverageStatus: "full",
        confidence: "high",
        reasonCodes: [],
        metadataJson: {
          lockTokenId: "110971",
          tokenId: "110971",
          votingEscrowAddress,
        },
      },
      {
        id: "gov-fee-without-epoch",
        chainId: 8453,
        walletAddress,
        eventType: "governance_fee_claim",
        eventFamily: "governance",
        occurredAt: new Date("2026-05-29T21:07:33.000Z"),
        txHash: "0xgov-fee-without-epoch",
        sequenceIndex: 1,
        coverageStatus: "partial",
        confidence: "medium",
        reasonCodes: ["missing_distributor_pool_link"],
        metadataJson: {
          lockTokenId: "110971",
          tokenId: "110971",
          votingEscrowAddress,
          rewardId: "governance-fee-without-epoch",
          rewardType: "governance_fee",
          tokenAddress: "0x00000000000000000000000000000000000000aa",
          amountRaw: "1000000000000000000",
          amountUsd: "2.5",
        },
      },
    ],
    links: [
      { domainEventId: "gov-vote-without-epoch", entityType: "governance_lock", entityId: lockKey },
      { domainEventId: "gov-fee-without-epoch", entityType: "governance_lock", entityId: lockKey },
    ],
  });

  const rows = materializeAllDataViewRows(accounting, buildContext()).filter((row) => row.surface === "governance");
  const eventRow = rows.find((row) => (row.rowJson as Record<string, unknown>)?.kind === "event");
  const rewardRow = rows.find((row) => (row.rowJson as Record<string, unknown>)?.kind === "reward");
  const epochRow = rows.find((row) => (row.rowJson as Record<string, unknown>)?.kind === "epoch");

  const governanceEvent = (eventRow?.rowJson as { event: { metadata: Record<string, unknown> } }).event;
  const governanceReward = (rewardRow?.rowJson as { reward: { context: Record<string, unknown>; epochId: string | null } }).reward;
  const governanceEpoch = (epochRow?.rowJson as { epoch: Record<string, unknown> }).epoch;

  assert.equal(governanceEvent.metadata.epochId, "observed:2026-05-28");
  assert.equal(governanceReward.epochId, "observed:2026-05-28");
  assert.deepEqual(governanceReward.context, {
    kind: "epoch",
    label: "Observed week 2026-05-28",
  });
  assert.equal(governanceEpoch.epochId, "observed:2026-05-28");
  assert.equal(governanceEpoch.epochLabel, "Observed week 2026-05-28");
  assert.equal(governanceEpoch.epochStartAt, "2026-05-28T00:00:00.000Z");
  assert.equal(governanceEpoch.epochEndAt, "2026-06-04T00:00:00.000Z");
  assert.equal(governanceEpoch.coverageState, "partial");
  assert.equal(governanceEpoch.confidence, "medium");
  assert.deepEqual(epochRow?.evidenceJson, {
    epochId: "observed:2026-05-28",
    eventIds: ["gov-vote-without-epoch", "gov-fee-without-epoch"],
    reasonCodes: ["derivedEpochFromEventTimestamp"],
  });
});

test("a governance epoch card lists the pools of the lock's latest vote", () => {
  const votingEscrowAddress = "0x00000000000000000000000000000000000000aa";
  const lockKey = `8453:${votingEscrowAddress}:110971`;
  const poolA = "0x00000000000000000000000000000000000000a1";
  const poolB = "0x00000000000000000000000000000000000000b2";
  const vote = (id: string, minute: number, poolAddress: string) => ({
    id,
    chainId: 8453,
    walletAddress,
    eventType: "governance_vote",
    eventFamily: "governance",
    occurredAt: new Date(`2026-05-29T21:0${minute}:00.000Z`),
    txHash: `0x${id}`,
    sequenceIndex: minute,
    coverageStatus: "full" as const,
    confidence: "high" as const,
    reasonCodes: [],
    metadataJson: { lockTokenId: "110971", tokenId: "110971", votingEscrowAddress, votedPools: [{ poolAddress, weightPercent: "100" }] },
  });
  const accounting = runChronologicalAccounting({
    events: [vote("first-vote", 1, poolA), vote("second-vote", 2, poolB)],
    links: ["first-vote", "second-vote"].map((domainEventId) => ({ domainEventId, entityType: "governance_lock", entityId: lockKey })),
  });

  const epochRow = materializeAllDataViewRows(accounting, buildContext())
    .find((row) => row.surface === "governance" && (row.rowJson as Record<string, unknown>)?.kind === "epoch");
  const epoch = (epochRow?.rowJson as { epoch: { votedPools: Array<{ poolId: string; weightPercent: string | null }> } }).epoch;

  assert.deepEqual(epoch.votedPools.map((pool) => [pool.poolId, pool.weightPercent]), [[`8453:${poolB}`, "100"]]);
});

test("materializeAllDataViewRows uses the primary direct lock in governance summary metrics when multiple locks exist", () => {
  const votingEscrowAddress = "0x00000000000000000000000000000000000000aa";
  const accounting = runChronologicalAccounting({
    events: [
      {
        id: "gov-grant",
        chainId: 8453,
        walletAddress,
        eventType: "governance_lock_grant",
        eventFamily: "governance",
        occurredAt: new Date("2026-01-01T00:00:00.000Z"),
        txHash: "0xgrant",
        sequenceIndex: 0,
        coverageStatus: "full",
        confidence: "high",
        reasonCodes: [],
        metadataJson: { votingEscrowAddress, lockTokenId: "90" },
      },
      {
        id: "gov-create",
        chainId: 8453,
        walletAddress,
        eventType: "governance_create_lock",
        eventFamily: "governance",
        occurredAt: new Date("2026-01-02T00:00:00.000Z"),
        txHash: "0xdirect",
        sequenceIndex: 1,
        coverageStatus: "full",
        confidence: "high",
        reasonCodes: [],
        metadataJson: { votingEscrowAddress, lockTokenId: "170", amountRaw: "2203245000000000000000" },
      },
    ],
    links: [
      { domainEventId: "gov-grant", entityType: "governance_lock", entityId: `8453:${votingEscrowAddress}:90` },
      { domainEventId: "gov-create", entityType: "governance_lock", entityId: `8453:${votingEscrowAddress}:170` },
    ],
  });

  const context: EngineV2MaterializationContext = {
    poolStateByPoolId: new Map(),
    tokenMetadataByAddress: new Map(),
    governanceLockByLockKey: new Map([
      [`8453:${votingEscrowAddress}:90`, {
        lockKey: `8453:${votingEscrowAddress}:90`,
        lockTokenId: "90",
        votingEscrowAddress,
        originTxHash: "0xgrant",
        originKind: "protocol_grant_or_external_transfer",
        status: "unknown",
        coverageStatus: "full",
        confidence: "high",
        reasonCodes: [],
        metadataJson: {
          provenance: "protocol_grant",
          lockedAeroValueUsd: "24.00",
          veAeroExposure: "10",
        },
      }],
      [`8453:${votingEscrowAddress}:170`, {
        lockKey: `8453:${votingEscrowAddress}:170`,
        lockTokenId: "170",
        votingEscrowAddress,
        originTxHash: "0xdirect",
        originKind: "create_lock",
        status: "unknown",
        coverageStatus: "full",
        confidence: "high",
        reasonCodes: [],
        metadataJson: {
          lockedAeroAmount: "2203245000000000000000",
          lockedAeroValueUsd: "48264.31",
          veAeroExposure: "1845.771",
        },
      }],
    ]),
    governanceLockByTokenId: new Map(),
    strategyStateByExposureId: new Map(),
    strategyStateByWrapperAddress: new Map(),
  };

  const rows = materializeAllDataViewRows(accounting, context).filter((row) => row.surface === "governance");
  const metricRow = rows.find((row) => (row.rowJson as Record<string, unknown>)?.kind === "metric");
  const metricSnapshot = (metricRow?.rowJson as { metricSnapshot: { summary: Record<string, unknown> } }).metricSnapshot;

  assert.equal(metricSnapshot.summary.lockedAero, "2203.245");
  assert.equal(metricSnapshot.summary.veAeroExposure, "1845.771");
});

test("materializeStrategyRows keeps a redeemed exposure closed despite an older stored value", () => {
  const wrapperAddress = "0x00000000000000000000000000000000000000dd";
  const base = { chainId: 8453, walletAddress: "0x0000000000000000000000000000000000000001", eventFamily: "strategy", coverageStatus: "full", confidence: "high", reasonCodes: [] };
  const metadataJson = { strategyExposureId: "strategy-1", poolId: "8453:0xpool", wrapperAddress, sharesRaw: "1000", valueUsd: "1250" };
  const accounting = runChronologicalAccounting({
    events: [
      { ...base, id: "open", eventType: "strategy_deposit", occurredAt: new Date("2026-01-02T00:00:00.000Z"), txHash: "0xa", sequenceIndex: 0, metadataJson },
      { ...base, id: "close", eventType: "strategy_withdraw", occurredAt: new Date("2026-02-02T00:00:00.000Z"), txHash: "0xb", sequenceIndex: 1, metadataJson },
    ],
    links: [],
  });
  const context = buildContext();
  context.strategyStateByExposureId.set("strategy-1", {
    strategyExposureId: "strategy-1", wrapperAddress, underlyingPoolAddress: null, currentSharesRaw: "1000", currentEstimatedValueUsd: 45659,
  });

  const [row] = materializeStrategyRows(accounting, context);

  assert.equal((row?.rowJson as { status?: string }).status, "closed");
  assert.equal((row?.rowJson as { currentEstimatedValueUsd?: number }).currentEstimatedValueUsd, 1250);
});

test("materializePoolRows annualizes rewards over time-weighted capital, not over entered minus withdrawn", () => {
  const poolId = "8453:0xpool";
  const base = { chainId: 8453, walletAddress: "0x0000000000000000000000000000000000000001", eventFamily: "deposit", coverageStatus: "full", confidence: "high", reasonCodes: [] };
  const event = (id: string, eventType: string, day: string, depositId: string, valueUsd: string) => ({
    ...base, id, eventType, occurredAt: new Date(`${day}T00:00:00.000Z`), txHash: `0x${id}`, sequenceIndex: 0,
    metadataJson: { depositId, tokenId: depositId, poolId, valueUsd },
  });
  // The same 1000 USD rolls through two positions of ten days each.
  const accounting = runChronologicalAccounting({
    events: [
      event("a1", "manual_position_created", "2026-01-01", "1", "1000"),
      event("a2", "manual_position_withdraw", "2026-01-11", "1", "999"),
      event("b1", "manual_position_created", "2026-01-11", "2", "1000"),
      event("b2", "manual_position_withdraw", "2026-01-21", "2", "999"),
    ],
  });
  accounting.pools[0]!.rewardValueUsd = "10";

  const [row] = materializePoolRows(accounting, buildContext());
  const pool = row?.rowJson as { totalReturnPct?: number; annualizedReturnPct?: number };

  assert.equal(pool.totalReturnPct?.toFixed(4), "1.0000");
  assert.equal(pool.annualizedReturnPct?.toFixed(2), "18.25");
});

const HELD_WETH = "0x00000000000000000000000000000000000000aa";
const HELD_USDC = "0x00000000000000000000000000000000000000bb";

test("materializeDepositRows exposes the quantities carried into a migrated position", () => {
  const base = { chainId: 8453, walletAddress: "0x0000000000000000000000000000000000000001", eventFamily: "deposit", coverageStatus: "full", confidence: "high", reasonCodes: [] };
  const accounting = runChronologicalAccounting({
    events: [{
      ...base, id: "migrated", eventType: "lp_migrated", occurredAt: new Date("2026-01-02T00:00:00.000Z"), txHash: "0xa", sequenceIndex: 0,
      metadataJson: {
        depositId: "deposit-2", tokenId: "2", poolId: "8453:0xpool", migrationSide: "destination",
        carriedQuantities: [{ tokenAddress: HELD_WETH, amountRaw: "2000000000000000000" }, { tokenAddress: HELD_USDC, amountRaw: "5000000" }],
      },
    }],
    links: [],
  });

  const [row] = materializeDepositRows(accounting, buildContext());
  const lifecycle = (row?.rowJson as { lifecycle: Array<{ eventType: string; heldTokenDeltas?: unknown }> }).lifecycle;

  assert.equal(lifecycle[0]?.eventType, "transfer_in");
  assert.deepEqual(lifecycle[0]?.heldTokenDeltas, [
    { tokenAddress: HELD_WETH, amountFormatted: "2" },
    { tokenAddress: HELD_USDC, amountFormatted: "5" },
  ]);
});

test("materializeStrategyRows exposes what transferred shares held when they arrived", () => {
  const wrapperAddress = "0x00000000000000000000000000000000000000dd";
  const accounting = runChronologicalAccounting({
    events: [{
      chainId: 8453, walletAddress: "0x0000000000000000000000000000000000000001", eventFamily: "cashflow", coverageStatus: "full", confidence: "high", reasonCodes: [],
      id: "received", eventType: "cash_in_token_transfer", occurredAt: new Date("2026-01-02T00:00:00.000Z"), txHash: "0xa", sequenceIndex: 0, metadataJson: {},
      evidenceJson: { movements: [{ assetType: "erc20", direction: "in", amountRaw: "30", tokenAddress: wrapperAddress, movementKind: "transfer" }] },
    }, {
      chainId: 8453, walletAddress: "0x0000000000000000000000000000000000000001", eventFamily: "strategy", coverageStatus: "full", confidence: "high", reasonCodes: [],
      id: "withdraw", eventType: "strategy_withdraw", occurredAt: new Date("2026-02-02T00:00:00.000Z"), txHash: "0xb", sequenceIndex: 1,
      metadataJson: { strategyExposureId: `8453:${wrapperAddress}`, wrapperAddress, sharesRaw: "30" },
      evidenceJson: { movements: [{ assetType: "erc20", direction: "out", amountRaw: "30", tokenAddress: wrapperAddress, movementKind: "transfer" }] },
    }],
    links: [],
  });
  const context = buildContext();
  context.shareContentsByEventId = new Map([[`received:${wrapperAddress}`, [{ tokenAddress: HELD_USDC, amountRaw: "7000000" }]]]);

  const [row] = materializeStrategyRows(accounting, context);
  const lifecycle = (row?.rowJson as { lifecycle: Array<{ eventType: string; heldTokenDeltas?: unknown }> }).lifecycle;

  assert.deepEqual(
    lifecycle.map((event) => [event.eventType, event.heldTokenDeltas]),
    [
      ["strategy_baseline_transfer_in", [{ tokenAddress: HELD_USDC, amountFormatted: "7" }]],
      ["strategy_withdraw", undefined],
    ],
  );
});

test("a strategy whose shares arrived by transfer shows no return: their cost is unknown", () => {
  const event = (eventType: string, day: number, valueUsd: string | null) => ({ eventId: eventType, eventType, txHash: eventType, occurredAt: new Date(Date.UTC(2026, 0, day)), valueUsd });
  const [row] = materializeStrategyRows({
    events: [{ chainId: 8453, walletAddress }],
    strategies: [{
      strategyExposureId: "s", strategyId: "s", wrapperAddress: null, poolId: null,
      currentSharesRaw: "0", sharesReceivedRaw: "5", sharesRedeemedRaw: "5",
      depositedValueUsd: "0", withdrawnValueUsd: "14464",
      lifecycle: [event("strategy_share_transfer_in", 1, null), event("strategy_withdraw", 2, "14464")],
      coverageStatus: "partial", confidence: "high", reasonCodes: [],
    }],
    rewards: [], deposits: [], pools: [], residualInventory: [],
  } as unknown as Parameters<typeof materializeStrategyRows>[0]);
  const json = row.rowJson as Record<string, unknown>;
  assert.equal(json.totalReturnUsd, null);
  assert.equal(json.totalReturnPct, null);
  assert.deepEqual(json.coverageReasonCodes, ["strategy_share_cost_unknown"]);
});

test("materializePoolRows gives no return for a pool without full coverage", () => {
  const accounting = runChronologicalAccounting({
    events: [{
      chainId: 8453, walletAddress: "0x0000000000000000000000000000000000000001", id: "a1", eventFamily: "deposit",
      eventType: "manual_position_created", occurredAt: new Date("2026-01-01T00:00:00.000Z"), txHash: "0xa1", sequenceIndex: 0,
      coverageStatus: "full", confidence: "high", reasonCodes: [], metadataJson: { depositId: "1", tokenId: "1", poolId: "8453:0xpool", valueUsd: "1000" },
    }],
  });
  accounting.pools[0]!.rewardValueUsd = "10";
  accounting.pools[0]!.coverageStatus = "partial";

  const [row] = materializePoolRows(accounting, buildContext());
  const pool = row?.rowJson as { totalReturnPct?: number | null; annualizedReturnPct?: number | null; capitalDaysUsd?: number | null };

  assert.equal(pool.totalReturnPct, null);
  assert.equal(pool.annualizedReturnPct, null);
  assert.equal(pool.capitalDaysUsd, null);
});

test("a pool with one open and five closed deposits is worth the open one only", () => {
  const base = { chainId: 8453, walletAddress: "0x0000000000000000000000000000000000000001", eventFamily: "deposit", coverageStatus: "full", confidence: "high", reasonCodes: [] };
  const event = (depositId: string, eventType: string, day: string, valueUsd: string) => ({
    ...base, id: `${depositId}-${day}`, eventType, occurredAt: new Date(`${day}T00:00:00.000Z`), txHash: `0x${depositId}${day}`, sequenceIndex: 0,
    metadataJson: { depositId, tokenId: depositId, poolId: "8453:0xpool", valueUsd },
  });
  const accounting = runChronologicalAccounting({
    events: [
      ...["1", "2", "3", "4", "5"].flatMap((id) => [
        event(id, "manual_position_created", "2026-01-01", "1000"),
        event(id, "manual_position_withdraw", "2026-01-02", "1100"),
      ]),
      event("6", "manual_position_created", "2026-01-03", "700"),
    ],
  });

  const [row] = materializePoolRows(accounting, buildContext());

  assert.equal((row?.rowJson as { currentAttributedValueUsd?: number }).currentAttributedValueUsd, 700);
});

test("a migration keeps the capital-days spent before it", () => {
  const base = { chainId: 8453, walletAddress: "0x0000000000000000000000000000000000000001", eventFamily: "deposit", coverageStatus: "full", confidence: "high", reasonCodes: [] };
  const accounting = runChronologicalAccounting({
    events: [{
      ...base, id: "a", eventType: "manual_position_created", occurredAt: new Date("2026-01-01T00:00:00.000Z"), txHash: "0xa", sequenceIndex: 0,
      metadataJson: { depositId: "1", tokenId: "1", poolId: "8453:0xpool", valueUsd: "1000" },
    }],
  });
  const source = accounting.deposits[0]!;
  // The shape a linked migration leaves: the basis moves to the successor on day 11.
  const moved = new Date("2026-01-11T00:00:00.000Z");
  source.lifecycle.push({ eventId: "m1", eventType: "lp_migrated", txHash: "0xm", occurredAt: moved, valueUsd: null, coverageStatus: "full", reasonCodes: [], basisDeltaUsd: "-1000" });
  accounting.deposits.push({
    ...source, depositId: "2", tokenId: "2", migratedFromDepositId: "1", status: "closed", closedAt: new Date("2026-01-21T00:00:00.000Z"),
    lifecycle: [{ eventId: "m2", eventType: "lp_migrated", txHash: "0xm", occurredAt: moved, valueUsd: null, coverageStatus: "full", reasonCodes: [], basisDeltaUsd: "1000" }],
  });
  source.migratedToDepositId = "2";
  source.status = "closed";
  source.closedAt = moved;

  const successor = materializeDepositRows(accounting, buildContext()).find((row) => row.rowKey === "2")?.rowJson as { averageCapitalUsd?: number };

  assert.equal(successor.averageCapitalUsd, 1000);
});

test("an unpriced capital movement leaves no deposit return and no pool return", () => {
  const base = { chainId: 8453, walletAddress: "0x0000000000000000000000000000000000000001", eventFamily: "deposit", coverageStatus: "full", confidence: "high", reasonCodes: [] };
  const metadataJson = { depositId: "1", tokenId: "1", poolId: "8453:0xpool" };
  const accounting = runChronologicalAccounting({
    events: [
      { ...base, id: "a", eventType: "manual_position_created", occurredAt: new Date("2026-01-01T00:00:00.000Z"), txHash: "0xa", sequenceIndex: 0, metadataJson },
      { ...base, id: "b", eventType: "manual_position_increase", occurredAt: new Date("2026-01-02T00:00:00.000Z"), txHash: "0xb", sequenceIndex: 0, metadataJson: { ...metadataJson, valueUsd: "100" } },
    ],
  });

  const deposit = materializeDepositRows(accounting, buildContext())[0]?.rowJson as { totalReturnPct?: number | null };
  const pool = materializePoolRows(accounting, buildContext())[0]?.rowJson as { annualizedReturnPct?: number | null };

  assert.equal(deposit.totalReturnPct, null);
  // Flagged on the row, so the live overlay does not rebuild the return.
  assert.equal((deposit as { coverageStatus?: string }).coverageStatus, "partial");
  assert.equal(pool.annualizedReturnPct, null);
});

test("a migrated lock is marked superseded and a Relay join names its Relay", () => {
  const escrow = "0x00000000000000000000000000000000000000aa";
  const successorEscrow = "0x00000000000000000000000000000000000000ab";
  const event = (id: string, eventType: string, day: string, metadataJson: Record<string, unknown>) => ({
    id, chainId: 8453, walletAddress, eventType, eventFamily: "governance", occurredAt: new Date(`${day}T00:00:00.000Z`),
    txHash: `0x${id}`, sequenceIndex: 0, coverageStatus: "full" as const, confidence: "high" as const, reasonCodes: [], metadataJson,
  });
  const accounting = runChronologicalAccounting({
    events: [
      event("create", "governance_create_lock", "2026-01-01", { votingEscrowAddress: escrow, lockTokenId: "1", amountRaw: "1000000000000000000" }),
      event("successor", "governance_create_lock", "2026-01-02", { votingEscrowAddress: successorEscrow, lockTokenId: "2", amountRaw: "1000000000000000000" }),
      event("join", "governance_relay_join", "2026-01-03", { votingEscrowAddress: successorEscrow, lockTokenId: "2", relayAddress: "0xRELAY" }),
    ],
    links: [
      { domainEventId: "create", entityType: "governance_lock", entityId: `8453:${escrow}:1` },
      { domainEventId: "successor", entityType: "governance_lock", entityId: `8453:${successorEscrow}:2` },
      { domainEventId: "join", entityType: "governance_lock", entityId: `8453:${successorEscrow}:2` },
    ],
  });
  const [source, successor] = ["1", "2"].map((id) => accounting.governance.locks.find((lock) => lock.tokenId === id)!);
  successor!.migratedFromLockKey = source!.lockKey;

  const panels = materializeAllDataViewRows(accounting)
    .map((row) => (row.rowJson as { lockPanel?: Record<string, unknown> }).lockPanel)
    .filter((panel): panel is Record<string, unknown> => Boolean(panel));
  const panelOf = (id: string) => panels.find((panel) => panel.lockId === id)!;

  assert.equal(panelOf("1").supersededByLockExposureId, successor!.lockKey);
  assert.equal(panelOf("2").supersededByLockExposureId, null);
  assert.deepEqual(panelOf("2").relayAddresses, ["0xrelay"]);
});

test("transferred shares take their arrival value as an estimated cost", () => {
  const event = (eventType: string, day: number, valueUsd: string | null) => ({ eventId: eventType, eventType, txHash: eventType, occurredAt: new Date(Date.UTC(2026, 0, day)), valueUsd });
  const strategies = (lifecycle: ReturnType<typeof event>[]) => ({
    events: [{ chainId: 8453, walletAddress }],
    strategies: [{
      strategyExposureId: "s", strategyId: "s", wrapperAddress: null, poolId: null,
      currentSharesRaw: "0", sharesReceivedRaw: "5", sharesRedeemedRaw: "5",
      depositedValueUsd: "100", withdrawnValueUsd: "1200",
      lifecycle, coverageStatus: "partial", confidence: "high", reasonCodes: [],
    }],
    rewards: [], deposits: [], pools: [], residualInventory: [],
  } as unknown as Parameters<typeof materializeStrategyRows>[0]);
  const context = { ...buildContext(), shareArrivalValueUsdByKey: new Map([["strategy_share_transfer_in:", "1000"]]) };
  const jsonOf = (lifecycle: ReturnType<typeof event>[]) =>
    materializeStrategyRows(strategies(lifecycle), context)[0]!.rowJson as Record<string, unknown>;

  const json = jsonOf([event("strategy_share_transfer_in", 1, null), event("strategy_withdraw", 11, "1200")]);
  assert.equal(json.depositedValueUsd, 1100);
  assert.equal(json.totalReturnUsd, 100);
  assert.deepEqual(json.coverageReasonCodes, ["strategy_share_cost_estimated"]);
  assert.equal((json.lifecycle as Array<{ usdValue: number }>)[0]!.usdValue, 1000);

  // Shares that left by transfer have no estimate: the return stays unavailable.
  const out = jsonOf([event("strategy_share_transfer_in", 1, null), event("strategy_share_redeem_transfer", 5, null)]);
  assert.equal(out.totalReturnUsd, null);
  assert.equal(out.depositedValueUsd, 100);
  assert.deepEqual(out.coverageReasonCodes, ["strategy_share_cost_unknown"]);
});

function strategyOnlyPool(input: { closeDay: number; coverageStatus?: string; reasonCodes?: string[]; arrival?: boolean; factoryAddress?: string | null }) {
  const event = (eventType: string, day: number, valueUsd: string | null) => ({ eventId: eventType, eventType, txHash: eventType, occurredAt: new Date(Date.UTC(2026, 0, day)), valueUsd });
  const entry = input.arrival ? event("strategy_share_transfer_in", 1, null) : event("strategy_deposit", 1, "1000");
  const coverage = input.coverageStatus ?? "full";
  const reasonCodes = input.reasonCodes ?? [];
  const context = { ...buildContext(), shareArrivalValueUsdByKey: new Map([["strategy_share_transfer_in:", "1000"]]) };
  context.poolStateByPoolId.set("8453:0xpool", {
    poolId: "8453:0xpool", poolAddress: "0xpool", token0Address: null, token1Address: null,
    tickSpacing: 100, feeTierBps: null, factoryAddress: input.factoryAddress,
  });
  const [row] = materializePoolRows({
    events: [{ chainId: 8453, walletAddress }],
    pools: [{ poolId: "8453:0xpool", rewardValueUsd: "10", coverageStatus: coverage, reasonCodes }],
    strategies: [{
      strategyExposureId: "s", strategyId: "s", wrapperAddress: null, poolId: "8453:0xpool",
      currentSharesRaw: "0", sharesReceivedRaw: "5", sharesRedeemedRaw: "5",
      depositedValueUsd: "1000", withdrawnValueUsd: "1000",
      lifecycle: [entry, event("strategy_withdraw", input.closeDay, "1000")],
      coverageStatus: coverage, confidence: "high", reasonCodes,
    }],
    rewards: [], deposits: [], residualInventory: [], rebalances: [],
  } as unknown as Parameters<typeof materializePoolRows>[0], context);
  return row!.rowJson as Record<string, unknown> & { annualizedReturnPct: number | null; averageCapitalUsd: number | null; coverageReasonCodes: string[] };
}

test("a pool reports its time-weighted average capital, not the sum of what entered", () => {
  const pool = strategyOnlyPool({ closeDay: 11 });
  assert.equal(pool.averageCapitalUsd, 1000);
  assert.equal(Math.round(pool.annualizedReturnPct! * 10), 365);
});

test("a pool invested for less than seven days is not annualized", () => {
  const pool = strategyOnlyPool({ closeDay: 4 });
  assert.equal(pool.annualizedReturnPct, null);
  assert.equal(pool.averageCapitalUsd, 1000);
});

test("a strategy-only pool with a valued entry and exit gets an estimated APR", () => {
  const pool = strategyOnlyPool({ closeDay: 11, coverageStatus: "partial", reasonCodes: ["missing_explicit_evidence"], arrival: true });
  assert.equal(Math.round(pool.annualizedReturnPct! * 10), 365);
  assert.deepEqual(pool.coverageReasonCodes, ["missing_explicit_evidence", "pool_return_estimated"]);
  // Estimated pools stay out of the complete-coverage average.
  assert.equal(pool.capitalDaysUsd, null);
});

test("a pool with any other gap keeps its return unavailable", () => {
  const pool = strategyOnlyPool({ closeDay: 11, coverageStatus: "partial", reasonCodes: ["position_token_unresolved"] });
  assert.equal(pool.annualizedReturnPct, null);
  assert.deepEqual(pool.coverageReasonCodes, ["position_token_unresolved"]);
});

test("a pool says which protocol its factory belongs to", () => {
  const familyFor = (factoryAddress: string | null) => strategyOnlyPool({ closeDay: 11, factoryAddress }).protocolFamily;

  assert.equal(familyFor("0x9cb220581b91b0c83223012fe69688b92ad07a76"), "aero");
  assert.equal(familyFor("0x5e7bb104d84c7cb9b682aac2f3d509f5f406809a"), "aerodrome");
  assert.equal(familyFor("0x00000000000000000000000000000000000000aa"), "unknown");
  assert.equal(familyFor(null), "unknown");
});

test("pool average and seven-day minimum count only the days with capital in the pool", () => {
  const event = (eventType: string, day: number) => ({ eventId: `${eventType}${day}`, eventType, txHash: `${eventType}${day}`, occurredAt: new Date(Date.UTC(2026, 0, day)), valueUsd: "1000" });
  const exposure = (id: string, from: number, to: number) => ({
    strategyExposureId: id, strategyId: id, wrapperAddress: null, poolId: "8453:0xpool",
    currentSharesRaw: "0", sharesReceivedRaw: "5", sharesRedeemedRaw: "5",
    depositedValueUsd: "1000", withdrawnValueUsd: "1000",
    lifecycle: [event("strategy_deposit", from), event("strategy_withdraw", to)],
    coverageStatus: "full", confidence: "high", reasonCodes: [],
  });
  const poolOf = (...strategies: ReturnType<typeof exposure>[]) => materializePoolRows({
    events: [{ chainId: 8453, walletAddress }],
    pools: [{ poolId: "8453:0xpool", rewardValueUsd: "20", coverageStatus: "full", reasonCodes: [] }],
    strategies, rewards: [], deposits: [], residualInventory: [], rebalances: [],
  } as unknown as Parameters<typeof materializePoolRows>[0], buildContext())[0]!.rowJson as Record<string, unknown>;

  const short = poolOf(exposure("a", 1, 2), exposure("b", 30, 31));
  assert.equal(short.investedDays, 2);
  assert.equal(short.averageCapitalUsd, 1000);
  assert.equal(short.totalReturnPct, 2);
  assert.equal(short.annualizedReturnPct, null);

  const overlapping = poolOf(exposure("a", 1, 11), exposure("b", 6, 11));
  assert.equal(overlapping.averageCapitalUsd, 1500);
});

test("a closed strategy stops holding capital at its exit, even after a loss and a later claim", () => {
  const event = (eventType: string, day: number, valueUsd: string | null) => ({ eventId: eventType, eventType, txHash: eventType, occurredAt: new Date(Date.UTC(2026, 0, day)), valueUsd });
  const [row] = materializePoolRows({
    events: [{ chainId: 8453, walletAddress }],
    pools: [{ poolId: "8453:0xpool", rewardValueUsd: "20", coverageStatus: "full", reasonCodes: [] }],
    strategies: [{
      strategyExposureId: "s", strategyId: "s", wrapperAddress: null, poolId: "8453:0xpool",
      currentSharesRaw: "0", sharesReceivedRaw: "5", sharesRedeemedRaw: "5",
      depositedValueUsd: "1000", withdrawnValueUsd: "900",
      lifecycle: [event("strategy_deposit", 1, "1000"), event("strategy_withdraw", 2, "900"), event("strategy_reward_claim", 11, "20")],
      coverageStatus: "full", confidence: "high", reasonCodes: [],
    }],
    rewards: [], deposits: [], residualInventory: [], rebalances: [],
  } as unknown as Parameters<typeof materializePoolRows>[0], buildContext());
  const pool = row!.rowJson as Record<string, unknown>;

  assert.equal(pool.averageCapitalUsd, 1000);
  assert.equal(pool.totalReturnPct, 2);
  assert.equal(pool.annualizedReturnPct, null);
});

function closedDepositPool(
  lifecycle: Array<[string, number, string | null]>,
  reasonCodes = ["missing_explicit_evidence"],
  pool: { coverageStatus: string; poolReasonCodes: string[] } = { coverageStatus: "partial", poolReasonCodes: reasonCodes },
  extra: { depositId?: string; events?: unknown[]; shareValues?: Map<string, string>; episodes?: number } = {},
) {
  const [row] = materializePoolRows({
    events: [{ chainId: 8453, walletAddress }, ...extra.events ?? []],
    pools: [{ poolId: "8453:0xpool", rewardValueUsd: "10", coverageStatus: pool.coverageStatus, reasonCodes: pool.poolReasonCodes }],
    deposits: Array.from({ length: extra.episodes ?? 1 }, (_, episode) => ({
      depositId: `${extra.depositId ?? "d"}${episode ? `:${episode}` : ""}`, tokenId: "1", poolId: "8453:0xpool", status: "closed", coverageStatus: "partial", reasonCodes,
      openedValueUsd: "1000", capitalInUsd: "1000", capitalOutUsd: "1000", currentOrCloseValueUsd: "1000",
      openedAt: new Date(Date.UTC(2026, 0, 1)), closedAt: new Date(Date.UTC(2026, 0, 11)),
      lifecycle: lifecycle.map(([eventType, day, valueUsd]) => ({ eventId: `${eventType}${day}`, eventType, txHash: `${eventType}${day}`, occurredAt: new Date(Date.UTC(2026, 0, day)), valueUsd })),
    })),
    strategies: [], rewards: [], residualInventory: [], rebalances: [],
  } as unknown as Parameters<typeof materializePoolRows>[0], { ...buildContext(), shareArrivalValueUsdByKey: extra.shareValues });
  return row!.rowJson as { annualizedReturnPct: number | null; coverageReasonCodes: string[] };
}

test("a closed pool with unresolved deposits but valued entries and exits gets an estimated APR", () => {
  const pool = closedDepositPool([["manual_position_created", 1, "1000"], ["manual_gauge_stake", 1, null], ["manual_position_withdraw", 11, "1000"]]);
  assert.equal(Math.round(pool.annualizedReturnPct! * 10), 365);
  assert.deepEqual(pool.coverageReasonCodes, ["missing_explicit_evidence", "pool_return_estimated"]);
});

test("liquidity staked before any recorded entry leaves the pool without an estimate", () => {
  const pool = closedDepositPool([["manual_gauge_stake", 1, null], ["manual_position_created", 5, "1000"], ["manual_position_withdraw", 11, "3000"]]);
  assert.equal(pool.annualizedReturnPct, null);
});

test("a fully covered closed pool with one unresolved deposit is estimated too", () => {
  const lifecycle: Array<[string, number, string | null]> = [["manual_position_created", 1, "1000"], ["manual_position_withdraw", 11, "1000"]];
  const pool = closedDepositPool(lifecycle, ["missing_explicit_evidence"], { coverageStatus: "full", poolReasonCodes: [] });
  assert.equal(Math.round(pool.annualizedReturnPct! * 10), 365);
  assert.deepEqual(pool.coverageReasonCodes, ["pool_return_estimated"]);

  const other = closedDepositPool(lifecycle, ["position_token_unresolved"], { coverageStatus: "full", poolReasonCodes: [] });
  assert.equal(other.annualizedReturnPct, null);
});

const lpTransfer = (direction: "in" | "out", day: number) => ({
  id: `lp-${direction}`, chainId: 8453, walletAddress, eventType: `cash_${direction}_token_transfer`,
  txHash: `lp-${direction}`, occurredAt: new Date(Date.UTC(2026, 0, day)),
  evidenceJson: { movements: [{ assetType: "erc20", direction, tokenAddress: "0xpool", amountRaw: "5" }] },
});
const basicLifecycle: Array<[string, number, string | null]> = [["manual_gauge_stake", 1, null], ["manual_position_withdraw", 11, "1000"]];
const basicPool = (events: unknown[], shareValues?: Map<string, string>) => closedDepositPool(
  basicLifecycle, undefined, undefined, { depositId: "8453:basic_amm:0xpool", events, shareValues },
);

test("pool shares received by transfer count at their arrival value, as an estimate", () => {
  const pool = basicPool([lpTransfer("in", 1)], new Map([["lp-in:0xpool", "1000"]]));
  assert.equal(Math.round(pool.annualizedReturnPct! * 10), 365);
  assert.deepEqual(pool.coverageReasonCodes, ["missing_explicit_evidence", "pool_return_estimated"]);
});

test("pool shares moved by transfer without a value leave the pool without a return", () => {
  assert.equal(basicPool([lpTransfer("in", 1)]).annualizedReturnPct, null);
  assert.equal(basicPool([lpTransfer("in", 1), lpTransfer("out", 5)], new Map([["lp-in:0xpool", "1000"]])).annualizedReturnPct, null);
});

test("shares transferred in a pool with two deposits leave the pool without a return", () => {
  const lifecycle: Array<[string, number, string | null]> = [["manual_position_created", 1, "1000"], ["manual_position_withdraw", 11, "1000"]];
  const priced = (events: unknown[]) => closedDepositPool(
    lifecycle, undefined, undefined, { depositId: "8453:basic_amm:0xpool", events, episodes: 2 },
  );

  assert.notEqual(priced([]).annualizedReturnPct, null);
  assert.equal(priced([lpTransfer("in", 5)]).annualizedReturnPct, null);
});

test("the pool history counts the capital of transferred strategy shares at their arrival value", () => {
  const pool = strategyOnlyPool({ closeDay: 11, arrival: true });
  const points = (pool.history as { points: Array<{ deployedValueUsd: number }> }).points;

  assert.deepEqual(points.map((point) => point.deployedValueUsd), [1000, 0]);
});

test("a pool's tick spacing is not shown as its fee", () => {
  const accounting = runChronologicalAccounting({
    events: [{
      chainId: 8453, walletAddress: "0x0000000000000000000000000000000000000001", eventFamily: "deposit", coverageStatus: "full", confidence: "high", reasonCodes: [],
      id: "a", eventType: "manual_position_created", occurredAt: new Date("2026-01-01T00:00:00.000Z"), txHash: "0xa", sequenceIndex: 0,
      metadataJson: { depositId: "1", tokenId: "1", poolId: "8453:0xpool", valueUsd: "1000" },
    }],
  });
  const context = buildContext();
  context.poolStateByPoolId.set("8453:0xpool", {
    poolId: "8453:0xpool", poolAddress: "0xpool", token0Address: null, token1Address: null, tickSpacing: 50, feeTierBps: null,
  });

  const [row] = materializeDepositRows(accounting, context);

  assert.equal((row!.rowJson as { feeTierBps: number | null }).feeTierBps, null);
});

test("a later vote or reset without allocation evidence never revives an older ballot", () => {
  const vote = (eventType: string, day: number, pools?: string[]) => ({
    eventType,
    occurredAt: new Date(Date.UTC(2026, 0, day)),
    metadataJson: {
      votingEscrowAddress: "0xve",
      lockTokenId: "1",
      ...(pools ? { votedPools: pools.map((poolAddress) => ({ poolAddress, weightPercent: "100" })) } : {}),
    },
  });
  const first = vote("governance_vote", 1, ["0xaaa"]);
  const ballot = (...events: Array<ReturnType<typeof vote>>) => latestVotedPools(events, 8453, buildContext()).length;

  assert.equal(ballot(first), 1);
  assert.equal(ballot(first, vote("governance_poke", 2)), 1);
  assert.equal(ballot(first, vote("governance_vote", 2)), 0);
  assert.equal(ballot(vote("governance_reset", 2), first), 0);
});

test("pool evidence comes only from each lock's latest vote", () => {
  const event = (eventType: string, day: number, lockTokenId: string, extra: object = {}) => ({
    eventType,
    occurredAt: new Date(Date.UTC(2026, 0, day)),
    metadataJson: { votingEscrowAddress: "0xve", lockTokenId, ...extra },
  });
  const voted = { votedPools: [{ poolAddress: "0xaaa", weightPercent: "100" }] };
  const ballot = (...events: Array<ReturnType<typeof event>>) =>
    latestVotedPools(events, 8453, buildContext()).map((pool) => [pool.poolId, pool.weightPercent]);

  // A second lock whose allocation is unknown makes the epoch shares unknown.
  assert.deepEqual(ballot(event("governance_vote", 1, "1", voted), event("governance_vote", 2, "2")), [["8453:0xaaa", null]]);
  // Fee claims and replaced votes are not allocation evidence.
  assert.deepEqual(ballot(event("governance_fee_claim", 1, "1", { poolId: "8453:0xbbb" })), []);
  assert.deepEqual(ballot(event("governance_vote", 1, "1", { poolId: "8453:0xbbb" }), event("governance_reset", 2, "1")), []);
  // A vote recorded with a single pool id keeps it.
  assert.deepEqual(ballot(event("governance_vote", 1, "1", { poolId: "8453:0xbbb" })), [["8453:0xbbb", null]]);
});

test("one position's profitable exit does not eat another position's capital in the pool history", () => {
  const event = (id: string, eventType: string, day: number, valueUsd: string | null) =>
    ({ eventId: id, eventType, txHash: id, occurredAt: new Date(Date.UTC(2026, 0, day)), valueUsd });
  const strategy = (strategyExposureId: string, lifecycle: unknown[], currentSharesRaw: string) => ({
    strategyExposureId, strategyId: strategyExposureId, wrapperAddress: null, poolId: "8453:0xpool",
    currentSharesRaw, sharesReceivedRaw: "5", sharesRedeemedRaw: currentSharesRaw === "0" ? "5" : "0",
    depositedValueUsd: "100", withdrawnValueUsd: "0", lifecycle, coverageStatus: "full", confidence: "high", reasonCodes: [],
  });
  const [row] = materializePoolRows({
    events: [{ chainId: 8453, walletAddress }],
    pools: [{ poolId: "8453:0xpool", rewardValueUsd: "0", coverageStatus: "full", reasonCodes: [] }],
    strategies: [
      strategy("gain", [event("a", "strategy_deposit", 1, "100"), event("b", "strategy_withdraw", 2, "150")], "0"),
      strategy("kept", [event("c", "strategy_deposit", 1, "100")], "5"),
    ],
    rewards: [], deposits: [], residualInventory: [], rebalances: [],
  } as unknown as Parameters<typeof materializePoolRows>[0], buildContext());
  const points = (row!.rowJson as { history: { points: Array<{ strategyValueUsd: number }> } }).history.points;

  assert.deepEqual(points.map((point) => point.strategyValueUsd), [200, 100]);
});

test("a pool's capital includes every liquidity increase of its deposits", () => {
  const poolId = "8453:0xpool";
  const token = "0x00000000000000000000000000000000000000aa";
  const step = (id: string, day: number, eventType: string, direction: "in" | "out", usd: string) => ({
    id, eventType, eventFamily: "deposit", chainId: 8453, walletAddress: "0x0000000000000000000000000000000000000001",
    occurredAt: new Date(Date.UTC(2026, 0, day)), txHash: `0x${id}`, sequenceIndex: day,
    coverageStatus: "full", confidence: "high", reasonCodes: [],
    metadataJson: { depositId: "dep-1", tokenId: "1", poolId, valueUsd: usd },
    evidenceJson: { movements: [{ direction, tokenAddress: token, amountRaw: usd, amountUsd: usd }] },
  });
  const accounting = runChronologicalAccounting({
    events: [
      step("mint", 1, "manual_position_created", "out", "100"),
      step("increase", 2, "manual_position_increase", "out", "50"),
      step("exit", 3, "manual_position_withdraw", "in", "150"),
    ],
  });

  const [row] = materializePoolRows(accounting, buildContext());

  assert.equal((row?.rowJson as { capitalEnteredUsd?: number }).capitalEnteredUsd, 150);
});

test("materializeResidualRows names a native ETH balance with the chain's coin", () => {
  const accounting = {
    events: [{ chainId: 8453, walletAddress: "0x0000000000000000000000000000000000000001" }],
    residualInventory: [{
      tokenAddress: "0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee",
      amountRaw: "1500000000000000000",
      poolId: null,
      sourceWithdrawalId: null,
      sourceEventId: null,
      consumedByEventIds: [],
      valueUsdAtEvent: null,
      coverageStatus: "partial",
      reasonCodes: ["unclassified_movement"],
    }],
  } as unknown as Parameters<typeof materializeResidualRows>[0];

  const [row] = materializeResidualRows(accounting, buildContext());
  const json = row!.rowJson as { tokenSymbol: string; tokenDecimals: number; openAmountDecimal: string };

  assert.equal(json.tokenSymbol, "ETH");
  assert.equal(json.tokenDecimals, 18);
  assert.equal(json.openAmountDecimal, "1.5");
});

const NEW_AERO = "0x3f5bf3edac59d650d8fdf9657a71f2f904a3a4ee";
const LEGACY_AERO = "0x940181a94a35a4569e4529a3cdfb74e38fd98631";

function breakEvenAccounting(input: { withdrawals?: number; rewards?: Array<Record<string, unknown>>; coverageStatus?: string } = {}) {
  const depositId = "8453:0x00000000000000000000000000000000000000aa:7";
  const event = (id: string, eventType: string, day: number, movements: unknown[]) => ({
    id, chainId: 8453, walletAddress, eventType, eventFamily: "deposit", occurredAt: new Date(Date.UTC(2026, 0, day)),
    txHash: `0x${id}`, sequenceIndex: day, coverageStatus: "full", confidence: "high", reasonCodes: [], metadataJson: {},
    evidenceJson: { movements },
  });
  const erc20 = (tokenAddress: string, direction: "in" | "out", amountRaw: string, valueUsdAtEvent: string) => ({ assetType: "erc20", tokenAddress, direction, amountRaw, valueUsdAtEvent });
  const withdrawals = input.withdrawals ?? 1;
  const exits = Array.from({ length: withdrawals }, (_, index) => event(`exit${index}`, "manual_position_withdraw", 10 + index, [
    erc20(HELD_WETH, "in", String(500000000000000000n / BigInt(withdrawals)), String(1500 / withdrawals)),
    erc20(HELD_USDC, "in", String(2500000000 / withdrawals), String(2500 / withdrawals)),
  ]));
  const events = [
    event("open", "manual_position_created", 1, [erc20(HELD_WETH, "out", "1000000000000000000", "2000"), erc20(HELD_USDC, "out", "2000000000", "2000")]),
    ...exits,
  ];
  const reward = (overrides: Record<string, unknown>) => ({
    rewardId: `reward-${String(overrides.tokenAddress)}`, rewardType: "reward_claim", tokenAddress: NEW_AERO, amountRaw: "1000000000000000000000", amountUsd: "600",
    ownerStatus: "manual_deposit", linkedEntityId: depositId, poolId: "8453:0xpool", affectsTotals: true, poolContribution: "contributes",
    coverageStatus: "full", confidence: "high", reasonCodes: [], txHash: "0xreward", occurredAt: new Date(Date.UTC(2026, 0, 5)), ...overrides,
  });
  return {
    events,
    deposits: [{
      depositId, tokenId: "7", poolId: "8453:0xpool", status: "closed",
      openedAt: new Date(Date.UTC(2026, 0, 1)), closedAt: new Date(Date.UTC(2026, 0, 10 + withdrawals - 1)),
      openedValueUsd: "4000", currentOrCloseValueUsd: "4000", capitalInUsd: "4000", capitalOutUsd: "4000", rewardsUsd: "800",
      lifecycle: events.map((item) => ({ eventId: item.id, eventType: item.eventType, occurredAt: item.occurredAt, txHash: item.txHash, valueUsd: "4000", reasonCodes: [] })),
      coverageStatus: input.coverageStatus ?? "full", confidence: "high", reasonCodes: [],
    }],
    rewards: input.rewards?.map(reward) ?? [
      reward({}),
      reward({ rewardType: "fee_claim", tokenAddress: HELD_USDC, amountRaw: "200000000", amountUsd: "200" }),
      // Strategy-owned and unresolved rewards are never the deposit's.
      reward({ ownerStatus: "strategy", linkedEntityId: "strategy-1", amountRaw: "5000000000000000000000" }),
      reward({ ownerStatus: "unresolved", linkedEntityId: null, affectsTotals: false }),
    ],
    strategies: [], pools: [], residualInventory: [],
  } as unknown as Parameters<typeof materializeDepositRows>[0];
}

function breakEvenContext() {
  const context = buildContext();
  for (const address of [NEW_AERO, LEGACY_AERO]) context.tokenMetadataByAddress.set(address, { tokenAddress: address, symbol: "AERO", decimals: 18 });
  return context;
}

test("a closed deposit row stores its IL at exit prices, its claimed AERO and its other income", () => {
  const [row] = materializeDepositRows(breakEvenAccounting(), breakEvenContext());
  const inputs = (row?.rowJson as { aeroBreakEvenInputs: Record<string, unknown> }).aeroBreakEvenInputs;
  // Withdrawn 4000 against holding 1 WETH at 3000 plus 2000 USDC.
  assert.deepEqual(inputs, { ilUsd: -1000, ilReasonCodes: [], aeroClaimed: 1000, otherIncomeUsd: 200, reasonCodes: [] });
});

test("legacy AERO claims are the same token as AERO and are summed with it", () => {
  const [row] = materializeDepositRows(breakEvenAccounting({ rewards: [
    { tokenAddress: LEGACY_AERO, amountRaw: "2939580000000000000000", amountUsd: "1000" },
    { tokenAddress: NEW_AERO, amountRaw: "500000000000000000", amountUsd: "1" },
  ] }), breakEvenContext());
  const inputs = (row?.rowJson as { aeroBreakEvenInputs: { aeroClaimed: number | null; otherIncomeUsd: number; reasonCodes: string[] } }).aeroBreakEvenInputs;
  assert.equal(inputs.aeroClaimed, 2940.08);
  assert.deepEqual(inputs.reasonCodes, []);
  // Legacy AERO is AERO, never other income.
  assert.equal(inputs.otherIncomeUsd, 0);
});

test("a closed deposit with several exits has no IL for the break-even", () => {
  const [row] = materializeDepositRows(breakEvenAccounting({ withdrawals: 2 }), breakEvenContext());
  const inputs = (row?.rowJson as { aeroBreakEvenInputs: { ilUsd: number | null; ilReasonCodes: string[] } }).aeroBreakEvenInputs;
  assert.equal(inputs.ilUsd, null);
  assert.deepEqual(inputs.ilReasonCodes, ["il_unavailable_multiple_exits"]);
});

test("a deposit without full coverage has no IL for the break-even", () => {
  const [row] = materializeDepositRows(breakEvenAccounting({ coverageStatus: "partial" }), breakEvenContext());
  const inputs = (row?.rowJson as { aeroBreakEvenInputs: { ilUsd: number | null; ilReasonCodes: string[] } }).aeroBreakEvenInputs;
  assert.equal(inputs.ilUsd, null);
  assert.deepEqual(inputs.ilReasonCodes, ["il_unavailable_coverage"]);
});

test("an AERO claim without a quantity, or other income without a price, is not guessed", () => {
  const [row] = materializeDepositRows(breakEvenAccounting({ rewards: [
    { tokenAddress: NEW_AERO, amountRaw: null },
    { rewardType: "fee_claim", tokenAddress: HELD_USDC, amountRaw: "1", amountUsd: null, priceUnavailable: true },
  ] }), breakEvenContext());
  const inputs = (row?.rowJson as { aeroBreakEvenInputs: Record<string, unknown> }).aeroBreakEvenInputs;
  assert.equal(inputs.aeroClaimed, null);
  assert.equal(inputs.otherIncomeUsd, null);
  assert.deepEqual(inputs.reasonCodes, ["aero_quantity_unavailable", "other_income_unpriced"]);
});

test("AERO without known decimals has no quantity", () => {
  const [row] = materializeDepositRows(breakEvenAccounting(), buildContext());
  const inputs = (row?.rowJson as { aeroBreakEvenInputs: Record<string, unknown> }).aeroBreakEvenInputs;
  assert.equal(inputs.aeroClaimed, null);
  assert.deepEqual(inputs.reasonCodes, ["aero_quantity_unavailable"]);
});

test("the portfolio row says what happened to the AERO the deposits earned", () => {
  const accounting = {
    ...breakEvenAccounting(),
    earnedAero: {
      claimedRaw: "1000000000000000000000",
      heldRaw: "450000000000000000000",
      heldByTokenRaw: { [NEW_AERO]: "400000000000000000000", [LEGACY_AERO]: "50000000000000000000" },
      lockedClaims: [{ claimEventId: "c1", tokenAddress: NEW_AERO, amountRaw: "100000000000000000000" }],
      lockUnresolvedClaims: [{ claimEventId: "c2", tokenAddress: NEW_AERO, amountRaw: "30000000000000000000" }],
      outflows: [
        { eventId: "l2", txHash: "0xl2", occurredAt: new Date(0), purpose: "lock", tokenAddress: NEW_AERO, amountRaw: "70000000000000000000", proceedsUsd: null },
        { eventId: "w", txHash: "0xw", occurredAt: new Date(0), purpose: "unlock", tokenAddress: NEW_AERO, amountRaw: "70000000000000000000", proceedsUsd: null },
        { eventId: "s", txHash: "0xs", occurredAt: new Date(0), purpose: "swap", tokenAddress: NEW_AERO, amountRaw: "300000000000000000000", proceedsUsd: "240" },
        { eventId: "s2", txHash: "0xs2", occurredAt: new Date(0), purpose: "swap", tokenAddress: NEW_AERO, amountRaw: "100000000000000000000", proceedsUsd: null },
        { eventId: "l", txHash: "0xl", occurredAt: new Date(0), purpose: "lock", tokenAddress: NEW_AERO, amountRaw: "100000000000000000000", proceedsUsd: null },
        { eventId: "c", txHash: "0xc", occurredAt: new Date(0), purpose: "cash_out", tokenAddress: LEGACY_AERO, amountRaw: "50000000000000000000", proceedsUsd: "15" },
        { eventId: "c2", txHash: "0xc2", occurredAt: new Date(0), purpose: "cash_out", tokenAddress: NEW_AERO, amountRaw: "20000000000000000000", proceedsUsd: null },
        { eventId: "u", txHash: "0xu", occurredAt: new Date(0), purpose: "deployment", tokenAddress: NEW_AERO, amountRaw: "50000000000000000000", proceedsUsd: null },
      ],
      reasonCodes: ["earned_aero_swap_proceeds_unknown", "earned_aero_outflow_unclassified"],
    },
  } as unknown as Parameters<typeof materializePortfolioRows>[0];
  const [row] = materializePortfolioRows(accounting);
  assert.equal(row?.surface, "portfolio");
  assert.equal(row?.rowKey, "earned_aero");
  assert.deepEqual(row?.rowJson, {
    claimedAero: 1000,
    heldAero: 450,
    soldAero: 300,
    soldProceedsUsd: 240,
    unpricedSoldAero: 100,
    lockedAero: 100,
    lockUnresolvedAero: 30,
    withdrawnAero: 50,
    withdrawnProceedsUsd: 15,
    unpricedWithdrawnAero: 20,
    bridgedAero: 0,
    unclassifiedAero: 50,
    reasonCodes: ["earned_aero_swap_proceeds_unknown", "earned_aero_outflow_unclassified"],
  });
});

test("a wallet whose books did not follow earned AERO has no portfolio row", () => {
  assert.deepEqual(materializePortfolioRows(breakEvenAccounting()), []);
});

const STRATEGY_SHARE = "0x00000000000000000000000000000000000000dd";

/** A Mellow exposure: 1 WETH and 2000 USDC in, 0.5 WETH and 3200 USDC out with WETH at 3000, AERO paid on exit. */
function strategyBreakEvenAccounting(input: { open?: boolean; rewards?: Array<Record<string, unknown>> } = {}) {
  const exposureId = "exposure-1";
  const erc20 = (tokenAddress: string, direction: "in" | "out", amountRaw: string, valueUsdAtEvent: string | null) => ({ assetType: "erc20", tokenAddress, direction, amountRaw, valueUsdAtEvent });
  const event = (id: string, eventType: string, day: number, movements: unknown[]) => ({
    id, chainId: 8453, walletAddress, eventType, eventFamily: "strategy", occurredAt: new Date(Date.UTC(2026, 0, day)),
    txHash: `0x${id}`, sequenceIndex: day, coverageStatus: "partial", confidence: "high", reasonCodes: ["missing_explicit_evidence"],
    metadataJson: { strategyExposureId: exposureId, wrapperAddress: STRATEGY_SHARE }, evidenceJson: { movements },
  });
  const events = [
    event("sdeposit", "strategy_deposit", 1, [
      erc20(HELD_WETH, "out", "1000000000000000000", "2000"), erc20(HELD_USDC, "out", "2000000000", "2000"), erc20(STRATEGY_SHARE, "in", "10", null),
    ]),
    ...(input.open ? [] : [event("swithdraw", "strategy_withdraw", 10, [
      erc20(HELD_WETH, "in", "500000000000000000", "1500"), erc20(HELD_USDC, "in", "3200000000", "3200"),
      erc20(NEW_AERO, "in", "50000000000000000000", "40"), erc20(STRATEGY_SHARE, "out", "10", null),
    ])]),
  ];
  const reward = (overrides: Record<string, unknown>) => ({
    rewardId: `reward-${String(overrides.rewardId ?? overrides.tokenAddress)}`, rewardType: "reward_claim", tokenAddress: NEW_AERO, amountRaw: "50000000000000000000", amountUsd: "40",
    ownerStatus: "strategy", linkedEntityId: exposureId, poolId: "8453:0xpool", affectsTotals: true, poolContribution: "contributes",
    coverageStatus: "full", confidence: "high", reasonCodes: [], txHash: "0xswithdraw", occurredAt: new Date(Date.UTC(2026, 0, 10)), ...overrides,
  });
  return {
    events,
    deposits: [],
    strategies: [{
      strategyExposureId: exposureId, strategyId: "strategy-1", wrapperAddress: STRATEGY_SHARE, poolId: "8453:0xpool",
      currentSharesRaw: input.open ? "10" : "0", sharesReceivedRaw: "10", sharesRedeemedRaw: input.open ? "0" : "10",
      depositedValueUsd: "4000", withdrawnValueUsd: input.open ? "0" : "4700",
      lifecycle: events.map((item) => ({ eventId: item.id, eventType: item.eventType, txHash: item.txHash, occurredAt: item.occurredAt, valueUsd: null })),
      coverageStatus: "partial", confidence: "high", reasonCodes: ["missing_explicit_evidence"],
    }],
    rewards: input.rewards?.map(reward) ?? [
      reward({}),
      reward({ rewardId: "fee", rewardType: "fee_claim", tokenAddress: HELD_USDC, amountRaw: "10000000", amountUsd: "10", txHash: "0xclaim" }),
      // A deposit's AERO is never the strategy's.
      reward({ rewardId: "deposit-aero", ownerStatus: "manual_deposit", linkedEntityId: "8453:0xpm:1", amountRaw: "7000000000000000000000" }),
    ],
    pools: [], residualInventory: [],
  } as unknown as Parameters<typeof materializeStrategyRows>[0];
}

function strategyInputs(accounting: Parameters<typeof materializeStrategyRows>[0]) {
  const [row] = materializeStrategyRows(accounting, breakEvenContext());
  return (row?.rowJson as { impermanentLossInputs: Record<string, unknown> }).impermanentLossInputs;
}

test("a closed strategy row stores its baskets, its IL at exit prices and the AERO its exposure owns", () => {
  assert.deepEqual(strategyInputs(strategyBreakEvenAccounting()), {
    entryBasket: [{ tokenAddress: HELD_WETH, amount: 1 }, { tokenAddress: HELD_USDC, amount: 2000 }],
    exitBasket: [{ tokenAddress: HELD_WETH, amount: 0.5, valueUsd: 1500 }, { tokenAddress: HELD_USDC, amount: 3200, valueUsd: 3200 }],
    hodlValueUsd: 5000,
    exitValueUsd: 4700,
    ilUsd: -300,
    ilReasonCodes: [],
    aeroClaimed: 50,
    otherIncomeUsd: 10,
    reasonCodes: [],
    rewardsUsd: 50,
    coverageStatus: "partial",
  });
});

test("an open strategy row stores its entry basket and no IL while its share value cannot be read", () => {
  const inputs = strategyInputs(strategyBreakEvenAccounting({ open: true }));
  assert.equal(inputs.ilUsd, null);
  assert.deepEqual(inputs.ilReasonCodes, ["strategy_share_value_unreadable"]);
  assert.deepEqual(inputs.entryBasket, [{ tokenAddress: HELD_WETH, amount: 1 }, { tokenAddress: HELD_USDC, amount: 2000 }]);
});

test("legacy AERO earned by a strategy is summed with AERO too", () => {
  const inputs = strategyInputs(strategyBreakEvenAccounting({ rewards: [{ tokenAddress: LEGACY_AERO, txHash: "0xclaim" }] }));
  assert.notEqual(inputs.aeroClaimed, null);
  assert.deepEqual(inputs.reasonCodes, []);
});

test("a strategy row says its rewards are not all valued when an owned AERO claim has no price", () => {
  const inputs = strategyInputs(strategyBreakEvenAccounting({ rewards: [{ amountUsd: null, priceUnavailable: true }] }));
  assert.equal(inputs.rewardsUsd, null);
  // The AERO quantity is still known.
  assert.equal(inputs.aeroClaimed, 50);
});

// Spec 018 FR-014, FR-015: asset and capital break-even inputs ----------------------------------

const BASE_USDC = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913";
const BASE_VOLATILE = "0xcbb7c0000ab88b473b1f5afd9ef808440eed33bf";

/** The break-even deposit fixture on real Base tokens: USDC and a volatile asset. */
function stableVolatileFixture(input: { withdrawals?: number; earned?: boolean } = {}) {
  const swap = (value: unknown): unknown => JSON.parse(JSON.stringify(value, (_key, item) => (item === HELD_USDC ? BASE_USDC : item === HELD_WETH ? BASE_VOLATILE : item)));
  const base = breakEvenAccounting({ withdrawals: input.withdrawals });
  const accounting = { ...base, events: swap(base.events), deposits: base.deposits.map((deposit) => ({ ...deposit, lifecycle: deposit.lifecycle })) } as typeof base;
  const rewards = base.rewards.map((reward) => ({ ...reward, sourceDomainEventId: reward.tokenAddress === NEW_AERO ? "claim1" : null }));
  const context = breakEvenContext();
  context.poolStateByPoolId.set("8453:0xpool", { poolId: "8453:0xpool", poolAddress: "0xpool", token0Address: BASE_USDC, token1Address: BASE_VOLATILE, tickSpacing: 100, feeTierBps: null });
  context.tokenMetadataByAddress.set(BASE_USDC, { tokenAddress: BASE_USDC, symbol: "USDC", decimals: 6 });
  context.tokenMetadataByAddress.set(BASE_VOLATILE, { tokenAddress: BASE_VOLATILE, symbol: "VOL", decimals: 18 });
  const earnedAero = input.earned ? {
    claimedRaw: "1000000000000000000000", heldRaw: "400000000000000000000", heldByTokenRaw: {}, reasonCodes: [],
    heldClaims: [{ claimEventId: "claim1", tokenAddress: NEW_AERO, amountRaw: "400000000000000000000" }],
    outflows: [{ eventId: "s", txHash: "0xs", occurredAt: new Date(0), purpose: "swap", tokenAddress: NEW_AERO, amountRaw: "600000000000000000000", proceedsUsd: "480", claimEventId: "claim1" }],
  } : undefined;
  return { accounting: { ...accounting, rewards, ...(earnedAero ? { earnedAero } : {}) } as Parameters<typeof materializeDepositRows>[0], context };
}

const positionInputs = (accounting: Parameters<typeof materializeDepositRows>[0], context: EngineV2MaterializationContext) =>
  (materializeDepositRows(accounting, context)[0]?.rowJson as { positionBreakEvenInputs: Record<string, unknown> }).positionBreakEvenInputs;

test("a closed USDC and volatile deposit row stores its capital, baskets and the fate of its AERO", () => {
  const { accounting, context } = stableVolatileFixture({ earned: true });
  assert.deepEqual(positionInputs(accounting, context), {
    stableAddress: BASE_USDC,
    volatileAddress: BASE_VOLATILE,
    entryUsd: 4000,
    // 0.5 volatile and 2500 USDC came out; 1 volatile and 2000 USDC went in.
    withdrawn: { stableUsd: 2500, volatile: 0.5 },
    hodl: { stableUsd: 2000, volatile: 1 },
    rewardsPriced: true,
    reasonCodes: [],
    assetReasonCodes: [],
    earnedAero: { soldAero: 600, soldProceedsUsd: 480, heldAero: 400, lockedAero: 0, unresolvedAero: 0, reasonCodes: [] },
  });
});

test("AERO a deposit claimed and locked is stored as the deposit's own, and adds up with the portfolio row", () => {
  const { accounting, context } = stableVolatileFixture({ earned: true });
  const locked = {
    ...accounting,
    earnedAero: {
      ...accounting.earnedAero!,
      heldClaims: [],
      lockedClaims: [{ claimEventId: "claim1", tokenAddress: NEW_AERO, amountRaw: "400000000000000000000" }],
      lockUnresolvedClaims: [],
    },
  };
  assert.deepEqual(positionInputs(locked, context).earnedAero, {
    soldAero: 600, soldProceedsUsd: 480, heldAero: 0, lockedAero: 400, unresolvedAero: 0, reasonCodes: [],
  });
  // One source for both screens: what the deposits lock is what the portfolio row reports as locked.
  const [portfolio] = materializePortfolioRows(locked as unknown as Parameters<typeof materializePortfolioRows>[0]);
  assert.equal((portfolio?.rowJson as { lockedAero: number }).lockedAero, 400);
});

test("AERO a deposit claimed and withdrawn from the wallet counts as sold for the deposit and for the portfolio alike", () => {
  const { accounting, context } = stableVolatileFixture({ earned: true });
  const withdrawn = {
    ...accounting,
    earnedAero: {
      ...accounting.earnedAero!,
      outflows: [
        { eventId: "s", txHash: "0xs", occurredAt: new Date(0), purpose: "swap", tokenAddress: NEW_AERO, amountRaw: "500000000000000000000", proceedsUsd: "400", claimEventId: "claim1" },
        { eventId: "w", txHash: "0xw", occurredAt: new Date(0), purpose: "cash_out", tokenAddress: NEW_AERO, amountRaw: "100000000000000000000", proceedsUsd: "30", claimEventId: "claim1" },
      ] as NonNullable<typeof accounting.earnedAero>["outflows"],
    },
  };
  // The deposit sold 600 AERO (500 by a swap, 100 withdrawn) for 430 USD in all.
  assert.deepEqual(positionInputs(withdrawn, context).earnedAero, {
    soldAero: 600, soldProceedsUsd: 430, heldAero: 400, lockedAero: 0, unresolvedAero: 0, reasonCodes: [],
  });
  // The portfolio row reports the same AERO and USD, split by what happened to it.
  const [portfolio] = materializePortfolioRows(withdrawn as unknown as Parameters<typeof materializePortfolioRows>[0]);
  const row = portfolio?.rowJson as Record<string, number>;
  assert.equal(row.soldAero + row.withdrawnAero, 600);
  assert.equal(row.soldProceedsUsd + row.withdrawnProceedsUsd, 430);
  assert.equal(row.unpricedWithdrawnAero, 0);
});

test("without a book of the earned AERO, a deposit that claimed AERO has no fate for it", () => {
  const { accounting, context } = stableVolatileFixture();
  assert.equal(positionInputs(accounting, context).earnedAero, null);
});

test("a deposit whose claimed AERO the books never saw arrive has it unresolved", () => {
  const { accounting, context } = stableVolatileFixture({ earned: true });
  const untracked = { ...accounting, earnedAero: { ...accounting.earnedAero!, heldClaims: [] } };
  assert.deepEqual(positionInputs(untracked, context).earnedAero, {
    soldAero: 600, soldProceedsUsd: 480, heldAero: 0, lockedAero: 0, unresolvedAero: 400, reasonCodes: ["earned_aero_arrival_untracked"],
  });
});

test("several exits keep the capital break-even but not the asset one", () => {
  const { accounting, context } = stableVolatileFixture({ withdrawals: 2 });
  const inputs = positionInputs(accounting, context) as { withdrawn: unknown; hodl: unknown; reasonCodes: string[]; assetReasonCodes: string[] };
  assert.deepEqual(inputs.withdrawn, { stableUsd: 2500, volatile: 0.5 });
  assert.equal(inputs.hodl, null);
  assert.deepEqual(inputs.reasonCodes, []);
  assert.deepEqual(inputs.assetReasonCodes, ["il_unavailable_multiple_exits"]);
});

test("a pair without a USD stablecoin leg stores no baskets", () => {
  const { accounting, context } = stableVolatileFixture();
  const plain = buildContext();
  for (const [address, metadata] of context.tokenMetadataByAddress) plain.tokenMetadataByAddress.set(address, metadata);
  assert.deepEqual((positionInputs(accounting, plain) as { reasonCodes: string[] }).reasonCodes, ["pair_not_stable_volatile"]);
});

test("a claim without a claim-time price makes the stored rewards incomplete for the asset break-even", () => {
  const { accounting, context } = stableVolatileFixture();
  assert.equal(positionInputs(accounting, context).rewardsPriced, true);
  const rewards = (accounting.rewards as unknown as Array<Record<string, unknown>>).map((reward) => (reward.tokenAddress === HELD_USDC ? { ...reward, amountUsd: null, priceUnavailable: true } : reward));
  assert.equal(positionInputs({ ...accounting, rewards } as typeof accounting, context).rewardsPriced, false);
});

// Spec 021 D7: a pool with AERO as one of its tokens takes its exit basket from the wrapper's Withdraw amounts.
function aeroPoolStrategy(input: { withdraws?: unknown[] | null } = {}) {
  const base = strategyBreakEvenAccounting({ rewards: [{ tokenAddress: NEW_AERO, amountRaw: "100000000000000000000", amountUsd: "100" }] });
  const erc20 = (tokenAddress: string, direction: "in" | "out", amountRaw: string, valueUsdAtEvent: string | null) => ({ assetType: "erc20", tokenAddress, direction, amountRaw, valueUsdAtEvent });
  const withdraws = input.withdraws === undefined
    ? [{ wrapperAddress: STRATEGY_SHARE, recipientIsWallet: true, logIndex: 3, amount0Raw: "1000000000000000000000", amount1Raw: "3700000000" }]
    : input.withdraws;
  const events = base.events.map((event) => event.eventType === "strategy_deposit"
    ? { ...event, evidenceJson: { movements: [erc20(NEW_AERO, "out", "2000000000000000000000", "2000"), erc20(HELD_USDC, "out", "2000000000", "2000"), erc20(STRATEGY_SHARE, "in", "10", null)] } }
    : { ...event, evidenceJson: {
      movements: [erc20(NEW_AERO, "in", "1100000000000000000000", "1100"), erc20(HELD_USDC, "in", "3700000000", "3700"), erc20(STRATEGY_SHARE, "out", "10", null)],
      ...(withdraws ? { wrapperWithdraws: withdraws } : {}),
    } });
  const context = breakEvenContext();
  context.poolStateByPoolId.set("8453:0xpool", { poolId: "8453:0xpool", poolAddress: "0xpool", token0Address: NEW_AERO, token1Address: HELD_USDC, tickSpacing: 100, feeTierBps: null });
  context.tokenMetadataByAddress.set(HELD_USDC, { tokenAddress: HELD_USDC, symbol: "USDC", decimals: 6 });
  return { accounting: { ...base, events } as typeof base, context };
}

test("an AERO pool strategy row stores the exit basket from the persisted Withdraw amounts, keeping emissions as rewards", () => {
  const { accounting, context } = aeroPoolStrategy();
  const [row] = materializeStrategyRows(accounting, context);
  const inputs = (row?.rowJson as { impermanentLossInputs: Record<string, unknown> }).impermanentLossInputs;
  assert.deepEqual(inputs.exitBasket, [{ tokenAddress: NEW_AERO, amount: 1000, valueUsd: 1000 }, { tokenAddress: HELD_USDC, amount: 3700, valueUsd: 3700 }]);
  assert.equal(inputs.ilUsd, 700);
  assert.deepEqual(inputs.ilReasonCodes, []);
  // The 100 AERO of emissions stay the exposure's reward.
  assert.equal(inputs.aeroClaimed, 100);
});

test("an AERO pool strategy row analyzed before the amounts were persisted asks for a new analysis", () => {
  const { accounting, context } = aeroPoolStrategy({ withdraws: null });
  const [row] = materializeStrategyRows(accounting, context);
  const inputs = (row?.rowJson as { impermanentLossInputs: Record<string, unknown> }).impermanentLossInputs;
  assert.equal(inputs.ilUsd, null);
  assert.deepEqual(inputs.ilReasonCodes, ["strategy_exit_amounts_not_materialized"]);
  // An analysis that found no Withdraw log is not the same as a row that never looked.
  const none = aeroPoolStrategy({ withdraws: [] });
  const noneInputs = (materializeStrategyRows(none.accounting, none.context)[0]?.rowJson as { impermanentLossInputs: Record<string, unknown> }).impermanentLossInputs;
  assert.deepEqual(noneInputs.ilReasonCodes, ["strategy_exit_basket_unresolved"]);
});
