/**
 * Aero events end to end: classification task, price hydration, accounting and
 * materializers. Metarouter inputs are SYNTHETIC (protocols/aero/syntheticMetarouterTx.ts);
 * the LP migration is the real fixture.
 */
import assert from "node:assert/strict";
import test, { mock } from "node:test";

import { getTableName, type Table } from "drizzle-orm";

import type { MoralisDecodedTransaction } from "@/server/analysis/decoded-history";
import type { EngineV2DomainEventLike, EngineV2EntityLinkLike } from "@/server/analysis/engine-v2/accounting";
import { MIGRATION_WALLET, migrationRegistry, migrationTx } from "@/server/protocols/aero/migrationFixtureTx";
import {
  NPM, POOL, ROUTER, THIRD_PARTY, TOKEN_A, TOKEN_B, WALLET,
  buildTx, burnErc20, commandInput, erc20, executeData, nftMint, npmEvent, registry,
} from "@/server/protocols/aero/syntheticMetarouterTx";

type Row = Record<string, unknown>;

const written = new Map<string, Row[]>();
let hashes: string[] = [];
mock.module("@/server/db/client", {
  namedExports: {
    getDb: () => ({
      select: () => ({ from: () => ({ where: async () => hashes.map((txHash) => ({ id: txHash, txHash })) }) }),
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
}) {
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

async function materialized(accounting: Awaited<ReturnType<typeof accounted>>) {
  const materializers = await import("@/server/analysis/engine-v2/materializers/dataview-materializers");
  return {
    deposits: materializers.materializeDepositRows(accounting).map((row) => row.rowJson),
    pools: materializers.materializePoolRows(accounting).map((row) => row.rowJson),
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
