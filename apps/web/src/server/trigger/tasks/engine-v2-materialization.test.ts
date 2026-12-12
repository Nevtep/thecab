import assert from "node:assert/strict";
import test from "node:test";

import { runChronologicalAccounting } from "@/server/analysis/engine-v2/accounting";
import { emptyMaterializationContext } from "@/server/analysis/engine-v2/materializers/load-materialization-context";
import {
  buildGaugePoolIdByGaugeAddress,
  hydrateAccountingInputWithPersistedPrices,
  shareArrivalValuesUsd,
  runEngineV2AccountChronological,
  runEngineV2MaterializeReadModels,
} from "./engine-v2-materialization.task";

const payload = {
  chainId: 8453,
  walletAddress: "0x0000000000000000000000000000000000000001",
  mode: "fixture",
};

const events = [
  {
    id: "newer",
    chainId: 8453,
    walletAddress: payload.walletAddress,
    eventType: "cash_in",
    eventFamily: "cashflow",
    occurredAt: new Date("2026-01-02T00:00:00.000Z"),
    txHash: "0x2",
    sequenceIndex: 1,
    coverageStatus: "full",
    confidence: "high",
    reasonCodes: [],
    evidenceJson: { movements: [{ direction: "in", tokenAddress: "0x00000000000000000000000000000000000000aa", amountRaw: "1" }] },
  },
  {
    id: "older",
    chainId: 8453,
    walletAddress: payload.walletAddress,
    eventType: "cash_in",
    eventFamily: "cashflow",
    occurredAt: new Date("2026-01-01T00:00:00.000Z"),
    txHash: "0x1",
    sequenceIndex: 0,
    coverageStatus: "full",
    confidence: "high",
    reasonCodes: [],
    evidenceJson: { movements: [{ direction: "in", tokenAddress: "0x00000000000000000000000000000000000000aa", amountRaw: "1" }] },
  },
];

test("runEngineV2AccountChronological accounts loaded events in chronological order", async () => {
  const persisted: unknown[] = [];
  let accountingPayload: Record<string, unknown> | null = null;
  const result = await runEngineV2AccountChronological(payload, {
    loadAccountingInput: async () => ({
      events: [
        ...events,
        {
          id: "gov-managed",
          chainId: 8453,
          walletAddress: payload.walletAddress,
          eventType: "governance_deposit_managed",
          eventFamily: "governance",
          occurredAt: new Date("2026-01-03T00:00:00.000Z"),
          txHash: "0x3",
          sequenceIndex: 2,
          coverageStatus: "full",
          confidence: "high",
          reasonCodes: [],
          metadataJson: {
            votingEscrowAddress: "0x00000000000000000000000000000000000000aa",
            lockTokenId: "113464",
            managedTokenId: "10298",
          },
        },
        {
          id: "gov-claim",
          chainId: 8453,
          walletAddress: payload.walletAddress,
          eventType: "governance_fee_claim",
          eventFamily: "governance",
          occurredAt: new Date("2026-01-04T00:00:00.000Z"),
          txHash: "0x4",
          sequenceIndex: 3,
          coverageStatus: "partial",
          confidence: "medium",
          reasonCodes: ["missing_distributor_pool_link"],
          metadataJson: {
            rewardId: "claim:0",
            rewardType: "governance_fee",
            lockTokenId: "113464",
            amountRaw: "100",
            amountUsd: "5",
            itemIndex: 0,
          },
        },
      ],
      links: [
        { domainEventId: "gov-managed", entityType: "governance_lock", entityId: "lock-113464" },
        { domainEventId: "gov-claim", entityType: "governance_lock", entityId: "lock-113464" },
      ],
    }),
    loadMaterializationContext: async () => emptyMaterializationContext(),
    persistAccounting: async (input) => {
      accountingPayload = input as unknown as Record<string, unknown>;
    },
    persistRows: async ({ rows }) => {
      persisted.push(...rows);
    },
    trigger: async () => undefined,
  });
  const persistedAccounting = accountingPayload as {
    governance?: { locks?: unknown[]; managedLinks?: unknown[] };
    rewards?: unknown[];
  } | null;

  assert.equal(result.eventCount, 4);
  assert.equal(result.cashFlowCount, 2);
  assert.ok(Array.isArray(persistedAccounting?.governance?.locks));
  assert.equal(persistedAccounting?.governance?.managedLinks?.length, 1);
  assert.equal(persistedAccounting?.rewards?.length, 1);
  assert.ok(persisted.length > 0);
});

test("runEngineV2MaterializeReadModels persists rows and reports surface counts", async () => {
  const persisted: unknown[] = [];
  const result = await runEngineV2MaterializeReadModels(payload, {
    loadAccountingInput: async () => ({ events }),
    loadMaterializationContext: async () => emptyMaterializationContext(),
    persistRows: async ({ rows }) => {
      persisted.push(...rows);
    },
    finalizeRun: async () => undefined as never,
  });

  assert.equal(result.bySurface.activity, 2);
  assert.equal(persisted.length, result.rowCount);
});

test("runEngineV2MaterializeReadModels can finalize from already-persisted rows without reloading accounting", async () => {
  const finalizeCalls: Array<Record<string, unknown>> = [];

  const result = await runEngineV2MaterializeReadModels({
    ...payload,
    analysisRunId: "00000000-0000-4000-8000-000000000001",
    rowsAlreadyPersisted: true,
  }, {
    updateRunProgress: async () => ({ } as never),
    loadAccountingInput: async () => {
      throw new Error("should not reload accounting");
    },
    loadMaterializedRowStats: async () => ({
      rowCount: 2,
      bySurface: { activity: 2 },
      coverage: "full",
      coverageReasonsJson: [],
    }),
    finalizeRun: async (input) => {
      finalizeCalls.push(input as unknown as Record<string, unknown>);
      return undefined as never;
    },
  });

  assert.equal(result.rowCount, 2);
  assert.equal(result.bySurface.activity, 2);
  assert.equal(finalizeCalls.length, 1);
});

test("hydrateAccountingInputWithPersistedPrices carries historical pricing into deposit, strategy, and reward projections", () => {
  const occurredAt = new Date("2026-01-01T00:00:00.000Z");
  const accountingInput = hydrateAccountingInputWithPersistedPrices({
    accountingInput: {
      events: [
        {
          id: "deposit-open",
          chainId: 8453,
          walletAddress: payload.walletAddress,
          eventType: "manual_position_created",
          eventFamily: "deposit",
          occurredAt,
          txHash: "0xdep",
          sequenceIndex: 0,
          coverageStatus: "partial",
          confidence: "medium",
          reasonCodes: ["missing_historical_price"],
          metadataJson: {
            depositId: "dep-1",
            tokenId: "1",
            poolId: "8453:0xpool",
          },
          evidenceJson: {
            movements: [
              { assetType: "erc20", direction: "out", tokenAddress: "0x00000000000000000000000000000000000000aa", amountRaw: "1000000000000000000", valueUsdAtEvent: null },
              { assetType: "erc20", direction: "out", tokenAddress: "0x00000000000000000000000000000000000000bb", amountRaw: "100000000", valueUsdAtEvent: null },
              { assetType: "erc721", direction: "in", tokenAddress: "0x00000000000000000000000000000000000000cc", tokenId: "1", amountRaw: "1", valueUsdAtEvent: null },
            ],
          },
        },
        {
          id: "strategy-open",
          chainId: 8453,
          walletAddress: payload.walletAddress,
          eventType: "strategy_deposit",
          eventFamily: "strategy",
          occurredAt,
          txHash: "0xstrat",
          sequenceIndex: 1,
          coverageStatus: "partial",
          confidence: "medium",
          reasonCodes: ["missing_historical_price"],
          metadataJson: {
            strategyExposureId: "strategy-1",
            wrapperAddress: "0x00000000000000000000000000000000000000dd",
            poolId: "8453:0xpool",
          },
          evidenceJson: {
            movements: [
              { assetType: "erc20", direction: "out", tokenAddress: "0x00000000000000000000000000000000000000aa", amountRaw: "500000000000000000", valueUsdAtEvent: null },
              { assetType: "erc20", direction: "in", tokenAddress: "0x00000000000000000000000000000000000000dd", amountRaw: "1000", valueUsdAtEvent: null },
              { assetType: "erc20", direction: "internal", tokenAddress: "0x00000000000000000000000000000000000000aa", amountRaw: "500000000000000000", valueUsdAtEvent: null },
            ],
          },
        },
        {
          id: "strategy-reward",
          chainId: 8453,
          walletAddress: payload.walletAddress,
          eventType: "strategy_reward_claim",
          eventFamily: "strategy",
          occurredAt,
          txHash: "0xreward",
          sequenceIndex: 2,
          coverageStatus: "partial",
          confidence: "medium",
          reasonCodes: ["missing_historical_price"],
          metadataJson: {
            strategyExposureId: "strategy-1",
            tokenAddress: "0x00000000000000000000000000000000000000ee",
            amountRaw: "5000000000000000000",
          },
          evidenceJson: {
            movements: [
              { assetType: "erc20", direction: "in", tokenAddress: "0x00000000000000000000000000000000000000ee", amountRaw: "5000000000000000000", valueUsdAtEvent: null },
            ],
          },
        },
      ],
      links: [],
    },
    tokenMetadataRows: [
      { tokenAddress: "0x00000000000000000000000000000000000000aa", decimals: 18 },
      { tokenAddress: "0x00000000000000000000000000000000000000bb", decimals: 6 },
      { tokenAddress: "0x00000000000000000000000000000000000000ee", decimals: 18 },
    ],
    pricePointRows: [
      { tokenAddress: "0x00000000000000000000000000000000000000aa", pricedAt: occurredAt, priceUsd: "2500" },
      { tokenAddress: "0x00000000000000000000000000000000000000bb", pricedAt: occurredAt, priceUsd: "1" },
      { tokenAddress: "0x00000000000000000000000000000000000000ee", pricedAt: occurredAt, priceUsd: "2" },
    ],
  });

  const accounting = runChronologicalAccounting(accountingInput);

  assert.equal(accounting.events[0]?.metadataJson?.valueUsd, "2600");
  assert.equal(accounting.events[1]?.metadataJson?.valueUsd, "1250");
  assert.equal(accounting.events[2]?.metadataJson?.amountUsd, "10");
  assert.equal(accounting.deposits[0]?.openedValueUsd, "2600");
  assert.equal(accounting.strategies[0]?.depositedValueUsd, "1250");
  assert.equal(accounting.rewards[0]?.amountUsd, "10");
  assert.equal(
    (accounting.events[1]?.evidenceJson as { movements?: Array<{ direction?: string; valueUsdAtEvent?: string | null }> })?.movements?.find((movement) => movement.direction === "out")?.valueUsdAtEvent,
    "1250",
  );
  assert.equal(
    (accounting.events[1]?.evidenceJson as { movements?: Array<{ direction?: string; valueUsdAtEvent?: string | null }> })?.movements?.find((movement) => movement.direction === "internal")?.valueUsdAtEvent ?? null,
    null,
  );
});

test("buildGaugePoolIdByGaugeAddress falls back to gauge lifecycle events when protocol metadata is missing", () => {
  const result = buildGaugePoolIdByGaugeAddress({
    chainId: 8453,
    rewardClaimGaugeAddresses: ["0x519BbD1dd8C6a94c46080e24F316c14Ee758C025"],
    protocolGaugeRows: [],
    eventGaugeRows: [
      {
        gaugeAddress: "0x519bbd1dd8c6a94c46080e24f316c14ee758c025",
        poolId: "8453:0xcdac0d6c6c59727a65f871236188350531885c43",
        poolAddress: "0xcdac0d6c6c59727a65f871236188350531885c43",
      },
    ],
  });

  assert.equal(
    result.get("0x519bbd1dd8c6a94c46080e24f316c14ee758c025"),
    "8453:0xcdac0d6c6c59727a65f871236188350531885c43",
  );
});

test("buildGaugePoolIdByGaugeAddress keeps protocol metadata as the primary source", () => {
  const result = buildGaugePoolIdByGaugeAddress({
    chainId: 8453,
    rewardClaimGaugeAddresses: ["0x4f09bab2f0e15e2a078a227fe1537665f55b8360"],
    protocolGaugeRows: [
      {
        address: "0x4f09bab2f0e15e2a078a227fe1537665f55b8360",
        metadataJson: {
          poolId: "8453:0x6cdcb1c4a4d1c3c6d054b27ac5b77e89eafb971d",
        },
      },
    ],
    eventGaugeRows: [
      {
        gaugeAddress: "0x4f09bab2f0e15e2a078a227fe1537665f55b8360",
        poolId: "8453:0xdeadbeefdeadbeefdeadbeefdeadbeefdeadbeef",
        poolAddress: "0xdeadbeefdeadbeefdeadbeefdeadbeefdeadbeef",
      },
    ],
  });

  assert.equal(
    result.get("0x4f09bab2f0e15e2a078a227fe1537665f55b8360"),
    "8453:0x6cdcb1c4a4d1c3c6d054b27ac5b77e89eafb971d",
  );
});

test("buildGaugePoolIdByGaugeAddress ignores legacy UUID pool ids from lifecycle metadata when a pool address is available", () => {
  const result = buildGaugePoolIdByGaugeAddress({
    chainId: 8453,
    rewardClaimGaugeAddresses: ["0x519BbD1dd8C6a94c46080e24F316c14Ee758C025"],
    protocolGaugeRows: [],
    eventGaugeRows: [
      {
        gaugeAddress: "0x519bbd1dd8c6a94c46080e24f316c14ee758c025",
        poolId: "6dc17ba3-94d8-4f42-8f2b-e3424ae519f0",
        poolAddress: "0x70acdf2ad0bf2402c957154f944c19ef4e1cbae1",
      },
    ],
  });

  assert.equal(
    result.get("0x519bbd1dd8c6a94c46080e24f316c14ee758c025"),
    "8453:0x70acdf2ad0bf2402c957154f944c19ef4e1cbae1",
  );
});

const ALL_SURFACES = ["activity", "balance_check", "deposits", "governance", "pools", "portfolio", "residuals", "rewards", "strategies"];

async function publishedScopes(loaded: typeof events) {
  const published: Array<{ recomputed?: { chainId: number; walletAddress: string; surfaces: readonly string[] } }> = [];
  const deps = {
    loadAccountingInput: async () => ({ events: loaded }),
    persistAccounting: async () => undefined,
    loadMaterializationContext: async () => emptyMaterializationContext(),
    persistRows: async (input: (typeof published)[number]) => { published.push(input); },
    trigger: async () => undefined,
  };
  await runEngineV2AccountChronological(payload, deps);
  await runEngineV2MaterializeReadModels(payload, deps);
  return published.map((item) => item.recomputed && {
    ...item.recomputed, surfaces: [...item.recomputed.surfaces].sort(),
  });
}

test("both publications declare every surface they recomputed for the wallet", async () => {
  const scope = { chainId: payload.chainId, walletAddress: payload.walletAddress, surfaces: ALL_SURFACES };
  assert.deepEqual(await publishedScopes(events), [scope, scope]);
});

test("a run that loaded no events declares nothing to clear", async () => {
  assert.deepEqual(await publishedScopes([]), [undefined, undefined]);
});

test("hydrateAccountingInputWithPersistedPrices values a reward from its own token, not from other inflows", () => {
  const occurredAt = new Date("2026-09-11T00:00:00.000Z");
  const aero = "0x00000000000000000000000000000000000000aa";
  const usdc = "0x00000000000000000000000000000000000000bb";
  const one = "1000000000000000000";
  const event = (id: string, tokenAddress: string) => ({
    id, chainId: 8453, walletAddress: payload.walletAddress, eventType: "strategy_reward_claim", eventFamily: "strategy",
    occurredAt, txHash: id, sequenceIndex: 0, coverageStatus: "full", confidence: "high", reasonCodes: [],
    metadataJson: { tokenAddress, amountRaw: one },
    evidenceJson: { movements: [
      { assetType: "erc20", direction: "in", tokenAddress: aero, amountRaw: one },
      { assetType: "erc20", direction: "in", tokenAddress: usdc, amountRaw: "3500000000" },
    ] },
  });
  const hydrated = hydrateAccountingInputWithPersistedPrices({
    accountingInput: { events: [event("priced", aero), event("unpriced", "0x00000000000000000000000000000000000000cc")], links: [] },
    tokenMetadataRows: [
      { tokenAddress: aero, decimals: 18 },
      { tokenAddress: usdc, decimals: 6 },
    ] as never,
    pricePointRows: [
      { tokenAddress: aero, priceUsd: "0.4", pricedAt: occurredAt },
      { tokenAddress: usdc, priceUsd: "1", pricedAt: occurredAt },
    ] as never,
  });
  const [priced, unpriced] = hydrated.events.map((item) => item.metadataJson as Record<string, unknown>);

  assert.equal(Number(priced?.amountUsd), 0.4);
  assert.equal(Number(priced?.valueUsd), 0.4);
  assert.equal(Number(priced?.valueUsdAtEvent), 0.4);
  assert.equal(unpriced?.amountUsd, undefined);
  assert.equal(unpriced?.valueUsd, undefined);
});

test("a movement priced only by a quote far from the transfer is marked as stale; a near quote is not", () => {
  const occurredAt = new Date("2026-09-11T00:00:00.000Z");
  const aero = "0x00000000000000000000000000000000000000aa";
  const event = {
    id: "send", chainId: 8453, walletAddress: payload.walletAddress, eventType: "cash_out_token_transfer", eventFamily: "cash",
    occurredAt, txHash: "0xsend", sequenceIndex: 0, coverageStatus: "full", confidence: "high", reasonCodes: [], metadataJson: {},
    evidenceJson: { movements: [{ assetType: "erc20", direction: "out", tokenAddress: aero, amountRaw: "1000000000000000000" }] },
  };
  const hydrate = (pricedAt: Date) => (hydrateAccountingInputWithPersistedPrices({
    accountingInput: { events: [event], links: [] },
    tokenMetadataRows: [{ tokenAddress: aero, decimals: 18 }] as never,
    pricePointRows: [{ tokenAddress: aero, priceUsd: "0.4", pricedAt }] as never,
  }).events[0]!.evidenceJson as { movements: Array<Record<string, unknown>> }).movements[0]!;
  const near = hydrate(new Date(occurredAt.getTime() - 30 * 60 * 1000));
  assert.equal(Number(near.valueUsdAtEvent), 0.4);
  assert.equal(near.priceStale, undefined);
  const old = hydrate(new Date(occurredAt.getTime() - 20 * 24 * 60 * 60 * 1000));
  assert.equal(Number(old.valueUsdAtEvent), 0.4);
  assert.equal(old.priceStale, true);
});

const AERO_LEGACY = "0x940181a94a35a4569e4529a3cdfb74e38fd98631";
const AERO_NEW = "0x3f5bf3edac59d650d8fdf9657a71f2f904a3a4ee";
const USDC = "0x00000000000000000000000000000000000000bb";

function basicDepositInput(eventsBefore: Array<Record<string, unknown>>) {
  const base = { chainId: 8453, walletAddress: payload.walletAddress, coverageStatus: "full", confidence: "high", reasonCodes: [] as string[], metadataJson: {} };
  const movement = (tokenAddress: string, amountRaw: string) => ({ assetType: "erc20", direction: "out", tokenAddress, amountRaw });
  return {
    accountingInput: {
      events: [
        ...eventsBefore.map((event) => ({ ...base, ...event })),
        {
          ...base, id: "add", eventType: "manual_pool_deposit_router", eventFamily: "deposit",
          occurredAt: new Date("2026-10-22T17:37:00.000Z"), txHash: "0xadd", sequenceIndex: 1,
          evidenceJson: { movements: [movement(AERO_NEW, "10"), movement(USDC, "5")] },
        },
      ],
      links: [],
    } as never,
    tokenMetadataRows: [AERO_NEW, USDC].map((tokenAddress) => ({ tokenAddress, decimals: 0 })),
    pricePointRows: [
      { tokenAddress: AERO_LEGACY, pricedAt: new Date("2026-10-22T17:00:00.000Z"), priceUsd: "2" },
      { tokenAddress: USDC, pricedAt: new Date("2026-10-22T17:00:00.000Z"), priceUsd: "1" },
    ],
  };
}

const liquidMigration = {
  id: "migration", eventType: "liquid_migrated", eventFamily: "migration",
  occurredAt: new Date("2026-10-22T17:10:00.000Z"), txHash: "0xmig", sequenceIndex: 0, evidenceJson: { movements: [] },
};

test("an unpriced new AERO uses the legacy price once the wallet has migrated", () => {
  const add = hydrateAccountingInputWithPersistedPrices(basicDepositInput([liquidMigration])).events.at(-1);

  assert.equal(Number((add?.metadataJson as { valueUsd?: string }).valueUsd), 25);
  assert.equal(add?.coverageStatus, "full");
});

test("without a migration the unpriced leg stays unpriced and the value is flagged as incomplete", () => {
  const add = hydrateAccountingInputWithPersistedPrices(basicDepositInput([])).events.at(-1);

  assert.equal(Number((add?.metadataJson as { valueUsd?: string }).valueUsd), 5);
  assert.equal(add?.coverageStatus, "partial");
  assert.deepEqual(add?.reasonCodes, ["capital_value_incomplete"]);
});

test("event movements are valued with the WETH price for native ETH and with the previous price when none is near", async () => {
  const { hydrateAccountingInputWithPersistedPrices } = await import("./engine-v2-materialization.task");
  const token = "0x00000000000000000000000000000000000000aa";
  const weth = "0x4200000000000000000000000000000000000006";
  const hydrated = hydrateAccountingInputWithPersistedPrices({
    accountingInput: {
      events: [{
        chainId: 8453,
        eventType: "cash_in_native",
        occurredAt: new Date("2026-09-09T12:00:00Z"),
        metadataJson: {},
        evidenceJson: {
          movements: [
            { direction: "in", assetType: "native", tokenAddress: null, amountRaw: "2000000000000000000" },
            { direction: "in", assetType: "erc20", tokenAddress: token, amountRaw: "1000000" },
          ],
        },
      }],
    } as never,
    tokenMetadataRows: [{ tokenAddress: token, decimals: 6 }],
    pricePointRows: [
      { tokenAddress: weth, pricedAt: new Date("2026-09-09T12:00:00Z"), priceUsd: "100" },
      { tokenAddress: token, pricedAt: new Date("2026-09-07T00:00:00Z"), priceUsd: "3" },
    ],
  });

  const movements = (hydrated.events[0]!.evidenceJson as { movements: Array<{ valueUsdAtEvent?: string }> }).movements;
  assert.deepEqual(movements.map((movement) => Number(movement.valueUsdAtEvent)), [200, 3]);
});

test("a native movement is valued with its own chain's wrapped token and stays unpriced where the chain has none", async () => {
  const { hydrateAccountingInputWithPersistedPrices } = await import("./engine-v2-materialization.task");
  const occurredAt = new Date("2026-09-09T12:00:00Z");
  const native = { direction: "out", assetType: "native", tokenAddress: null, amountRaw: "1000000000000000000" };
  const hydrated = hydrateAccountingInputWithPersistedPrices({
    accountingInput: {
      events: [1, 5042].map((chainId) => ({ chainId, eventType: "bridge_remote_call", occurredAt, metadataJson: {}, evidenceJson: { movements: [native] } })),
    } as never,
    tokenMetadataRows: [],
    pricePointRows: [
      // A Base WETH price must never stand for another chain's native coin.
      { tokenAddress: "0x4200000000000000000000000000000000000006", pricedAt: occurredAt, priceUsd: "100" },
      { tokenAddress: "0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2", pricedAt: occurredAt, priceUsd: "300" },
    ],
  });
  const values = hydrated.events.map((event) => (event.evidenceJson as { movements: Array<{ valueUsdAtEvent?: string | null }> }).movements[0]!.valueUsdAtEvent ?? null);
  assert.deepEqual(values.map((value) => (value === null ? null : Number(value))), [300, null]);
});

test("a strategy exit does not count its emissions as withdrawn capital", () => {
  const occurredAt = new Date("2026-10-15T00:00:00.000Z");
  const weth = "0x4200000000000000000000000000000000000006";
  const inbound = (tokenAddress: string) => ({ assetType: "erc20", direction: "in", tokenAddress, amountRaw: "10" });
  const hydrated = hydrateAccountingInputWithPersistedPrices({
    accountingInput: { events: [{
      id: "exit", chainId: 8453, walletAddress: payload.walletAddress, eventType: "strategy_withdraw", eventFamily: "strategy",
      occurredAt, txHash: "0xexit", sequenceIndex: 0, coverageStatus: "full", confidence: "high", reasonCodes: [],
      metadataJson: {}, evidenceJson: { movements: [inbound(weth), inbound(USDC), inbound(AERO_LEGACY)] },
    }], links: [] },
    tokenMetadataRows: [weth, USDC, AERO_LEGACY].map((tokenAddress) => ({ tokenAddress, decimals: 0 })) as never,
    pricePointRows: [[weth, "3"], [USDC, "1"], [AERO_LEGACY, "7"]].map(([tokenAddress, priceUsd]) => ({ tokenAddress, priceUsd, pricedAt: occurredAt })) as never,
  });

  assert.equal(Number((hydrated.events[0]!.metadataJson as Record<string, unknown>).valueUsdAtEvent), 40);
});

test("arrival value prices what the transferred shares held that day, and needs every leg", () => {
  const USDC = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913";
  const WETH = "0x4200000000000000000000000000000000000006";
  const values = shareArrivalValuesUsd({
    contents: new Map([
      ["full", [{ tokenAddress: USDC, amountRaw: "100000000" }, { tokenAddress: WETH, amountRaw: "0" }]],
      ["unpriced", [{ tokenAddress: USDC, amountRaw: "100000000" }, { tokenAddress: WETH, amountRaw: "1" }]],
    ]),
    arrivedAtByKey: new Map([["full", new Date("2026-07-09T00:00:00.000Z")], ["unpriced", new Date("2026-07-09T00:00:00.000Z")]]),
    tokenMetadataRows: [{ tokenAddress: USDC, decimals: 6 }, { tokenAddress: WETH, decimals: 18 }],
    pricePointRows: [{ tokenAddress: USDC, priceUsd: "1", pricedAt: new Date("2026-07-09T00:00:00.000Z") }],
  });

  assert.deepEqual([...values], [["full", "100"]]);
});

test("the analysis stores the balance check, and a failed on-chain read as unavailable", async () => {
  const persist = async (reconcileBalances: NonNullable<Parameters<typeof runEngineV2AccountChronological>[1]>["reconcileBalances"]) => {
    const persisted: Array<{ surface: string; rowKey: string; rowJson: unknown }> = [];
    let surfaces: readonly string[] = [];
    await runEngineV2AccountChronological(payload, {
      loadAccountingInput: async () => ({ events }),
      loadMaterializationContext: async () => emptyMaterializationContext(),
      persistAccounting: async () => undefined,
      persistRows: async ({ rows, recomputed }) => {
        persisted.push(...rows);
        surfaces = recomputed?.surfaces ?? [];
      },
      reconcileBalances,
      trigger: async () => undefined,
    });
    return { rows: persisted.filter((row) => row.surface === "balance_check"), surfaces };
  };

  const matched = await persist(async () => ({
    block: "9",
    transactionCount: 2,
    rows: [{ tokenAddress: "0x00000000000000000000000000000000000000aa", rebuiltRaw: "2", onChainRaw: "2", differenceRaw: "0", status: "match" }],
  }));
  assert.deepEqual(matched.rows.map((row) => row.rowJson), [
    { status: "match", block: "9", matchCount: 1, differsCount: 0, unavailableCount: 0 },
  ]);
  // A later analysis replaces the previous check.
  assert.ok(matched.surfaces.includes("balance_check"));

  const failed = await persist(async () => { throw new Error("rpc down"); });
  assert.deepEqual(failed.rows.map((row) => (row.rowJson as { status: string }).status), ["unavailable"]);
});

test("the analysis stores the daily asset quantities, and a failed read keeps the previous ones", async () => {
  const run = async (loadAssetQuantityHistory: NonNullable<Parameters<typeof runEngineV2AccountChronological>[1]>["loadAssetQuantityHistory"]) => {
    const persisted: Array<{ surface: string; rowKey: string; chainId: number }> = [];
    let surfaces: readonly string[] = [];
    await runEngineV2AccountChronological(payload, {
      loadAccountingInput: async () => ({ events }),
      loadMaterializationContext: async () => emptyMaterializationContext(),
      persistAccounting: async () => undefined,
      persistRows: async ({ rows, recomputed }) => {
        persisted.push(...rows);
        surfaces = recomputed?.surfaces ?? [];
      },
      loadAssetQuantityHistory,
      trigger: async () => undefined,
    });
    return { rows: persisted.filter((row) => row.surface === "asset_quantities"), surfaces };
  };
  const USDC = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913";

  const stored = await run(async () => ({
    decimalsByToken: new Map([[USDC, 6]]),
    transactions: [{
      occurredAt: new Date("2026-07-01T12:00:00.000Z"), fromAddress: null, receiptStatus: "1", transactionFeeNative: null,
      movements: [{ assetType: "erc20", tokenAddress: USDC, direction: "in", amountRaw: "5000000", movementKind: "transfer" }],
    }],
  }));
  assert.deepEqual(stored.rows.map((row) => row.rowKey), ["asset_quantities:summary", `asset_quantities:${USDC}`]);
  assert.ok(stored.rows.every((row) => row.chainId === payload.chainId));
  // A later analysis replaces the previous quantities.
  assert.ok(stored.surfaces.includes("asset_quantities"));

  const failed = await run(async () => { throw new Error("db down"); });
  assert.deepEqual(failed.rows, []);
  assert.ok(!failed.surfaces.includes("asset_quantities"));
});

test("after persisting the rows the analysis backfills hourly prices, and a failure does not stop it", async () => {
  const calls: Array<{ chainId: number; walletAddress: string }> = [];
  const triggered: string[] = [];
  const run = (backfillHourlyPrices: NonNullable<Parameters<typeof runEngineV2AccountChronological>[1]>["backfillHourlyPrices"]) =>
    runEngineV2AccountChronological(payload, {
      loadAccountingInput: async () => ({ events }),
      loadMaterializationContext: async () => emptyMaterializationContext(),
      persistAccounting: async () => undefined,
      persistRows: async () => undefined,
      backfillHourlyPrices,
      trigger: async (taskId) => {
        triggered.push(taskId);
      },
    });
  await run(async (input) => {
    calls.push(input);
    return { storedCount: 3, failedTokenAddresses: [] };
  });
  await run(async () => {
    throw new Error("provider down");
  });
  assert.deepEqual(calls, [{ chainId: payload.chainId, walletAddress: payload.walletAddress }]);
  assert.deepEqual(triggered, ["engine-v2-materialize-read-models", "engine-v2-materialize-read-models"]);
});
