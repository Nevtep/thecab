import assert from "node:assert/strict";
import test from "node:test";

import {
  buildOverviewRangeRewards,
  revalueAnalyzedSnapshotRows,
  splitAnalyzedOverviewRewards,
  sumAnalyzedOverviewRewardTotals,
} from "@/server/overview/getRecentOverview";
import {
  buildIdleBalancesByDay,
  buildOverviewDeployedSnapshotsFromEngineV2,
  mergeAnalyzedPerformanceSnapshotRows,
  shouldExcludeLedgerEventFromOverviewUi,
  shouldPreserveAnalyzedPortfolioSnapshot,
} from "@/server/overview/overview.repository";

test("sumAnalyzedOverviewRewardTotals counts position and governance rewards, not unowned ones", () => {
  const rows = [
    { usdValueAtClaim: 1200.5, rewardType: "strategy_reward", owner: { status: "strategy" } },
    { usdValueAtClaim: "300", rewardType: "manual_reward", owner: { status: "manual_deposit" } },
    { usdValueAtClaim: 99, rewardType: "fee_claim", owner: { status: "manual_deposit" } },
    { usdValueAtClaim: 42, rewardType: "governance_fee", owner: { status: "governance" } },
    { usdValueAtClaim: 7000, rewardType: "reward_claim", owner: { status: "unresolved" } },
    { usdValueAtClaim: 8000, rewardType: "reward_claim", owner: { status: "excluded" } },
  ];
  assert.equal(sumAnalyzedOverviewRewardTotals(rows), 1641.5);
  assert.deepEqual(splitAnalyzedOverviewRewards(rows), {
    emissionsUsd: 1500.5,
    tradingFeesUsd: 99,
    governanceUsd: 42,
    unidentifiedUsd: 0,
  });
  assert.equal(splitAnalyzedOverviewRewards(null), null);
});

test("sumAnalyzedOverviewRewardTotals returns null when no analyzed reward rows exist", () => {
  assert.equal(sumAnalyzedOverviewRewardTotals(null), null);
});

test("mergeAnalyzedPerformanceSnapshotRows prefers analyzed idle scope values for daily snapshots", () => {
  const rows = mergeAnalyzedPerformanceSnapshotRows([
    {
      capturedAt: new Date("2026-05-20T00:00:00.000Z"),
      scope: "portfolio",
      valueUsd: "330624.03",
      metadataJson: {
        idleValueUsd: "9000",
        rewardValueUsd: 11527.44,
      },
    },
    {
      capturedAt: new Date("2026-05-20T00:00:00.000Z"),
      scope: "idle",
      valueUsd: "14781.61",
      metadataJson: {
        tokens: [{ tokenAddress: "0x940181a94a35a4569e4529a3cdfb74e38fd98631", symbol: "AERO" }],
      },
    },
  ]);

  assert.equal(rows.length, 1);
  assert.deepEqual(rows[0], {
    capturedAt: new Date("2026-05-20T00:00:00.000Z"),
    totalValueUsd: "330624.03",
    deployedValueUsd: "315842.42",
    idleValueUsd: "14781.61",
    metadataJson: {
      idleValueUsd: "9000",
      rewardValueUsd: 11527.44,
      idleTokens: [{ tokenAddress: "0x940181a94a35a4569e4529a3cdfb74e38fd98631", symbol: "AERO" }],
      snapshotKind: "analysis_engine_daily",
      source: "analyzed_history",
    },
  });
});

test("buildOverviewDeployedSnapshotsFromEngineV2 seeds balances from events before the requested range", () => {
  const rows = buildOverviewDeployedSnapshotsFromEngineV2({
    depositRows: [
      {
        token0Address: "0x4200000000000000000000000000000000000006",
        token1Address: null,
        lifecycle: [
          {
            id: "deposit-1",
            sequenceIndex: 0,
            eventType: "mint_position",
            occurredAt: "2026-01-01T12:00:00.000Z",
            txHash: "0x1",
            logIndex: 0,
            blockNumber: 0,
            usdValue: 200,
            signedTokenDeltas: [
              {
                tokenAddress: "0x4200000000000000000000000000000000000006",
                symbol: "WETH",
                direction: "out",
                amountRaw: "1000000000000000000",
                amountFormatted: "1",
                usdValue: 200,
                priceSource: "event",
              },
            ],
            priceSource: "event",
            confidence: "high",
            inferredActionId: null,
            coverageReasonCodes: [],
            metadata: {},
          },
        ],
      },
    ],
    strategyRows: [],
    priceRows: [
      {
        tokenAddress: "0x4200000000000000000000000000000000000006",
        priceUsd: "200",
        pricedAt: new Date("2026-01-01T00:00:00.000Z"),
      },
    ],
    startAt: new Date("2026-01-15T00:00:00.000Z"),
    endAt: new Date("2026-01-20T00:00:00.000Z"),
  });

  assert.equal(rows.at(0)?.deployedValueUsd, "200");
  assert.equal(rows.at(-1)?.deployedValueUsd, "200");
  assert.deepEqual(rows.at(-1)?.metadataJson.underlyingTokenBalances, [
    {
      tokenAddress: "0x4200000000000000000000000000000000000006",
      amount: 1,
      valueUsd: 200,
    },
  ]);
});

test("buildOverviewDeployedSnapshotsFromEngineV2 can reverse-walk from current balances", () => {
  const rows = buildOverviewDeployedSnapshotsFromEngineV2({
    depositRows: [
      {
        token0Address: "0x4200000000000000000000000000000000000006",
        token1Address: null,
        lifecycle: [
          {
            id: "deposit-1",
            sequenceIndex: 0,
            eventType: "mint_position",
            occurredAt: "2026-06-10T12:00:00.000Z",
            txHash: "0x1",
            logIndex: 0,
            blockNumber: 0,
            usdValue: 200,
            signedTokenDeltas: [
              {
                tokenAddress: "0x4200000000000000000000000000000000000006",
                symbol: "WETH",
                direction: "out",
                amountRaw: "1000000000000000000",
                amountFormatted: "1",
                usdValue: 200,
                priceSource: "event",
              },
            ],
            priceSource: "event",
            confidence: "high",
            inferredActionId: null,
            coverageReasonCodes: [],
            metadata: {},
          },
          {
            id: "withdraw-1",
            sequenceIndex: 1,
            eventType: "withdraw",
            occurredAt: "2026-06-20T12:00:00.000Z",
            txHash: "0x2",
            logIndex: 1,
            blockNumber: 0,
            usdValue: 100,
            signedTokenDeltas: [
              {
                tokenAddress: "0x4200000000000000000000000000000000000006",
                symbol: "WETH",
                direction: "in",
                amountRaw: "500000000000000000",
                amountFormatted: "0.5",
                usdValue: 100,
                priceSource: "event",
              },
            ],
            priceSource: "event",
            confidence: "high",
            inferredActionId: null,
            coverageReasonCodes: [],
            metadata: {},
          },
        ],
      },
    ],
    strategyRows: [],
    priceRows: [
      {
        tokenAddress: "0x4200000000000000000000000000000000000006",
        priceUsd: "200",
        pricedAt: new Date("2026-06-10T00:00:00.000Z"),
      },
      {
        tokenAddress: "0x4200000000000000000000000000000000000006",
        priceUsd: "210",
        pricedAt: new Date("2026-06-20T12:00:00.000Z"),
      },
    ],
    startAt: new Date("2026-06-19T00:00:00.000Z"),
    endAt: new Date("2026-06-20T23:59:59.999Z"),
    currentTokenBalances: [
      {
        tokenAddress: "0x4200000000000000000000000000000000000006",
        amount: 0.5,
      },
    ],
  });

  assert.equal(rows.at(-1)?.deployedValueUsd, "105");
  // The close of the 19th is 12 hours from the next price and 10 days from the earlier one.
  assert.equal(rows.at(0)?.deployedValueUsd, "210");
});

test("shouldPreserveAnalyzedPortfolioSnapshot keeps analysis snapshots from recent overwrite", () => {
  assert.equal(shouldPreserveAnalyzedPortfolioSnapshot({
    existingMetadataJson: { snapshotKind: "analysis_engine_daily" },
    nextMetadataJson: { snapshotKind: "range_bucket" },
  }), true);
  assert.equal(shouldPreserveAnalyzedPortfolioSnapshot({
    existingMetadataJson: { snapshotKind: "range_bucket" },
    nextMetadataJson: { snapshotKind: "analysis_engine_daily" },
  }), false);
});

test("shouldExcludeLedgerEventFromOverviewUi hides suspicious phishing transfer rows by default", () => {
  assert.equal(shouldExcludeLedgerEventFromOverviewUi({ excludeFromUiDefault: true }), true);
  assert.equal(shouldExcludeLedgerEventFromOverviewUi({ excludeFromUiDefault: false }), false);
  assert.equal(shouldExcludeLedgerEventFromOverviewUi({}), false);
});
test("buildOverviewDeployedSnapshotsFromEngineV2 values each day with the positions open that day", () => {
  const weth = "0x4200000000000000000000000000000000000006";
  const usdc = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913";
  const delta = (tokenAddress: string, direction: "in" | "out", amountFormatted: string) => ({ tokenAddress, direction, amountFormatted });
  const event = (eventType: string, day: string, signedTokenDeltas: unknown[]) => ({
    eventType, occurredAt: `${day}T12:00:00.000Z`, signedTokenDeltas,
  });
  const rows = buildOverviewDeployedSnapshotsFromEngineV2({
    depositRows: [
      {
        token0Address: weth,
        token1Address: usdc,
        status: "closed",
        closedAt: "2026-06-12T12:00:00.000Z",
        lifecycle: [
          event("mint_position", "2026-06-10", [delta(usdc, "out", "1000")]),
          event("collect_fees", "2026-06-11", [delta(usdc, "in", "10")]),
          // The pool returns a different mix than the one deposited.
          event("withdraw", "2026-06-12", [delta(weth, "in", "2"), delta(usdc, "in", "100")]),
        ],
      },
    ] as never,
    strategyRows: [],
    priceRows: [
      { tokenAddress: weth, priceUsd: "500", pricedAt: new Date("2026-06-10T00:00:00.000Z") },
      { tokenAddress: usdc, priceUsd: "1", pricedAt: new Date("2026-06-10T00:00:00.000Z") },
    ],
    startAt: new Date("2026-06-09T00:00:00.000Z"),
    endAt: new Date("2026-06-13T23:59:59.999Z"),
    currentTokenBalances: [{ tokenAddress: weth, amount: 1 }],
  });

  assert.deepEqual(rows.map((row) => Number(row.deployedValueUsd)), [0, 1000, 1000, 0, 500]);
});

test("buildOverviewRangeRewards keeps owned rewards inside the range only", () => {
  const range = { startAt: new Date("2026-11-07T00:00:00.000Z"), endAt: new Date("2026-12-07T00:00:00.000Z") };
  const row = (occurredAt: string, usdValueAtClaim: string, status = "manual_deposit", rewardType = "emission") =>
    ({ occurredAt, usdValueAtClaim, rewardType, owner: { status } });

  const rewards = buildOverviewRangeRewards({
    ...range,
    rows: [
      row("2026-10-01T00:00:00.000Z", "30000"),
      row("2026-11-10T00:00:00.000Z", "100"),
      row("2026-11-11T00:00:00.000Z", "20", "strategy"),
      row("2026-11-12T00:00:00.000Z", "7", "manual_deposit", "fee"),
      row("2026-11-13T00:00:00.000Z", "9", "governance"),
    ],
  });

  assert.equal(rewards?.totalUsd, 136);
  assert.equal(rewards?.rewardRows.length, 4);
  assert.equal(buildOverviewRangeRewards({ ...range, rows: [] }), null);
});

test("buildIdleBalancesByDay adds the wallet movements forward and ends on current balances", () => {
  const balances = buildIdleBalancesByDay({
    dayRows: ["2026-11-03", "2026-11-04", "2026-11-05"],
    movements: [
      { tokenAddress: "0xusdc", dayUtc: "2026-10-01", signedAmount: 100 },
      { tokenAddress: "0xusdc", dayUtc: "2026-11-04", signedAmount: 55_000 },
      { tokenAddress: "0xusdc", dayUtc: "2026-11-05", signedAmount: -55_000 },
    ],
    currentBalances: new Map([["0xusdc", 101]]),
  });

  assert.equal(balances.get("2026-11-03")?.get("0xusdc"), 100);
  assert.equal(balances.get("2026-11-04")?.get("0xusdc"), 55_100);
  assert.equal(balances.get("2026-11-05")?.get("0xusdc"), 101);
});

test("revalueAnalyzedSnapshotRows keeps a token's stored value when the chart has no price series for it", () => {
  const [row] = revalueAnalyzedSnapshotRows({
    chainId: 8453,
    currentBucketTimestamp: "2026-11-05T00:00:00.000Z",
    granularity: "day",
    historicalPriceLookup: new Map(),
    latestHistoricalPriceLookup: new Map(),
    currentPriceLookup: new Map(),
    rows: [{
      capturedAt: new Date("2026-11-04T00:00:00.000Z"),
      totalValueUsd: null,
      deployedValueUsd: "40",
      idleValueUsd: "7",
      metadataJson: {
        underlyingTokenBalances: [{ tokenAddress: "0x940181a94a35a4569e4529a3cdfb74e38fd98631", amount: 100, valueUsd: 40 }],
        idleTokens: [{ tokenAddress: "0x940181a94a35a4569e4529a3cdfb74e38fd98631", symbol: "AERO", balanceFormatted: 20, valueUsd: 7 }],
      },
    }],
  });

  assert.equal(Number(row?.deployedValueUsd), 40);
  assert.equal(Number(row?.idleValueUsd), 7);
});

test("buildOverviewDeployedSnapshotsFromEngineV2 counts what migrated positions and transferred shares hold", () => {
  const usdc = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913";
  const held = (amountFormatted: string) => [{ tokenAddress: usdc, amountFormatted }];
  const rows = buildOverviewDeployedSnapshotsFromEngineV2({
    depositRows: [{
      token0Address: usdc,
      token1Address: usdc,
      status: "open",
      closedAt: null,
      lifecycle: [{ eventType: "transfer_in", occurredAt: "2026-06-10T12:00:00.000Z", signedTokenDeltas: [], heldTokenDeltas: held("100") }],
    }] as never,
    strategyRows: [{
      wrapperAddress: "0xwrapper",
      status: "active",
      lifecycle: [{
        eventType: "strategy_baseline_transfer_in", occurredAt: "2026-06-11T12:00:00.000Z",
        tokenDeltas: [{ tokenAddress: "0xwrapper", direction: "in", amountFormatted: "1" }], heldTokenDeltas: held("40"),
      }],
    }] as never,
    priceRows: [{ tokenAddress: usdc, priceUsd: "1", pricedAt: new Date("2026-06-09T00:00:00.000Z") }],
    startAt: new Date("2026-06-09T00:00:00.000Z"),
    endAt: new Date("2026-06-11T23:59:59.999Z"),
  });

  assert.deepEqual(rows.map((row) => Number(row.deployedValueUsd)), [0, 100, 140]);
});

test("the last day keeps the basic positions the live balances do not cover", () => {
  const token = "0x4200000000000000000000000000000000000006";
  const deposit = (tokenId: string | null, amountFormatted: string) => ({
    tokenId,
    status: "open_active" as const,
    token0Address: token,
    token1Address: null,
    lifecycle: [{
      eventType: "mint_position",
      occurredAt: "2026-01-01T12:00:00.000Z",
      signedTokenDeltas: [{ tokenAddress: token, direction: "out", amountFormatted }],
    }],
  });

  const rows = buildOverviewDeployedSnapshotsFromEngineV2({
    depositRows: [deposit(null, "2"), deposit("7", "5")] as never,
    strategyRows: [],
    priceRows: [{ tokenAddress: token, priceUsd: "100", pricedAt: new Date("2026-01-01T00:00:00.000Z") }],
    startAt: new Date("2026-01-01T00:00:00.000Z"),
    endAt: new Date("2026-01-02T00:00:00.000Z"),
    currentTokenBalances: [{ tokenAddress: token, amount: 4 }] as never,
  });

  // Day one: both at entry quantities. Last day: live 4 plus the basic 2.
  assert.deepEqual(rows.map((row) => Number(row.deployedValueUsd)), [700, 600]);
});

test("a basic pool read live replaces its entry quantities on the last day", () => {
  const token = "0x4200000000000000000000000000000000000006";
  const readLive = "0x00000000000000000000000000000000000000b1";
  const notRead = "0x00000000000000000000000000000000000000b2";
  const deposit = (pool: string, amountFormatted: string) => ({
    tokenId: null,
    poolId: `8453:${pool}`,
    status: "open_active" as const,
    token0Address: token,
    token1Address: null,
    lifecycle: [{
      eventType: "mint_position",
      occurredAt: "2026-01-01T12:00:00.000Z",
      signedTokenDeltas: [{ tokenAddress: token, direction: "out", amountFormatted }],
    }],
  });

  const rows = buildOverviewDeployedSnapshotsFromEngineV2({
    depositRows: [deposit(readLive, "2"), deposit(notRead, "5")] as never,
    strategyRows: [],
    priceRows: [{ tokenAddress: token, priceUsd: "100", pricedAt: new Date("2026-01-01T00:00:00.000Z") }],
    startAt: new Date("2026-01-01T00:00:00.000Z"),
    endAt: new Date("2026-01-02T00:00:00.000Z"),
    currentTokenBalances: [{ tokenAddress: token, amount: 3 }] as never,
    liveBasicPoolAddresses: [readLive],
  });

  // Last day: live 3 stands for the first pool; the unread pool keeps its 5.
  assert.deepEqual(rows.map((row) => Number(row.deployedValueUsd)), [700, 800]);
});

test("strategy shares sent by transfer take what they held out of the deployed history", () => {
  const usdc = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913";
  const held = (amountFormatted: string) => [{ tokenAddress: usdc, amountFormatted }];
  const rows = buildOverviewDeployedSnapshotsFromEngineV2({
    depositRows: [],
    strategyRows: [{
      wrapperAddress: "0xwrapper",
      status: "active",
      lifecycle: [
        { eventType: "strategy_baseline_transfer_in", occurredAt: "2026-06-10T12:00:00.000Z", tokenDeltas: [], heldTokenDeltas: held("100") },
        { eventType: "strategy_share_redeem", occurredAt: "2026-06-11T12:00:00.000Z", tokenDeltas: [{ tokenAddress: "0xwrapper", direction: "out", amountFormatted: "1" }], heldTokenDeltas: held("40") },
      ],
    }] as never,
    priceRows: [{ tokenAddress: usdc, priceUsd: "1", pricedAt: new Date("2026-06-09T00:00:00.000Z") }],
    startAt: new Date("2026-06-10T00:00:00.000Z"),
    endAt: new Date("2026-06-11T23:59:59.999Z"),
  });

  assert.deepEqual(rows.map((row) => Number(row.deployedValueUsd)), [100, 60]);
});
