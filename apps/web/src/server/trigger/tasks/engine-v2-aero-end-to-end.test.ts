/**
 * Aero events end to end: classification task, price hydration, accounting and
 * materializers. Metarouter inputs are SYNTHETIC (protocols/aero/syntheticMetarouterTx.ts)
 * unless a test says real; real inputs are the fixtures. Prices are invented.
 */
import assert from "node:assert/strict";
import test, { mock } from "node:test";

import { getTableName, type Table } from "drizzle-orm";
import { encodeAbiParameters, encodeFunctionData, pad, parseAbi, toEventSelector } from "viem";

import type { MoralisDecodedTransaction } from "@/server/analysis/decoded-history";
import type { EngineV2DomainEventLike, EngineV2EntityLinkLike } from "@/server/analysis/engine-v2/accounting";
import type { EngineV2MaterializationContext } from "@/server/analysis/engine-v2/materializers/load-materialization-context";
import { AERO_USDC_POOL, CL_FACTORY, STABLE_FACTORY, basicPoolChain, type ChainPool } from "@/server/protocols/aero/basicPoolChain";
import { directTx } from "@/server/protocols/aero/directFixtureTx";
import { METAROUTER_FIXTURE_WALLET, metarouterTx } from "@/server/protocols/aero/metarouterFixtureTx";
import { MIGRATION_WALLET, migrationRegistry, migrationTx } from "@/server/protocols/aero/migrationFixtureTx";
import {
  AERO, NPM, POOL, ROUTER, THIRD_PARTY, TOKEN_A, TOKEN_B, WALLET,
  buildTx, burnErc20, commandInput, emissionsClaimed, erc20, executeData, mintErc20, nft, nftMint, npmEvent, registry,
} from "@/server/protocols/aero/syntheticMetarouterTx";

import type { EngineV2ClassificationDeps } from "./engine-v2-classification.task";

type Row = Record<string, unknown>;

const written = new Map<string, Row[]>();
let hashes: string[] = [];
mock.module("@/server/db/client", {
  namedExports: {
    getDb: () => ({
      select: () => ({ from: () => ({ where: async () => hashes.map((txHash) => ({ id: txHash, txHash })) }) }),
      async transaction(run: (trx: unknown) => Promise<unknown>) {
        return run(this);
      },
      delete: () => ({ where: async () => undefined }),
      insert: (table: Table) => ({
        values: (value: Row | Row[]) => {
          const name = getTableName(table);
          const rows = (Array.isArray(value) ? value : [value]).map((row) => (
            name === "engine_v2_domain_events" ? { ...row, id: `${row.txHash}:${row.txEventIndex}` } : row
          ));
          written.set(name, [...(written.get(name) ?? []), ...rows]);
          return {
            onConflictDoNothing: async () => undefined,
            onConflictDoUpdate: () => Object.assign(Promise.resolve(), { returning: async () => rows }),
          };
        },
      }),
    }),
  },
});

async function classified(input: {
  transactions: MoralisDecodedTransaction[];
  history?: MoralisDecodedTransaction[];
  wallet?: string;
  abis?: ReturnType<typeof registry>;
  /** The Aero deployment the worker reads; null reads nothing, as when no reader is given. */
  chain?: ReturnType<typeof basicPoolChain> | null;
  ethCall?: EngineV2ClassificationDeps["ethCall"];
}) {
  const chain = input.chain === undefined ? basicPoolChain() : input.chain;
  const { runEngineV2ClassifyChronological } = await import("./engine-v2-classification.task");
  hashes = input.transactions.map((tx) => tx.hash.toLowerCase());
  written.clear();
  const spies = (["info", "log"] as const).map((method) => mock.method(console, method, () => undefined));
  try {
    await runEngineV2ClassifyChronological({
      chainId: 8453,
      walletAddress: input.wallet ?? WALLET,
      collectionRunId: "00000000-0000-4000-8000-000000000000",
    }, {
      loadTransactions: async () => input.transactions,
      loadPositionHistory: async () => input.history ?? [],
      loadRegistry: async () => input.abis ?? registry(),
      ethCall: input.ethCall ?? chain?.ethCall,
      aeroCatalog: chain?.catalog,
      trigger: async () => undefined,
    });
  } finally {
    spies.forEach((spy) => spy.mock.restore());
  }
  return {
    events: (written.get("engine_v2_domain_events") ?? []) as unknown as EngineV2DomainEventLike[],
    links: (written.get("engine_v2_domain_event_links") ?? []) as unknown as EngineV2EntityLinkLike[],
  };
}

type Prices = Record<string, { decimals: number; priceUsd?: string }>;

async function accounted(input: { events: EngineV2DomainEventLike[]; links: EngineV2EntityLinkLike[] }, prices: Prices) {
  const { hydrateAccountingInputWithPersistedPrices } = await import("./engine-v2-materialization.task");
  const { runChronologicalAccounting } = await import("@/server/analysis/engine-v2/accounting");
  const times = [...new Set(input.events.map((event) => event.occurredAt.getTime()))];
  return runChronologicalAccounting(hydrateAccountingInputWithPersistedPrices({
    accountingInput: input,
    tokenMetadataRows: Object.entries(prices).map(([tokenAddress, price]) => ({ tokenAddress, decimals: price.decimals })),
    pricePointRows: Object.entries(prices).flatMap(([tokenAddress, price]) => (
      price.priceUsd ? times.map((time) => ({ tokenAddress, pricedAt: new Date(time), priceUsd: price.priceUsd! })) : []
    )),
  }));
}

async function materialized(accounting: Awaited<ReturnType<typeof accounted>>, context?: EngineV2MaterializationContext) {
  const materializers = await import("@/server/analysis/engine-v2/materializers/dataview-materializers");
  return {
    deposits: materializers.materializeDepositRows(accounting, context).map((row) => row.rowJson),
    pools: materializers.materializePoolRows(accounting, context).map((row) => row.rowJson),
    rewards: materializers.materializeRewardRows(accounting),
  };
}

/** Net amount per token over the events' movements (positive reaches the wallet). */
function walletNet(events: EngineV2DomainEventLike[]) {
  const net = new Map<string, bigint>();
  for (const event of events) {
    for (const movement of (event.evidenceJson!.movements ?? []) as Array<Record<string, string>>) {
      if (movement.assetType === "erc721" || (movement.direction !== "in" && movement.direction !== "out")) continue;
      const amount = BigInt(movement.amountRaw!);
      net.set(movement.tokenAddress!, (net.get(movement.tokenAddress!) ?? 0n) + (movement.direction === "in" ? amount : -amount));
    }
  }
  return Object.fromEntries([...net].filter(([, amount]) => amount !== 0n));
}

const DEPOSIT = `8453:${NPM}:5`;
const PRICES: Prices = { [TOKEN_A]: { decimals: 0, priceUsd: "2" }, [TOKEN_B]: { decimals: 0, priceUsd: "3" } };

let block = 0;
function at(hash: string, tx: Omit<Parameters<typeof buildTx>[0], "hash">) {
  block += 1;
  return { ...buildTx({ hash, ...tx }), block_number: String(53_000_000 + block), block_timestamp: new Date(Date.UTC(2026, 10, block)).toISOString() };
}

const open = () => at("0x01", {
  data: executeData([{ byte: 0x24, input: commandInput(0x24, { token0: TOKEN_A, token1: TOKEN_B, recipient: WALLET }) }]),
  logs: [erc20(TOKEN_A, WALLET, POOL, 1000n), erc20(TOKEN_B, WALLET, POOL, 900n), nftMint(WALLET, 5n), npmEvent("IncreaseLiquidity", 5n, 1000n, 900n)],
});
const decreaseOnly = () => at("0x02", {
  data: executeData([{ byte: 0x26, input: commandInput(0x26, { tokenId: 5n }) }]),
  logs: [npmEvent("DecreaseLiquidity", 5n, 100n, 90n)],
});
const collectOnly = (amount0: bigint, amount1: bigint) => at("0x03", {
  data: executeData([{ byte: 0x27, input: commandInput(0x27, { tokenId: 5n, recipient: WALLET }) }]),
  logs: [erc20(TOKEN_A, POOL, WALLET, amount0), erc20(TOKEN_B, POOL, WALLET, amount1), npmEvent("Collect", 5n, amount0, amount1)],
});

test("Aero CL fee claims are priced into rewards, pool totals and rows", async () => {
  const accounting = await accounted(await classified({ transactions: [open(), collectOnly(7n, 5n)] }), PRICES);

  assert.deepEqual(accounting.rewards.map((reward) => [reward.amountUsd, reward.coverageStatus]), [["14", "full"], ["15", "full"]]);
  assert.equal(accounting.pools[0]!.rewardValueUsd, "29");
  const rows = await materialized(accounting);
  assert.equal(rows.pools[0]!.totalRewardsUsd, 29);
  assert.deepEqual(rows.rewards.map((row) => row.rowJson.usdValueAtClaim), ["14", "15"]);
});

test("an unpriced reward item is partial and unavailable, never zero with full coverage", async () => {
  const accounting = await accounted(
    await classified({ transactions: [open(), collectOnly(7n, 5n)] }),
    { ...PRICES, [TOKEN_B]: { decimals: 0 } },
  );

  assert.deepEqual(accounting.rewards.map((reward) => [reward.amountUsd, reward.coverageStatus]), [["14", "full"], [null, "partial"]]);
  assert.ok(accounting.rewards[1]!.reasonCodes.includes("missing_historical_price"));
  assert.equal(accounting.pools[0]!.coverageStatus, "partial");
  assert.equal(accounting.deposits[0]!.coverageStatus, "partial");
  assert.ok(accounting.deposits[0]!.reasonCodes.includes("missing_historical_price"));
});

test("principal decreased earlier and collected later is principal; only the excess is fees", async () => {
  const { events } = await classified({ transactions: [open(), decreaseOnly(), collectOnly(103n, 92n)] });
  const later = events.filter((event) => event.txHash === "0x03");

  assert.deepEqual(later.map((event) => [event.eventType, event.coverageStatus, walletNet([event])]), [
    ["manual_position_withdraw", "full", { [TOKEN_A]: 100n, [TOKEN_B]: 90n }],
    ["manual_position_fee_claim", "full", { [TOKEN_A]: 3n, [TOKEN_B]: 2n }],
  ]);
});

test("an incremental run reads the earlier decrease from the position history", async () => {
  const history = [open(), decreaseOnly()];
  const { events } = await classified({ transactions: [collectOnly(100n, 90n)], history });

  assert.deepEqual(events.map((event) => event.eventType), ["manual_position_withdraw"]);
});

test("a collect on a position without its opening history is not counted as a reward", async () => {
  const classification = await classified({ transactions: [collectOnly(1000n, 900n)] });

  assert.deepEqual(classification.events.map((event) => [event.eventType, event.coverageStatus, event.reasonCodes]), [
    ["manual_position_collect", "partial", ["position_collect_split_unresolved"]],
  ]);
  const accounting = await accounted(classification, PRICES);
  assert.deepEqual(accounting.rewards, []);
  assert.equal(accounting.deposits[0]!.depositId, DEPOSIT);
  assert.equal(accounting.deposits[0]!.rewardsUsd, "0");
  assert.equal(accounting.deposits[0]!.coverageStatus, "partial");
});

for (const [label, direct] of [["directly", true], ["through the router", false]] as const) {
  test(`a decrease and collect sent ${label} to a third party books no inflow and no reward`, async () => {
    const classification = await classified({
      transactions: [open(), at("0x04", {
        data: executeData([
          { byte: 0x26, input: commandInput(0x26, { tokenId: 5n }) },
          { byte: 0x27, input: commandInput(0x27, { tokenId: 5n, recipient: direct ? THIRD_PARTY : ROUTER }) },
          ...(direct ? [] : [TOKEN_A, TOKEN_B].map((token) => ({ byte: 0x04, input: commandInput(0x04, { token, recipient: THIRD_PARTY }) }))),
        ]),
        logs: [
          npmEvent("DecreaseLiquidity", 5n, 50n, 40n),
          erc20(TOKEN_A, POOL, direct ? THIRD_PARTY : ROUTER, 53n),
          erc20(TOKEN_B, POOL, direct ? THIRD_PARTY : ROUTER, 42n),
          npmEvent("Collect", 5n, 53n, 42n),
          ...(direct ? [] : [erc20(TOKEN_A, ROUTER, THIRD_PARTY, 53n), erc20(TOKEN_B, ROUTER, THIRD_PARTY, 42n)]),
        ],
      })],
    });
    const batch = classification.events.filter((event) => event.txHash === "0x04");

    assert.deepEqual(walletNet(batch), {});
    assert.ok(batch.every((event) => event.coverageStatus !== "full" && event.reasonCodes.includes("metarouter_recipient_outside_wallet")));
    assert.deepEqual((await accounted(classification, PRICES)).rewards, []);
  });
}

const WETH = "0x4200000000000000000000000000000000000006";
const USDC = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913";
const LP_PRICES: Prices = { [WETH]: { decimals: 18, priceUsd: "2500" }, [USDC]: { decimals: 6, priceUsd: "1" } };
/** What the LpMigrator returned to the wallet in the real transaction (L). */
const RETURNED = { [WETH]: 162371132923393669n, [USDC]: 547360685n };
const FEES = { [WETH]: 154487993676006247n, [USDC]: 363327127n };

const migration = async (tx: MoralisDecodedTransaction) =>
  classified({ transactions: [tx], wallet: MIGRATION_WALLET, abis: migrationRegistry() });

test("the real LP migration gives the wallet exactly what the migrator returned, per token", async () => {
  const classification = await migration(migrationTx("migration-slipstream-lp"));

  assert.deepEqual(walletNet(classification.events), RETURNED);
  const [fees, principal] = classification.events;
  assert.deepEqual(walletNet([fees!]), FEES);
  assert.equal(principal!.eventType, "manual_position_withdraw");
  assert.deepEqual(walletNet([principal!]), { [WETH]: RETURNED[WETH] - FEES[WETH], [USDC]: RETURNED[USDC] - FEES[USDC] });
  // The opening of the old position is not in this history.
  assert.ok(classification.events.every((event) => event.coverageStatus === "partial"
    && event.reasonCodes.includes("position_collect_split_unresolved")));
});

/** The real receipt with the migrator's USDC amounts changed: more USDC deposited, less returned. */
function usdcMigration(deposited: bigint, returned: bigint) {
  const word = (value: bigint) => value.toString(16).padStart(64, "0");
  return migrationTx("migration-slipstream-lp", {
    logs: (logs) => logs.map((log) => ({
      ...log,
      data: log.data.replaceAll(word(9274366100n), word(deposited)).replaceAll(word(547360685n), word(returned)),
    })),
  });
}

test("reinvested fees (N > P) are capital added to the new position, not paid out twice", async () => {
  const collected = 9821726785n;
  const classification = await migration(usdcMigration(collected - 100n, 100n));
  const increase = classification.events.find((event) => event.eventType === "manual_position_increase")!;
  const added = collected - 100n - 9458399658n;

  assert.equal(walletNet(classification.events)[USDC], 100n);
  assert.deepEqual(walletNet([increase]), { [USDC]: -added });
  assert.equal(increase.metadataJson!.depositId, "8453:0x4857db576ee0e45f10525ec59527bfd10beec60b:62671");
  const accounting = await accounted(classification, LP_PRICES);
  const destination = accounting.deposits.find((deposit) => deposit.depositId === increase.metadataJson!.depositId)!;
  const principalReturnedUsd = Number(RETURNED[WETH] - FEES[WETH]) / 1e18 * 2500;
  assert.ok(Math.abs(
    Number(destination.capitalInUsd) - Number(destination.capitalOutUsd) - (Number(added) / 1e6 - principalReturnedUsd),
  ) < 1e-6);
});

test("a migration whose amounts do not reconcile stays partial and books nothing for that token", async () => {
  const classification = await migration(usdcMigration(9274366100n, 547360000n));

  assert.equal(walletNet(classification.events)[USDC], undefined);
  assert.equal(walletNet(classification.events)[WETH], RETURNED[WETH]);
  assert.ok(classification.events.every((event) => event.reasonCodes.includes("migration_amounts_unreconciled")));
});

for (const [label, direct] of [["directly", true], ["through the router", false]] as const) {
  test(`a V2 liquidity removal sent ${label} to a third party books no wallet inflow`, async () => {
    const classification = await classified({
      transactions: [at("0x05", {
        data: executeData([
          { byte: 0x23, input: commandInput(0x23, { pool: POOL, recipient: direct ? THIRD_PARTY : ROUTER }) },
          ...(direct ? [] : [TOKEN_A, TOKEN_B].map((token) => ({ byte: 0x04, input: commandInput(0x04, { token, recipient: THIRD_PARTY }) }))),
        ]),
        logs: [
          erc20(POOL, WALLET, POOL, 10n),
          burnErc20(POOL, POOL, 10n),
          erc20(TOKEN_A, POOL, direct ? THIRD_PARTY : ROUTER, 100n),
          erc20(TOKEN_B, POOL, direct ? THIRD_PARTY : ROUTER, 90n),
          ...(direct ? [] : [erc20(TOKEN_A, ROUTER, THIRD_PARTY, 100n), erc20(TOKEN_B, ROUTER, THIRD_PARTY, 90n)]),
        ],
      })],
    });
    const withdrawal = classification.events.find((event) => event.eventType === "manual_pool_withdraw_router")!;

    assert.deepEqual(walletNet(classification.events), { [POOL]: -10n });
    assert.equal(withdrawal.coverageStatus, "partial");
    assert.ok(withdrawal.reasonCodes.includes("metarouter_recipient_outside_wallet"));
  });
}

const decreaseAndCollect = () => at("0x06", {
  data: executeData([
    { byte: 0x26, input: commandInput(0x26, { tokenId: 5n }) },
    { byte: 0x27, input: commandInput(0x27, { tokenId: 5n, recipient: WALLET }) },
  ]),
  logs: [
    npmEvent("DecreaseLiquidity", 5n, 50n, 40n),
    erc20(TOKEN_A, POOL, WALLET, 53n), erc20(TOKEN_B, POOL, WALLET, 42n),
    npmEvent("Collect", 5n, 53n, 42n),
  ],
});

test("without the opening, a same-transaction decrease books only its principal and leaves the excess unresolved", async () => {
  const { events } = await classified({ transactions: [decreaseAndCollect()] });

  assert.deepEqual(events.map((event) => [event.eventType, event.coverageStatus, event.reasonCodes, walletNet([event])]), [
    ["manual_position_withdraw", "partial", ["position_collect_split_unresolved"], { [TOKEN_A]: 50n, [TOKEN_B]: 40n }],
  ]);
});

test("with the opening in history, a same-transaction decrease and collect is full", async () => {
  const history = [open()];
  const { events } = await classified({ transactions: [decreaseAndCollect()], history });

  assert.deepEqual(events.map((event) => event.coverageStatus), ["full", "full"]);
});

const CBBTC = "0xcbb7c0000ab88b473b1f5afd9ef808440eed33bf";
const CBBTC_POOL_ID = "8453:0x42609aa1e58c5dd7e5a012dc74118fff975f0eac";
const WETH_POOL_ID = "8453:0x4a7af46bc8abc00048c6c7920a1488daf568366c";
const GAUGE_CBBTC = "0x74a30b3357121a822adb91a539f4b11b5fb7cb3f";
const REAL_PRICES: Prices = { ...LP_PRICES, [CBBTC]: { decimals: 8, priceUsd: "100000" }, [AERO]: { decimals: 18, priceUsd: "0.5" } };
const near = (actual: unknown, expected: number) => assert.ok(Math.abs(Number(actual) - expected) < 1e-6, `${actual} != ${expected}`);

test("the four real Metarouter transactions give consistent deposit, reward and pool figures", async () => {
  const classification = await classified({
    transactions: (["mint-b", "withdraw", "mint-a", "swap"] as const).map(metarouterTx),
    wallet: METAROUTER_FIXTURE_WALLET,
  });
  const accounting = await accounted(classification, REAL_PRICES);
  const deposit = (tokenId: string) => accounting.deposits.find((item) => item.depositId === `8453:${NPM}:${tokenId}`)!;
  const claimedUsd = Number(2939576053993901143148n) / 1e18 * 0.5;

  assert.equal(accounting.deposits.length, 3);
  near(deposit("6730644").capitalInUsd, 9009.1055 + 120_071.725);
  near(deposit("6729897").capitalInUsd, Number(17052146340953203653n) / 1e18 * 2500 + 10474.221546);
  near(deposit("6338802").capitalOutUsd, 121_545.81);
  assert.equal(deposit("6338802").status, "closed");
  // The reward belongs to the claimed position, not to the other deposit of the same pool.
  near(deposit("6338802").rewardsUsd, claimedUsd);
  assert.equal(deposit("6730644").rewardsUsd, "0");
  assert.deepEqual(accounting.rewards.map((reward) => [reward.ownerStatus, reward.linkedEntityId, reward.amountRaw, reward.coverageStatus]), [
    ["manual_deposit", `8453:${NPM}:6338802`, "2939576053993901143148", "full"],
  ]);
  const rows = await materialized(accounting);
  const poolRewards = Object.fromEntries(accounting.pools.map((pool) => [pool.poolId, Number(pool.rewardValueUsd)]));
  assert.deepEqual(Object.keys(poolRewards).sort(), [CBBTC_POOL_ID, WETH_POOL_ID]);
  near(poolRewards[CBBTC_POOL_ID], claimedUsd);
  near(poolRewards[WETH_POOL_ID], 0);
  near(rows.pools.reduce((total, row) => total + Number(row.totalRewardsUsd), 0), claimedUsd);
  assert.equal(rows.rewards.length, 1);
});

test("a later direct claim finds the stake made through the real Metarouter deposit", async () => {
  const amount = 5_000_000_000_000_000_000n;
  const claim = {
    ...buildTx({
      hash: "0x0c1a",
      from: METAROUTER_FIXTURE_WALLET,
      to: GAUGE_CBBTC,
      // SYNTHETIC `claimEmissions(wallet, wallet, [6730644])`, shaped like the real claim fixture.
      data: encodeFunctionData({
        abi: parseAbi(["function claimEmissions(address, address, uint256[])"]),
        args: [METAROUTER_FIXTURE_WALLET, METAROUTER_FIXTURE_WALLET, [6730644n]],
      }),
      logs: [emissionsClaimed(GAUGE_CBBTC, METAROUTER_FIXTURE_WALLET, 6730644n, amount), mintErc20(AERO, METAROUTER_FIXTURE_WALLET, amount)],
    }),
    block_number: "66920000",
    block_timestamp: "2026-12-08T00:00:00.000Z",
  };
  const accounting = await accounted(
    await classified({ transactions: [metarouterTx("mint-a"), claim], wallet: METAROUTER_FIXTURE_WALLET }),
    REAL_PRICES,
  );

  assert.deepEqual(accounting.rewards.map((reward) => [reward.ownerStatus, reward.linkedEntityId, reward.amountUsd, reward.poolId]), [
    ["manual_deposit", `8453:${NPM}:6730644`, "2.5", CBBTC_POOL_ID],
  ]);
});

test("real direct transactions: the unstake reward is priced on its deposit and the pool fees stay unowned", async () => {
  const depositId = `8453:${NPM}:5768774`;
  const pool = "0xf634058dc94e6bf8e828e27621320c423bc8b18e";
  const usdc = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913";
  const cbbtc = "0xcbb7c0000ab88b473b1f5afd9ef808440eed33bf";
  const accounting = await accounted(await classified({
    transactions: [directTx("basic-volatile-pool-call"), directTx("direct-gauge-withdraw"), directTx("direct-npm-multicall")],
    wallet: METAROUTER_FIXTURE_WALLET,
  }), {
    [AERO]: { decimals: 18, priceUsd: "1" },
    [usdc]: { decimals: 6, priceUsd: "1" },
    [cbbtc]: { decimals: 8, priceUsd: "100000" },
  });

  assert.deepEqual(
    accounting.rewards.map((reward) => [reward.ownerStatus, reward.linkedEntityId, reward.poolId, reward.amountRaw, Math.round(Number(reward.amountUsd) * 100) / 100]),
    [
      ["unresolved", null, `8453:${pool}`, "22087002664144216206", 22.09],
      ["unresolved", null, `8453:${pool}`, "8687507", 8.69],
      ["manual_deposit", depositId, "8453:0xbb5507daae822ba89c4da61bbfdf4b49a1666bac", "1440800645293981245617", 1440.8],
    ],
  );
  const [deposit, ...others] = accounting.deposits;
  assert.equal(others.length, 0);
  assert.deepEqual([deposit!.depositId, deposit!.status, Math.round(Number(deposit!.capitalOutUsd) * 100) / 100], [depositId, "closed", 111567.2]);
});

/** Materialization context as enrichment leaves it for a resolved basic pool. */
function poolContext(pool: ChainPool, symbols: [string, string]): EngineV2MaterializationContext {
  const poolId = `8453:${pool.address}`;
  return {
    poolStateByPoolId: new Map([[poolId, {
      poolId,
      poolAddress: pool.address,
      token0Address: pool.token0,
      token1Address: pool.token1,
      tickSpacing: null,
      feeTierBps: null,
      poolType: pool.type === "V2_STABLE" ? "stable" : "volatile",
    }]]),
    tokenMetadataByAddress: new Map([
      [pool.token0, { tokenAddress: pool.token0, symbol: symbols[0], decimals: 18 }],
      [pool.token1, { tokenAddress: pool.token1, symbol: symbols[1], decimals: 6 }],
    ]),
    governanceLockByLockKey: new Map(),
    governanceLockByTokenId: new Map(),
    strategyStateByExposureId: new Map(),
    strategyStateByWrapperAddress: new Map(),
  } as unknown as EngineV2MaterializationContext;
}

const BASIC_DEPOSIT = `8453:basic_amm:${AERO_USDC_POOL.address}`;
const BASIC_PRICES: Prices = { [AERO]: { decimals: 18, priceUsd: "1" }, [USDC]: { decimals: 6, priceUsd: "1" } };

test("the real basic pool adds, gauge claim and pool fee claim give one open deposit with its rewards", async () => {
  const classification = await classified({
    transactions: [
      metarouterTx("basic-add-and-stake"), metarouterTx("basic-add-liquidity"),
      directTx("basic-volatile-pool-call"), directTx("claim-emissions-v2-gauge-b"),
    ],
    wallet: METAROUTER_FIXTURE_WALLET,
  });
  assert.ok(classification.events.every((event) => event.coverageStatus === "full"));
  assert.deepEqual(
    classification.events.filter((event) => event.eventType === "manual_pool_deposit_router").map((event) => event.metadataJson!.poolShareAmountRaw),
    [0x3fff1dfd67cbb7n, 0x086c9c1ca7d473n].map(String),
  );
  const accounting = await accounted(classification, BASIC_PRICES);
  const claimed = Number(0x39cefed119cd76e850n) / 1e18;
  const feesAero = 22.087002664144216206;
  const total = claimed + feesAero + 8.687507;

  assert.deepEqual(accounting.deposits.map((deposit) => [deposit.depositId, deposit.status, deposit.poolId]), [
    [BASIC_DEPOSIT, "open", `8453:${AERO_USDC_POOL.address}`],
  ]);
  assert.deepEqual(
    accounting.rewards.map((reward) => [reward.ownerStatus, reward.linkedEntityId, reward.poolId, reward.coverageStatus]),
    Array(3).fill(["manual_deposit", BASIC_DEPOSIT, `8453:${AERO_USDC_POOL.address}`, "full"]),
  );
  near(accounting.deposits[0]!.rewardsUsd, total);
  assert.equal(accounting.pools.length, 1);
  near(accounting.pools[0]!.rewardValueUsd, total);

  const rows = await materialized(accounting, poolContext(AERO_USDC_POOL, ["AERO", "USDC"]));
  assert.deepEqual(rows.deposits.map((row) => [row.depositId, row.poolLabel, row.poolKind, row.status]), [
    [BASIC_DEPOSIT, "AERO / USDC Volatile", "basic_volatile", "open_active"],
  ]);
  // A deposit row carries everything it collected, emissions and fees, so deposits add up to the pool.
  near(rows.deposits[0]!.totalRewardsUsd, total);
  assert.deepEqual(rows.pools.map((row) => [row.label, row.poolType]), [["AERO / USDC Volatile", "volatile"]]);
  near(rows.pools[0]!.totalRewardsUsd, total);
});

/** SYNTHETIC second pool: a stable one of two other tokens, never listed in the registry. */
const STABLE_POOL: ChainPool = {
  address: "0x5a5a000000000000000000000000000000000001",
  factory: STABLE_FACTORY,
  type: "V2_STABLE",
  token0: TOKEN_A,
  token1: TOKEN_B,
  gauge: "0x6a6a000000000000000000000000000000000002",
};
const STABLE_GAUGE = STABLE_POOL.gauge!;
const FEE_VAULT = "0x7a7a000000000000000000000000000000000003";
const STABLE_DEPOSIT = `8453:basic_amm:${STABLE_POOL.address}`;
const STABLE_PRICES: Prices = {
  ...PRICES,
  [AERO]: { decimals: 0, priceUsd: "1" },
  [STABLE_POOL.address]: { decimals: 0, priceUsd: "100" },
};
const GAUGE_ABI = parseAbi([
  "function deposit(uint256)",
  "function withdraw(uint256)",
  "function claimEmissions(address, address)",
  "function claimFees(address, address)",
]);

const stableAdd = () => at("0xa1", {
  data: executeData([{ byte: 0x22, input: commandInput(0x22, { tokenA: TOKEN_A, tokenB: TOKEN_B, recipient: WALLET }) }]),
  logs: [erc20(TOKEN_A, WALLET, STABLE_POOL.address, 100n), erc20(TOKEN_B, WALLET, STABLE_POOL.address, 50n), mintErc20(STABLE_POOL.address, WALLET, 70n)],
});
const stableStake = (gauge = STABLE_GAUGE) => at("0xa2", {
  to: gauge,
  data: encodeFunctionData({ abi: GAUGE_ABI, functionName: "deposit", args: [70n] }),
  logs: [erc20(STABLE_POOL.address, WALLET, gauge, 70n)],
});
const stableClaim = (account = WALLET, gauge = STABLE_GAUGE) => at("0xa3", {
  to: gauge,
  data: encodeFunctionData({ abi: GAUGE_ABI, functionName: "claimEmissions", args: [account as `0x${string}`, WALLET as `0x${string}`] }),
  logs: [mintErc20(AERO, WALLET, 9n)],
});
const stableUnstake = () => at("0xa4", {
  to: STABLE_GAUGE,
  data: encodeFunctionData({ abi: GAUGE_ABI, functionName: "withdraw", args: [70n] }),
  logs: [erc20(STABLE_POOL.address, STABLE_GAUGE, WALLET, 70n)],
});
const stableFees = () => at("0xa5", {
  to: STABLE_POOL.address,
  data: encodeFunctionData({ abi: GAUGE_ABI, functionName: "claimFees", args: [WALLET as `0x${string}`, WALLET as `0x${string}`] }),
  logs: [
    erc20(TOKEN_A, FEE_VAULT, WALLET, 4n), erc20(TOKEN_B, FEE_VAULT, WALLET, 3n),
    {
      address: STABLE_POOL.address,
      topics: [
        toEventSelector("event Claim(address,address,address,uint256,uint256)"),
        ...[WALLET, WALLET, WALLET].map((address) => pad(address as `0x${string}`)),
      ],
      data: encodeAbiParameters([{ type: "uint256" }, { type: "uint256" }], [4n, 3n]),
    },
  ],
});
const stableChain = () => basicPoolChain({ pools: [STABLE_POOL] });

test("stake, claim, unstake and fee claim of any verified pool belong to its open basic deposit", async () => {
  const classification = await classified({
    transactions: [stableAdd(), stableStake(), stableClaim(), stableUnstake(), stableFees()],
    chain: stableChain(),
  });

  assert.deepEqual(classification.events.map((event) => [event.eventType, event.coverageStatus, event.metadataJson!.depositId, event.metadataJson!.protocolVersion]), [
    "manual_pool_deposit_router", "manual_gauge_stake", "manual_gauge_reward_claim", "manual_gauge_unstake", "manual_pool_fee_claim",
  ].map((eventType) => [eventType, "full", STABLE_DEPOSIT, "aero"]));
  const accounting = await accounted(classification, STABLE_PRICES);

  assert.deepEqual(accounting.deposits.map((deposit) => [deposit.depositId, deposit.status, deposit.rewardsUsd]), [
    [STABLE_DEPOSIT, "open", "26"],
  ]);
  // The LP token has a price here: moving shares into a gauge still adds no capital.
  assert.equal(accounting.deposits[0]!.capitalInUsd, "350");
  assert.deepEqual(accounting.rewards.map((reward) => [reward.ownerStatus, reward.linkedEntityId, reward.amountUsd]), [
    ["manual_deposit", STABLE_DEPOSIT, "9"], ["manual_deposit", STABLE_DEPOSIT, "8"], ["manual_deposit", STABLE_DEPOSIT, "9"],
  ]);
  assert.equal(accounting.pools[0]!.rewardValueUsd, "26");
  const rows = await materialized(accounting, poolContext(STABLE_POOL, ["AAA", "BBB"]));
  assert.deepEqual(rows.deposits.map((row) => [row.poolLabel, row.poolKind, row.totalRewardsUsd]), [["AAA / BBB Stable", "basic_stable", 26]]);
  assert.deepEqual(rows.pools.map((row) => row.totalRewardsUsd), [26]);
});

test("without an open basic deposit of the wallet, stake, claim and fees own nothing", async () => {
  const accounting = await accounted(
    await classified({ transactions: [stableStake(), stableClaim(), stableFees()], chain: stableChain() }),
    STABLE_PRICES,
  );

  assert.deepEqual(accounting.deposits, []);
  assert.ok(accounting.rewards.length === 3 && accounting.rewards.every((reward) => reward.ownerStatus === "unresolved"
    && reward.linkedEntityId === null && reward.reasonCodes.includes("basic_deposit_not_open")));
});

test("a claim made for another account is not this wallet's deposit reward", async () => {
  const accounting = await accounted(
    await classified({ transactions: [stableAdd(), stableClaim(THIRD_PARTY)], chain: stableChain() }),
    STABLE_PRICES,
  );

  assert.deepEqual(accounting.rewards.map((reward) => reward.ownerStatus), ["unresolved"]);
});

test("a contract the registry never recorded as a gauge is not one, and nothing is asked about it", async () => {
  const impostor = "0x8a8a000000000000000000000000000000000004";
  const chain = stableChain();
  const classification = await classified({
    transactions: [stableAdd(), stableStake(impostor), stableClaim(WALLET, impostor)],
    chain,
  });
  assert.deepEqual(chain.reads, []);
  const later = classification.events.filter((event) => event.txHash !== "0xa1");

  // The calls read as they would on any unknown contract.
  assert.deepEqual(later.map((event) => [event.eventType, event.metadataJson!.depositId]), [
    ["cash_out_token_transfer", undefined],
    ["unclassified_transaction", undefined],
  ]);
  const accounting = await accounted(classification, STABLE_PRICES);
  assert.ok(accounting.rewards.every((reward) => reward.ownerStatus !== "manual_deposit"));
});

const persisted = () => [...written.values()].flat();

test("a failed registry scan or pool read fails the task before anything is persisted", async () => {
  const transactions = [stableAdd(), stableStake(), stableClaim()];
  await assert.rejects(
    classified({ transactions, chain: basicPoolChain({ pools: [STABLE_POOL], scanDown: true }) }),
    /HYPERSYNC_UNAVAILABLE/,
  );
  assert.deepEqual(persisted(), []);

  await assert.rejects(
    classified({ transactions, chain: basicPoolChain({ pools: [STABLE_POOL], down: true }) }),
    /RPC_UNAVAILABLE/,
  );
  assert.deepEqual(persisted(), []);
});

test("contracts the registry does not record keep the classification they had without it", async () => {
  const weth = "0x4200000000000000000000000000000000000006";
  const vault = "0x9c9c000000000000000000000000000000000006";
  const legacyGauge = "0x519bbd1dd8c6a94c46080e24f316c14ee758c025";
  const call = (hash: string, to: string, functionName: "deposit" | "withdraw", logs: Parameters<typeof buildTx>[0]["logs"]) =>
    at(hash, { to, data: encodeFunctionData({ abi: GAUGE_ABI, functionName, args: [5n] }), logs });
  const transactions = [
    call("0xb1", weth, "withdraw", [burnErc20(weth, WALLET, 5n)]),
    call("0xb2", vault, "deposit", [erc20(TOKEN_A, WALLET, vault, 5n), mintErc20(vault, WALLET, 5n)]),
    call("0xb3", vault, "withdraw", [burnErc20(vault, WALLET, 5n), erc20(TOKEN_A, vault, WALLET, 5n)]),
    call("0xb4", legacyGauge, "deposit", [erc20(TOKEN_B, WALLET, legacyGauge, 5n)]),
    call("0xb5", legacyGauge, "withdraw", [erc20(TOKEN_B, legacyGauge, WALLET, 5n)]),
  ];
  const chain = stableChain();
  const before = await classified({ transactions, chain: null });
  const after = await classified({ transactions, chain });

  assert.equal(chain.scans.length, 1);
  assert.deepEqual(chain.reads, []);
  assert.deepEqual(after, before);
});

test("a run without a call made after the registry was deployed neither scans nor reads", async () => {
  const chain = stableChain();
  await classified({
    transactions: [
      { ...stableStake(), block_number: "40000000" },
      { ...at("0xc1", { to: THIRD_PARTY, data: "0x", logs: [], value: "1" }) },
      { ...stableStake(), hash: "0xc2", receipt_status: "0" },
    ],
    chain,
  });

  assert.deepEqual([chain.scans, chain.reads], [[], []]);
});

const stableRemove = () => at("0xa6", {
  data: executeData([{ byte: 0x23, input: commandInput(0x23, { pool: STABLE_POOL.address, recipient: WALLET }) }]),
  logs: [
    erc20(STABLE_POOL.address, WALLET, STABLE_POOL.address, 70n), burnErc20(STABLE_POOL.address, STABLE_POOL.address, 70n),
    erc20(TOKEN_A, STABLE_POOL.address, WALLET, 101n), erc20(TOKEN_B, STABLE_POOL.address, WALLET, 49n),
  ],
});
const stableReAdd = () => ({ ...stableAdd(), hash: "0xa7" });

test("a basic pool reward belongs to the episode open when it is claimed, and to none while closed", async () => {
  const closed = await accounted(
    await classified({ transactions: [stableAdd(), stableRemove(), stableClaim()], chain: stableChain() }),
    STABLE_PRICES,
  );
  assert.deepEqual(closed.deposits.map((deposit) => [deposit.depositId, deposit.status]), [[STABLE_DEPOSIT, "closed"]]);
  assert.deepEqual(closed.rewards.map((reward) => reward.ownerStatus), ["unresolved"]);

  const reopened = await accounted(
    await classified({ transactions: [stableAdd(), stableRemove(), stableReAdd(), stableClaim()], chain: stableChain() }),
    STABLE_PRICES,
  );
  assert.deepEqual(reopened.rewards.map((reward) => [reward.ownerStatus, reward.linkedEntityId]), [
    ["manual_deposit", `${STABLE_DEPOSIT}:2`],
  ]);
});

const routerClaim = (...extra: Array<{ byte: number; input: `0x${string}` }>) => at("0xa8", {
  data: executeData([{ byte: 0x2d, input: commandInput(0x2d, { gauge: STABLE_GAUGE, recipient: WALLET }) }, ...extra]),
  logs: [mintErc20(AERO, WALLET, 9n)],
});

test("emissions of a router claim or a direct unstake belong to the deposit only when one gauge can have paid them", async () => {
  // Built after the add, so that it is the later transaction.
  const owners = async (last: () => MoralisDecodedTransaction) => (await accounted(
    await classified({ transactions: [stableAdd(), last()], chain: stableChain() }),
    STABLE_PRICES,
  )).rewards.map((reward) => reward.linkedEntityId);
  const paying = () => at("0xa9", {
    to: STABLE_GAUGE,
    data: encodeFunctionData({ abi: GAUGE_ABI, functionName: "withdraw", args: [70n] }),
    logs: [erc20(STABLE_POOL.address, STABLE_GAUGE, WALLET, 70n), mintErc20(AERO, WALLET, 9n)],
  });

  assert.deepEqual(await owners(routerClaim), [STABLE_DEPOSIT]);
  assert.deepEqual(await owners(paying), [STABLE_DEPOSIT]);
  assert.deepEqual(await owners(() => routerClaim({ byte: 0x2a, input: commandInput(0x2a, { gauge: THIRD_PARTY }) })), [null]);
});

const removeShares = (hash: string, shares: bigint) => at(hash, {
  data: executeData([{ byte: 0x23, input: commandInput(0x23, { pool: STABLE_POOL.address, recipient: WALLET }) }]),
  logs: [
    erc20(STABLE_POOL.address, WALLET, STABLE_POOL.address, shares), burnErc20(STABLE_POOL.address, STABLE_POOL.address, shares),
    erc20(TOKEN_A, STABLE_POOL.address, WALLET, shares), erc20(TOKEN_B, STABLE_POOL.address, WALLET, shares),
  ],
});
const addToGauge = () => at("0xc0", {
  data: executeData([
    { byte: 0x22, input: commandInput(0x22, { tokenA: TOKEN_A, tokenB: TOKEN_B, recipient: ROUTER }) },
    { byte: 0x29, input: commandInput(0x29, { gauge: STABLE_GAUGE }) },
  ]),
  logs: [
    erc20(TOKEN_A, WALLET, STABLE_POOL.address, 100n), erc20(TOKEN_B, WALLET, STABLE_POOL.address, 50n),
    mintErc20(STABLE_POOL.address, ROUTER, 70n), erc20(STABLE_POOL.address, ROUTER, STABLE_GAUGE, 70n),
  ],
});
const renamed = (tx: MoralisDecodedTransaction, hash: string) => ({ ...tx, hash });
const stableRun = async (...build: Array<() => MoralisDecodedTransaction>) =>
  classified({ transactions: build.map((item) => item()), chain: stableChain() });
const states = (accounting: Awaited<ReturnType<typeof accounted>>) =>
  accounting.deposits.map((deposit) => [deposit.depositId, deposit.status, deposit.coverageStatus]);

test("a partial removal keeps the basic deposit open, so a later restake and claim stay its own", async () => {
  const accounting = await accounted(
    await stableRun(stableAdd, stableStake, stableUnstake, () => removeShares("0xc1", 10n), () => renamed(stableStake(), "0xc2"), stableClaim),
    STABLE_PRICES,
  );

  assert.deepEqual(states(accounting), [[STABLE_DEPOSIT, "open", "full"]]);
  assert.equal(accounting.deposits[0]!.closedAt, null);
  assert.deepEqual(accounting.deposits[0]!.lifecycle.map((entry) => entry.txHash), ["0xa1", "0xa2", "0xa4", "0xc1", "0xc2", "0xa3"]);
  assert.deepEqual(accounting.rewards.map((reward) => [reward.ownerStatus, reward.linkedEntityId]), [["manual_deposit", STABLE_DEPOSIT]]);
  const rows = await materialized(accounting, poolContext(STABLE_POOL, ["AAA", "BBB"]));
  assert.deepEqual(rows.deposits.map((row) => row.status), ["open_active"]);
});

test("the deposit closes when the removed shares reach the added ones, also for adds staked at once", async () => {
  const closed = await accounted(
    await stableRun(addToGauge, () => removeShares("0xc1", 10n), () => removeShares("0xc3", 60n), stableClaim),
    STABLE_PRICES,
  );
  assert.deepEqual(states(closed), [[STABLE_DEPOSIT, "closed", "full"]]);
  assert.deepEqual(closed.rewards.map((reward) => reward.ownerStatus), ["unresolved"]);

  const reopened = await accounted(
    await stableRun(addToGauge, () => removeShares("0xc3", 70n), stableReAdd, () => removeShares("0xc4", 30n), stableClaim),
    STABLE_PRICES,
  );
  assert.deepEqual(states(reopened), [[STABLE_DEPOSIT, "closed", "full"], [`${STABLE_DEPOSIT}:2`, "open", "full"]]);
  assert.deepEqual(reopened.rewards.map((reward) => reward.linkedEntityId), [`${STABLE_DEPOSIT}:2`]);
});

test("removing more shares than the history added claims no closure", async () => {
  for (const build of [[stableAdd, () => removeShares("0xc1", 80n)], [() => removeShares("0xc1", 10n)]]) {
    const accounting = await accounted(await stableRun(...build), STABLE_PRICES);

    assert.deepEqual(states(accounting), [[STABLE_DEPOSIT, "unknown", "partial"]]);
    assert.equal(accounting.deposits[0]!.closedAt, null);
    assert.ok(accounting.deposits[0]!.reasonCodes.includes("position_remaining_liquidity_unknown"));
  }
});

test("without the share quantity of an add, closure is unknown", async () => {
  const { events, links } = await stableRun(stableAdd, () => removeShares("0xc1", 70n));
  const [add, remove] = events;
  const accounting = await accounted(
    { events: [{ ...add!, metadataJson: { ...add!.metadataJson, poolShareAmountRaw: undefined } }, remove!], links },
    STABLE_PRICES,
  );

  assert.deepEqual(states(accounting), [[STABLE_DEPOSIT, "unknown", "partial"]]);
});

test("share quantities add up across incremental classification runs", async () => {
  const runs = [await stableRun(stableAdd), await stableRun(() => removeShares("0xc1", 10n)), await stableRun(stableClaim)];
  const joined = { events: runs.flatMap((run) => run.events), links: runs.flatMap((run) => run.links) };
  const accounting = await accounted(joined, STABLE_PRICES);

  assert.deepEqual(states(accounting), [[STABLE_DEPOSIT, "open", "full"]]);
  assert.deepEqual(accounting.rewards.map((reward) => reward.linkedEntityId), [STABLE_DEPOSIT]);
});

test("an Aerodrome basic withdrawal still closes its deposit", async () => {
  const { events, links } = await stableRun(stableAdd, () => removeShares("0xc1", 10n));
  const legacy = events.map((event) => ({ ...event, metadataJson: { ...event.metadataJson, protocolVersion: "aerodrome" } }));

  assert.deepEqual(states(await accounted({ events: legacy, links }, STABLE_PRICES)), [[STABLE_DEPOSIT, "closed", "full"]]);
});

test("one registry scan serves a whole run and the runs of other wallets", async () => {
  const chain = stableChain();
  await classified({ transactions: [stableAdd(), stableStake(), stableClaim(), stableUnstake(), stableFees()], chain });
  await classified({ transactions: [stableStake()], wallet: THIRD_PARTY, chain });

  assert.equal(chain.scans.length, 1);
  assert.deepEqual(chain.reads, [`${STABLE_POOL.address}:POOL_TYPE`]);
});

/** SYNTHETIC concentrated pool and gauge that exist only in the registry logs. */
const NEW_CL_POOL: ChainPool = {
  address: "0xcccc000000000000000000000000000000000001",
  factory: CL_FACTORY,
  type: "CL",
  token0: TOKEN_A,
  token1: TOKEN_B,
  gauge: "0xcccc000000000000000000000000000000000002",
};
const CL_GAUGE_ABI = parseAbi(["function deposit(uint256)", "function withdraw(uint256)", "function getReward(uint256)", "function stake(uint256)"]);
const clCall = (hash: string, functionName: "deposit" | "withdraw" | "getReward" | "stake", logs: Parameters<typeof buildTx>[0]["logs"]) =>
  at(hash, { to: NEW_CL_POOL.gauge!, data: encodeFunctionData({ abi: CL_GAUGE_ABI, functionName, args: [5n] }), logs });

test("direct stake, claim and unstake on any concentrated gauge of the registry name the position", async () => {
  const gauge = NEW_CL_POOL.gauge!;
  const classification = await classified({
    transactions: [
      open(),
      clCall("0xd1", "deposit", [nft(WALLET, gauge, 5n)]),
      clCall("0xd2", "getReward", [mintErc20(AERO, WALLET, 9n), emissionsClaimed(gauge, WALLET, 5n, 9n)]),
      // Unstaking pays what is pending, stated only by the gauge's own log.
      clCall("0xd3", "withdraw", [nft(gauge, WALLET, 5n), mintErc20(AERO, WALLET, 4n), emissionsClaimed(gauge, WALLET, 5n, 4n)]),
    ],
    chain: basicPoolChain({ pools: [NEW_CL_POOL] }),
  });
  const later = classification.events.filter((event) => event.txHash !== "0x01");

  assert.deepEqual(later.map((event) => [event.eventType, event.metadataJson!.protocolVersion]), [
    ["manual_gauge_stake", "aero"], ["manual_gauge_reward_claim", "aero"],
    ["manual_gauge_unstake", "aero"], ["manual_gauge_reward_claim", "aero"],
  ]);
  assert.deepEqual([0, 2, 3].map((index) => later[index]!.metadataJson!.depositId), Array(3).fill(`8453:${NPM}:5`));
});

test("tokens sent by an unrecognized call to a registry gauge are not capital leaving the wallet", async () => {
  const classification = await classified({
    transactions: [clCall("0xd4", "stake", [erc20(TOKEN_A, WALLET, NEW_CL_POOL.gauge!, 5n)])],
    chain: basicPoolChain({ pools: [NEW_CL_POOL] }),
  });

  assert.deepEqual(classification.events.map((event) => [event.eventType, event.coverageStatus]), [
    ["protocol_contract_call_unmapped", "unresolved"],
  ]);
});

const HOUR_MS = 60 * 60 * 1000;
/** The cursor sits before the synthetic transactions, and the stable pool is created after the first sync. */
async function chainSyncedBeforeThePool() {
  const pools: ChainPool[] = [NEW_CL_POOL];
  const chain = basicPoolChain({ pools, tip: 52_999_999n });
  await classified({ transactions: [stableStake()], chain });
  pools.push({ ...STABLE_POOL, block: 53_000_000n });
  const age = (ms: number) => { chain.memory.state.sync = { ...chain.memory.state.sync!, syncedAt: new Date(Date.now() - ms) }; };
  return { chain, age };
}

test("a newer call to a gauge the catalog lacks refreshes it before classifying, an hour after the last sync", async () => {
  const { chain, age } = await chainSyncedBeforeThePool();

  await classified({ transactions: [stableAdd(), stableStake()], chain });
  assert.equal(chain.scans.length, 1);

  age(HOUR_MS);
  const classification = await classified({ transactions: [stableAdd(), stableStake(), stableClaim()], chain });
  assert.deepEqual(chain.scans.map((scan) => scan.fromBlock), [52688310n, 53_000_000n]);
  assert.deepEqual(classification.events.map((event) => event.metadataJson!.depositId), Array(3).fill(STABLE_DEPOSIT));
});

test("a router command naming a pool the catalog lacks refreshes it too, but older transactions never do", async () => {
  const { chain, age } = await chainSyncedBeforeThePool();
  age(HOUR_MS);

  await classified({ transactions: [{ ...stableStake(), block_number: "52999999" }], chain });
  assert.equal(chain.scans.length, 1);
  await classified({ transactions: [{ ...stableStake(), receipt_status: "0" }], chain });
  assert.equal(chain.scans.length, 1);

  await classified({ transactions: [stableRemove()], chain });
  assert.equal(chain.scans.length, 2);
});

test("a failed early refresh fails the run before anything is persisted", async () => {
  const { chain, age } = await chainSyncedBeforeThePool();
  age(HOUR_MS);
  chain.catalog.findLogs = async () => { throw new Error("HYPERSYNC_UNAVAILABLE"); };

  await assert.rejects(classified({ transactions: [stableStake()], chain }), /HYPERSYNC_UNAVAILABLE/);
  assert.deepEqual(persisted(), []);
});

test("a plain transfer of pool shares to another address is persisted as a cash out with its movement", async () => {
  const shares = at("0xd1", {
    to: STABLE_POOL.address,
    data: encodeFunctionData({ abi: parseAbi(["function transfer(address, uint256)"]), functionName: "transfer", args: [THIRD_PARTY as `0x${string}`, 70n] }),
    logs: [erc20(STABLE_POOL.address, WALLET, THIRD_PARTY, 70n)],
  });
  const { events } = await classified({ transactions: [shares], chain: stableChain() });

  assert.deepEqual(events.map((event) => [event.eventType, event.coverageStatus]), [["cash_out_token_transfer", "full"]]);
  const movements = (events[0] as unknown as { evidenceJson: { movements: Row[] } }).evidenceJson.movements;
  assert.deepEqual(movements.map((movement) => [movement.direction, movement.tokenAddress, movement.amountRaw]), [["out", STABLE_POOL.address, "70"]]);
});
