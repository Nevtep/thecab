/**
 * Aero basic (volatile/stable) pool liquidity through the Metarouter (S10).
 * Inputs are SYNTHETIC (protocols/aero/syntheticMetarouterTx.ts).
 */
import assert from "node:assert/strict";
import test from "node:test";

import type { Address, MoralisDecodedTransaction } from "@/server/analysis/decoded-history";
import {
  GAUGE, POOL, ROUTER, THIRD_PARTY, TOKEN_A, TOKEN_B, WALLET,
  buildTx, burnErc20, commandInput, erc20, executeData, mintErc20, registry,
} from "@/server/protocols/aero/syntheticMetarouterTx";

import { classifyTransactionsChronologically } from "./chronological-classifier";

function classify(tx: MoralisDecodedTransaction) {
  const [item] = classifyTransactionsChronologically({
    transactions: [tx], walletAddress: WALLET as Address, chainId: 8453, registry: registry(),
  });
  return [item!.classification, ...(item!.additionalClassifications ?? [])];
}

const flows = (movements: Array<{ direction?: string; tokenAddress?: string | null; amountRaw: string | null }> | undefined) =>
  (movements ?? []).map((movement) => `${movement.direction}:${movement.tokenAddress}:${movement.amountRaw}`).sort();

const identity = {
  depositKind: "basic_amm",
  depositId: `8453:basic_amm:${POOL}`,
  poolAddress: POOL,
  poolId: `8453:${POOL}`,
  shareTokenAddress: POOL,
};
const hasIdentity = (metadata: Record<string, unknown> | undefined) => {
  for (const [key, value] of Object.entries(identity)) assert.equal(metadata?.[key], value, key);
};

const add = (recipient: string) => ({ byte: 0x22, input: commandInput(0x22, { tokenA: TOKEN_A, tokenB: TOKEN_B, recipient }) });
const remove = { byte: 0x23, input: commandInput(0x23, { pool: POOL, recipient: WALLET }) };

test("adding liquidity is a deposit in the pool that minted the shares and received both tokens", () => {
  const events = classify(buildTx({
    data: executeData([add(WALLET)]),
    logs: [erc20(TOKEN_A, WALLET, POOL, 100n), erc20(TOKEN_B, WALLET, POOL, 50n), mintErc20(POOL, WALLET, 70n)],
  }));

  assert.deepEqual(events.map((event) => event.eventType), ["manual_pool_deposit_router"]);
  assert.equal(events[0]!.coverageStatus, "full");
  assert.equal(events[0]!.eventFamily, "deposit");
  hasIdentity(events[0]!.metadataJson);
  // The calldata does not say stable or volatile; enrichment reads it from the pool.
  assert.equal(events[0]!.metadataJson!.stable, null);
  assert.deepEqual(flows(events[0]!.movements), [`in:${POOL}:70`, `out:${TOKEN_A}:100`, `out:${TOKEN_B}:50`]);
});

test("shares minted to the router and staked keep one basic deposit identity", () => {
  const events = classify(buildTx({
    data: executeData([add(ROUTER), { byte: 0x29, input: commandInput(0x29, { gauge: GAUGE }) }]),
    logs: [
      erc20(TOKEN_A, WALLET, POOL, 100n), erc20(TOKEN_B, WALLET, POOL, 50n),
      mintErc20(POOL, ROUTER, 70n), erc20(POOL, ROUTER, GAUGE, 70n),
    ],
  }));

  assert.deepEqual(events.map((event) => event.eventType), ["manual_pool_deposit_router", "manual_gauge_stake"]);
  assert.ok(events.every((event) => event.coverageStatus === "full"));
  events.forEach((event) => hasIdentity(event.metadataJson));
});

test("removing liquidity withdraws what the named pool paid out against burned shares", () => {
  const events = classify(buildTx({
    data: executeData([remove]),
    logs: [erc20(POOL, WALLET, POOL, 70n), burnErc20(POOL, POOL, 70n), erc20(TOKEN_A, POOL, WALLET, 101n), erc20(TOKEN_B, POOL, WALLET, 49n)],
  }));

  assert.deepEqual(events.map((event) => event.eventType), ["manual_pool_withdraw_router"]);
  assert.equal(events[0]!.coverageStatus, "full");
  hasIdentity(events[0]!.metadataJson);
  assert.deepEqual(flows(events[0]!.movements), [`in:${TOKEN_A}:101`, `in:${TOKEN_B}:49`, `out:${POOL}:70`]);
});

test("unstaking shares that the same batch removes carries the identity of that pool", () => {
  const events = classify(buildTx({
    data: executeData([{ byte: 0x2a, input: commandInput(0x2a, { gauge: GAUGE }) }, remove]),
    logs: [
      erc20(POOL, GAUGE, WALLET, 70n), erc20(POOL, WALLET, POOL, 70n), burnErc20(POOL, POOL, 70n),
      erc20(TOKEN_A, POOL, WALLET, 101n), erc20(TOKEN_B, POOL, WALLET, 49n),
    ],
  }));

  assert.deepEqual(events.map((event) => event.eventType), ["manual_gauge_unstake", "manual_pool_withdraw_router"]);
  assert.ok(events.every((event) => event.coverageStatus === "full"));
  events.forEach((event) => hasIdentity(event.metadataJson));
});

test("without logs that name one pool nothing is guessed", () => {
  const noMint = classify(buildTx({
    data: executeData([add(WALLET)]),
    logs: [erc20(TOKEN_A, WALLET, POOL, 100n), erc20(TOKEN_B, WALLET, POOL, 50n)],
  }));
  assert.ok(noMint.every((event) => event.eventType !== "manual_pool_deposit_router"));
  assert.ok(noMint.some((event) => event.coverageStatus === "unresolved" && event.reasonCodes.includes("metarouter_operation_without_evidence")));

  const noBurn = classify(buildTx({ data: executeData([remove]), logs: [erc20(TOKEN_A, POOL, WALLET, 101n)] }));
  assert.ok(noBurn.every((event) => event.eventType !== "manual_pool_withdraw_router"));
});

test("shares minted to somebody else are not this wallet's deposit", () => {
  const events = classify(buildTx({
    data: executeData([add(THIRD_PARTY)]),
    logs: [erc20(TOKEN_A, WALLET, POOL, 100n), erc20(TOKEN_B, WALLET, POOL, 50n), mintErc20(POOL, THIRD_PARTY, 70n)],
  }));
  const [deposit] = events;
  assert.equal(deposit!.metadataJson!.depositId, undefined);
  assert.ok(deposit!.reasonCodes.includes("metarouter_recipient_outside_wallet"));
});

test("a swap against the same pool leaves the liquidity amounts unseparated", () => {
  const events = classify(buildTx({
    data: executeData([{ byte: 0x08, input: commandInput(0x08, { pools: [POOL], tokenIn: TOKEN_A, recipient: ROUTER }) }, add(WALLET)]),
    logs: [
      erc20(TOKEN_A, WALLET, POOL, 40n), erc20(TOKEN_B, POOL, ROUTER, 20n),
      erc20(TOKEN_A, WALLET, POOL, 60n), erc20(TOKEN_B, ROUTER, POOL, 20n), mintErc20(POOL, WALLET, 30n),
    ],
  }));
  const deposit = events.find((event) => event.eventType === "manual_pool_deposit_router")!;
  assert.equal(deposit.coverageStatus, "partial");
  assert.ok(deposit.reasonCodes.includes("v2_liquidity_amounts_not_separable"));
  assert.ok(flows(deposit.movements).every((flow) => flow.includes(POOL)));
});

const addLogs = (a: bigint, b: bigint, shares: bigint, recipient = WALLET) =>
  [erc20(TOKEN_A, WALLET, POOL, a), erc20(TOKEN_B, WALLET, POOL, b), mintErc20(POOL, recipient, shares)];

test("add, remove and add again keep three operations with their own quantities", () => {
  const events = classify(buildTx({
    data: executeData([add(WALLET), remove, add(WALLET)]),
    logs: [
      ...addLogs(100n, 50n, 70n),
      erc20(POOL, WALLET, POOL, 70n), burnErc20(POOL, POOL, 70n), erc20(TOKEN_A, POOL, WALLET, 101n), erc20(TOKEN_B, POOL, WALLET, 49n),
      ...addLogs(30n, 20n, 25n),
    ],
  }));

  assert.deepEqual(events.map((event) => [event.eventType, flows(event.movements)]), [
    ["manual_pool_deposit_router", [`in:${POOL}:70`, `out:${TOKEN_A}:100`, `out:${TOKEN_B}:50`]],
    ["manual_pool_withdraw_router", [`in:${TOKEN_A}:101`, `in:${TOKEN_B}:49`, `out:${POOL}:70`]],
    ["manual_pool_deposit_router", [`in:${POOL}:25`, `out:${TOKEN_A}:30`, `out:${TOKEN_B}:20`]],
  ]);
});

test("another recipient's capital is not added to the wallet's deposit", () => {
  const events = classify(buildTx({
    data: executeData([add(WALLET), add(THIRD_PARTY)]),
    logs: [...addLogs(100n, 50n, 70n), ...addLogs(30n, 20n, 25n, THIRD_PARTY)],
  }));

  assert.deepEqual(events.map((event) => [event.metadataJson!.depositId, flows(event.movements)]), [
    [identity.depositId, [`in:${POOL}:70`, `out:${TOKEN_A}:100`, `out:${TOKEN_B}:50`]],
    [undefined, [`out:${TOKEN_A}:30`, `out:${TOKEN_B}:20`]],
  ]);
});

test("two adds that the logs show as one mint are not booked to a deposit", () => {
  const events = classify(buildTx({
    data: executeData([add(WALLET), add(WALLET)]),
    logs: addLogs(130n, 70n, 95n),
  }));

  assert.ok(events.every((event) => event.metadataJson!.depositId === undefined));
  assert.ok(events.some((event) => event.coverageStatus === "unresolved" && event.reasonCodes.includes("metarouter_operation_without_evidence")));
});

for (const [label, onward] of [
  ["moved on to somebody else", [erc20(POOL, ROUTER, THIRD_PARTY, 70n)]],
  ["left in the router", []],
] as const) {
  test(`shares minted to the router and ${label} are not a wallet deposit`, () => {
    const events = classify(buildTx({
      data: executeData([add(ROUTER)]),
      logs: [...addLogs(100n, 50n, 70n, ROUTER), ...onward],
    }));

    assert.equal(events[0]!.metadataJson!.depositId, undefined);
    assert.ok(events[0]!.reasonCodes.includes("metarouter_recipient_outside_wallet"));
  });
}
