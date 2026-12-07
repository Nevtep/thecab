/**
 * Direct calls to the Aero position manager, gauges and basic pools (S12): no
 * router, the effect still comes from the logs. The three transactions named
 * "real" are the user's; every other transaction here is SYNTHETIC.
 */
import assert from "node:assert/strict";
import test from "node:test";

import { encodeFunctionData, parseAbi, type Abi, type Hex } from "viem";

import type { Address, MoralisDecodedTransaction } from "@/server/analysis/decoded-history";
import { accountRewards } from "@/server/analysis/engine-v2/accounting/reward-accounting";
import { accountManualDeposits } from "@/server/analysis/engine-v2/accounting/deposit-accounting";
import {
  loadSnapshotTransactions, SNAPSHOT_WALLET_ADDRESS,
} from "@/server/analysis/engine-v2/regression/classification-snapshot";
import { getBundledAbi } from "@/server/protocols/aero/bundledAbis";
import { directFixture as fixture, directTx as fixtureTx, type DirectFixtureName } from "@/server/protocols/aero/directFixtureTx";
import {
  AERO, BASIC_POOL, GAUGE, NPM, POOL, SAERO, THIRD_PARTY, TOKEN_A, TOKEN_B, WALLET,
  buildTx, burnErc20, commandInput, emissionsClaimed, erc20, executeData, mintErc20, nft, nftBurn, nftMint, npmEvent, poolClaimed, registry,
} from "@/server/protocols/aero/syntheticMetarouterTx";
import { lookupProtocolContract } from "@/server/protocols/registry";
import { AERO_USDC_POOL, CL_POOLS, aeroFacts } from "@/server/protocols/aero/basicPoolChain";

import { classifyAeroDirectTransaction } from "./aero-direct-classifier";
import { classifyTransactionsChronologically } from "./chronological-classifier";

const FIXTURE_WALLET = "0xb4cdced602d0cf229996dd2055147e145e0f7a10";
const USDC = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913";
const CBBTC = "0xcbb7c0000ab88b473b1f5afd9ef808440eed33bf";
const REAL_GAUGE = "0x5b14d6d194e49330647eb4717010ade1b1b3f8b5";
const REAL_CL_POOL = "0xbb5507daae822ba89c4da61bbfdf4b49a1666bac";
const DEPOSIT = `8453:${NPM}:5768774`;
const TRANSFER = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";

/** Amounts of one token that the raw receipt moved to the wallet. */
const received = (name: DirectFixtureName, token: string) => fixture(name).logs
  .filter((log) => log.address === token && log.topics[0] === TRANSFER && log.topics[2]?.endsWith(FIXTURE_WALLET.slice(2)))
  .map((log) => BigInt(log.data).toString());

const POOL_IMPLEMENTATION = "0x0526cf035c1156b5c598b0d3c2445e38af2e8bde";

function classify(tx: MoralisDecodedTransaction, walletAddress: string = WALLET, history: MoralisDecodedTransaction[] = []) {
  const [item] = classifyTransactionsChronologically({
    transactions: [tx], historyTransactions: history, walletAddress: walletAddress as Address, chainId: 8453, registry: registry(), basicFacts: aeroFacts(),
  });
  return [item!.classification, ...(item!.additionalClassifications ?? [])];
}

const flows = (movements: Array<{ direction?: string; tokenAddress?: string | null; amountRaw: string | null; assetType: string }> | undefined) =>
  (movements ?? [])
    .filter((movement) => movement.assetType !== "erc721")
    .map((movement) => `${movement.direction}:${movement.tokenAddress}:${movement.amountRaw}`)
    .sort();

const summary = (events: ReturnType<typeof classify>) =>
  events.map((event) => [event.eventType, event.coverageStatus, event.reasonCodes, flows(event.movements)]);

const asDomainEvents = (events: ReturnType<typeof classify>, tx: MoralisDecodedTransaction) => events.map((event, index) => ({
  id: String(index),
  chainId: 8453,
  walletAddress: FIXTURE_WALLET,
  sequenceIndex: index,
  txHash: tx.hash,
  occurredAt: new Date(tx.block_timestamp!),
  eventType: event.eventType,
  eventFamily: event.eventFamily,
  coverageStatus: event.coverageStatus,
  confidence: event.confidence,
  reasonCodes: event.reasonCodes,
  metadataJson: event.metadataJson,
  evidenceJson: { ...event.evidence, movements: event.movements },
}));

// Real transactions.

test("real direct gauge withdrawal unstakes the position and claims exactly the AERO it paid", () => {
  const tx = fixtureTx("direct-gauge-withdraw");
  const events = classify(tx, FIXTURE_WALLET);
  const [aero] = received("direct-gauge-withdraw", AERO);

  assert.equal(aero, "1440800645293981245617");
  assert.deepEqual(summary(events), [
    ["manual_gauge_reward_claim", "full", [], [`in:${AERO}:${aero}`]],
    ["manual_gauge_unstake", "full", [], []],
  ]);
  assert.ok(events.every((event) => event.metadataJson!.depositId === DEPOSIT));
  assert.equal(events[0]!.metadataJson!.claimContract, REAL_GAUGE);
  assert.deepEqual(events[0]!.metadataJson!.claimTokenIds, ["5768774"]);
  assert.equal(events[1]!.metadataJson!.gaugeAddress, REAL_GAUGE);

  const domain = asDomainEvents(events, tx);
  const rewards = accountRewards({ events: domain, deposits: accountManualDeposits({ events: domain }) });
  assert.deepEqual(rewards.map((reward) => [reward.ownerStatus, reward.linkedEntityId, reward.amountRaw]), [
    ["manual_deposit", DEPOSIT, aero],
  ]);
});

test("real direct position manager multicall withdraws the principal and burns the position", () => {
  const events = classify(fixtureTx("direct-npm-multicall"), FIXTURE_WALLET);
  const [cbbtc] = received("direct-npm-multicall", CBBTC);

  assert.equal(cbbtc, "111567201");
  assert.deepEqual(summary(events), [["manual_position_withdraw", "full", [], [`in:${CBBTC}:${cbbtc}`]]]);
  const metadata = events[0]!.metadataJson!;
  assert.deepEqual(
    [metadata.depositId, metadata.positionBurned, metadata.poolId],
    [DEPOSIT, true, `8453:${REAL_CL_POOL}`],
  );
});

test("the real pool call is claimFees as the verified volatile pool implementation declares it", () => {
  const tx = fixture("basic-volatile-pool-call");

  assert.deepEqual([tx.to, lookupProtocolContract(8453, tx.to)], [BASIC_POOL, null]);
  assert.equal(getBundledAbi(8453, POOL_IMPLEMENTATION)!.source.contractName, "VolatilePool");
  const data = encodeFunctionData({
    abi: getBundledAbi(8453, POOL_IMPLEMENTATION)!.abi as Abi, functionName: "claimFees", args: [FIXTURE_WALLET, FIXTURE_WALLET],
  });
  assert.equal(data, tx.input);
});

test("real basic pool fee claim books both tokens to the pool and names its basic deposit", () => {
  const tx = fixtureTx("basic-volatile-pool-call");
  const events = classify(tx, FIXTURE_WALLET);
  const [aero] = received("basic-volatile-pool-call", AERO);
  const [usdc] = received("basic-volatile-pool-call", USDC);

  assert.deepEqual([aero, usdc], ["22087002664144216206", "8687507"]);
  assert.deepEqual(summary(events), [
    ["manual_pool_fee_claim", "full", [], [`in:${AERO}:${aero}`, `in:${USDC}:${usdc}`].sort()],
  ]);
  const metadata = events[0]!.metadataJson!;
  // Accounting decides whether the wallet has that deposit open.
  assert.deepEqual(
    [metadata.poolId, metadata.claimContract, metadata.depositId],
    [`8453:${BASIC_POOL}`, BASIC_POOL, `8453:basic_amm:${BASIC_POOL}`],
  );

  const rewards = accountRewards({ events: asDomainEvents(events, tx) });
  assert.deepEqual(rewards.map((reward) => [reward.tokenAddress, reward.amountRaw, reward.ownerStatus, reward.affectsTotals]), [
    [AERO, aero, "unresolved", false],
    [USDC, usdc, "unresolved", false],
  ]);
});

// SYNTHETIC from here on.

const npm = (functionName: string, args: unknown[]) =>
  encodeFunctionData({ abi: getBundledAbi(8453, NPM)!.abi as Abi, functionName, args });
const mintParams = {
  token0: TOKEN_A, token1: TOKEN_B, tickSpacing: 100, tickLower: -100, tickUpper: 100, amount0Desired: 10n,
  amount1Desired: 20n, amount0Min: 0n, amount1Min: 0n, recipient: WALLET, deadline: 1n, sqrtPriceX96: 0n,
};
const increaseParams = { tokenId: 7n, amount0Desired: 3n, amount1Desired: 4n, amount0Min: 0n, amount1Min: 0n, deadline: 1n };
const decreaseParams = { tokenId: 7n, liquidity: 1n, amount0Min: 0n, amount1Min: 0n, deadline: 1n };
const collectParams = (recipient: string = WALLET) => ({ tokenId: 7n, recipient, amount0Max: 100n, amount1Max: 100n });
const toNpm = (data: Hex, logs: Parameters<typeof buildTx>[0]["logs"], hash?: string) => buildTx({ to: NPM, data, logs, hash });
const paidIn = (amount0: bigint, amount1: bigint) => [erc20(TOKEN_A, WALLET, POOL, amount0), erc20(TOKEN_B, WALLET, POOL, amount1)];
const paidOut = (amount0: bigint, amount1: bigint) => [erc20(TOKEN_A, POOL, WALLET, amount0), erc20(TOKEN_B, POOL, WALLET, amount1)];
const deposit7 = `8453:${NPM}:7`;
const mintTx = toNpm(npm("mint", [mintParams]), [
  ...paidIn(10n, 20n), nftMint(WALLET, 7n), npmEvent("IncreaseLiquidity", 7n, 10n, 20n),
], "0x01");
const later = (tx: MoralisDecodedTransaction) => ({ ...tx, block_number: "53000001", block_timestamp: "2026-11-02T00:00:00.000Z" });

test("synthetic direct mint opens the position with what the pool received", () => {
  const events = classify(mintTx);

  assert.deepEqual(summary(events), [
    ["manual_position_created", "full", [], [`out:${TOKEN_A}:10`, `out:${TOKEN_B}:20`]],
  ]);
  assert.deepEqual([events[0]!.metadataJson!.depositId, events[0]!.metadataJson!.poolId], [deposit7, `8453:${POOL}`]);
});

test("synthetic direct increaseLiquidity adds to the same position", () => {
  const events = classify(toNpm(npm("increaseLiquidity", [increaseParams]), [
    ...paidIn(3n, 4n), npmEvent("IncreaseLiquidity", 7n, 3n, 4n),
  ]));

  assert.deepEqual(summary(events), [["manual_position_increase", "full", [], [`out:${TOKEN_A}:3`, `out:${TOKEN_B}:4`]]]);
  assert.equal(events[0]!.metadataJson!.depositId, deposit7);
});

test("synthetic direct decreaseLiquidity alone moves nothing to the wallet", () => {
  assert.deepEqual(summary(classify(toNpm(npm("decreaseLiquidity", [decreaseParams]), [
    npmEvent("DecreaseLiquidity", 7n, 5n, 6n),
  ]))), [["manual_position_withdraw", "partial", ["principal_not_collected_in_tx"], []]]);
});

test("synthetic direct collect splits principal owed by an earlier decrease from fees", () => {
  const decrease = later(toNpm(npm("decreaseLiquidity", [decreaseParams]), [npmEvent("DecreaseLiquidity", 7n, 5n, 6n)], "0x02"));
  const collect = { ...later(toNpm(npm("collect", [collectParams()]), [
    ...paidOut(8n, 6n), npmEvent("Collect", 7n, 8n, 6n, WALLET),
  ], "0x03")), block_number: "53000002", block_timestamp: "2026-11-03T00:00:00.000Z" };

  assert.deepEqual(summary(classify(collect, WALLET, [mintTx, decrease])), [
    ["manual_position_withdraw", "full", [], [`in:${TOKEN_A}:5`, `in:${TOKEN_B}:6`]],
    ["manual_position_fee_claim", "full", [], [`in:${TOKEN_A}:3`]],
  ]);
});

test("synthetic direct collect without the opening stays unsplit", () => {
  const events = classify(toNpm(npm("collect", [collectParams()]), [...paidOut(8n, 6n), npmEvent("Collect", 7n, 8n, 6n, WALLET)]));

  assert.deepEqual(summary(events), [["manual_position_collect", "partial", ["position_collect_split_unresolved"], []]]);
});

test("synthetic direct burn closes the position", () => {
  const events = classify(toNpm(npm("burn", [7n]), [nftBurn(WALLET, 7n)]));

  assert.deepEqual(summary(events), [["manual_position_withdraw", "full", [], []]]);
  assert.deepEqual([events[0]!.metadataJson!.depositId, events[0]!.metadataJson!.positionBurned], [deposit7, true]);
});

test("synthetic collect sent to another address books nothing", () => {
  const events = classify(toNpm(npm("multicall", [[
    npm("decreaseLiquidity", [decreaseParams]), npm("collect", [collectParams(THIRD_PARTY)]),
  ]]), [
    npmEvent("DecreaseLiquidity", 7n, 5n, 6n),
    erc20(TOKEN_A, POOL, THIRD_PARTY, 5n), erc20(TOKEN_B, POOL, THIRD_PARTY, 6n),
    npmEvent("Collect", 7n, 5n, 6n, THIRD_PARTY),
  ]));

  assert.deepEqual(summary(events), [["manual_position_withdraw", "partial", ["recipient_outside_wallet"], []]]);
});

test("synthetic multicall with an unsupported subcall keeps the rest and an unresolved event", () => {
  const events = classify(toNpm(npm("multicall", [[
    npm("burn", [7n]), npm("safeTransferFrom", [WALLET, THIRD_PARTY, 8n]), "0xdeadbeef",
  ]]), [nftBurn(WALLET, 7n)]));

  assert.deepEqual(events.map((event) => [event.eventType, event.coverageStatus, event.reasonCodes]), [
    ["manual_position_withdraw", "partial", ["direct_call_unresolved_operations"]],
    ["protocol_contract_call_unmapped", "unresolved", ["direct_call_unresolved_operations"]],
  ]);
});

test("synthetic call that left none of its logs is unresolved", () => {
  const events = classify(toNpm(npm("increaseLiquidity", [increaseParams]), []));

  assert.deepEqual(events.map((event) => [event.eventType, event.coverageStatus, event.reasonCodes]), [
    ["protocol_contract_call_unmapped", "unresolved", ["direct_operation_without_evidence"]],
  ]);
});

for (const [label, to] of [["position manager", NPM], ["gauge", GAUGE], ["basic pool", BASIC_POOL]] as const) {
  test(`synthetic unknown selector on the ${label} is never guessed`, () => {
    const tx = buildTx({ to, data: "0xdeadbeef", logs: [mintErc20(AERO, WALLET, 5n), erc20(TOKEN_A, WALLET, POOL, 3n)] });
    const events = classify(tx);

    assert.equal(classifyAeroDirectTransaction({ tx, walletAddress: WALLET as Address, chainId: 8453, positionsBefore: () => ({ owed: [0n, 0n], openingKnown: false }) }), null);
    assert.deepEqual(events.map((event) => [event.eventType, event.coverageStatus, event.movements]), [
      ["protocol_contract_call_unmapped", "unresolved", []],
    ]);
  });
}

const gaugeAbi = parseAbi([
  "function deposit(uint256)", "function withdraw(uint256)", "function getReward(uint256)", "function getReward(address)",
]);
const toGauge = (functionName: "deposit" | "withdraw" | "getReward", arg: bigint | string, logs: Parameters<typeof buildTx>[0]["logs"]) =>
  buildTx({ to: GAUGE, data: encodeFunctionData({ abi: gaugeAbi, functionName, args: [arg] as never }), logs });

test("synthetic direct gauge deposit stakes the position and books fees collected on the way", () => {
  const stake = later(toGauge("deposit", 7n, [
    erc20(TOKEN_A, POOL, WALLET, 2n), npmEvent("Collect", 7n, 2n, 0n, WALLET), nft(WALLET, GAUGE, 7n),
  ]));
  const events = classify(stake, WALLET, [mintTx]);

  assert.deepEqual(summary(events), [
    ["manual_position_fee_claim", "full", [], [`in:${TOKEN_A}:2`]],
    ["manual_gauge_stake", "full", [], []],
  ]);
  assert.ok(events.every((event) => event.metadataJson!.depositId === deposit7));
});

test("synthetic V2 gauge withdrawal of its pool shares names the basic deposit; and so do its emissions", () => {
  const gauge = AERO_USDC_POOL.gauge!;
  const events = classify({ ...toGauge("withdraw", 50n, [erc20(BASIC_POOL, gauge, WALLET, 50n), mintErc20(AERO, WALLET, 9n)]), to_address: gauge });

  assert.deepEqual(summary(events), [
    ["manual_gauge_unstake", "full", [], [`in:${BASIC_POOL}:50`]],
    ["manual_gauge_reward_claim", "full", [], [`in:${AERO}:9`]],
  ]);
  assert.equal(events[0]!.metadataJson!.depositId, `8453:basic_amm:${BASIC_POOL}`);
  assert.deepEqual([events[1]!.metadataJson!.claimContract, events[1]!.metadataJson!.depositId], [gauge, `8453:basic_amm:${BASIC_POOL}`]);
});

test("synthetic gauge withdrawal without any log is unresolved", () => {
  assert.deepEqual(classify(toGauge("withdraw", 7n, [])).map((event) => [event.eventType, event.coverageStatus, event.reasonCodes]), [
    ["protocol_contract_call_unmapped", "unresolved", ["direct_operation_without_evidence"]],
  ]);
});

for (const [label, arg, tokenIds] of [["getReward(uint256)", 7n, ["7"]], ["getReward(address)", WALLET, []]] as const) {
  test(`synthetic direct ${label} claims the AERO the wallet received`, () => {
    const events = classify(toGauge("getReward", arg, [mintErc20(AERO, WALLET, 40n), emissionsClaimed(GAUGE, WALLET, 7n, 40n)]));

    assert.deepEqual(summary(events), [["manual_gauge_reward_claim", "full", [], [`in:${AERO}:40`]]]);
    assert.deepEqual(events[0]!.metadataJson!.claimTokenIds, tokenIds);
  });
}

const claimFees = (args: string[]) => encodeFunctionData({ abi: getBundledAbi(8453, POOL_IMPLEMENTATION)!.abi as Abi, functionName: "claimFees", args });
const toPool = (args: string[], logs: Parameters<typeof buildTx>[0]["logs"]) => buildTx({ to: BASIC_POOL, data: claimFees(args), logs });
const POOL_FEES = "0x00000000000000000000000000000000000000fe";

test("synthetic claimFees(address) reads the same Claim log", () => {
  assert.deepEqual(summary(classify(toPool([WALLET], [
    erc20(TOKEN_A, POOL_FEES, WALLET, 4n), poolClaimed(WALLET, WALLET, 4n, 0n),
  ]))), [["manual_pool_fee_claim", "full", [], [`in:${TOKEN_A}:4`]]]);
});

for (const [label, logs, status, reasons] of [
  ["sent to another recipient", [erc20(TOKEN_A, POOL_FEES, THIRD_PARTY, 4n), poolClaimed(WALLET, THIRD_PARTY, 4n, 0n)], "partial", ["recipient_outside_wallet"]],
  ["whose transfers do not match the log", [erc20(TOKEN_A, POOL_FEES, WALLET, 3n), poolClaimed(WALLET, WALLET, 4n, 0n)], "partial", ["pool_fee_transfers_unresolved", "wallet_flow_not_explained_by_operations"]],
  ["of nothing", [poolClaimed(WALLET, WALLET, 0n, 0n)], "partial", ["no_fees_received_by_wallet"]],
  ["without a Claim log", [burnErc20(BASIC_POOL, WALLET, 1n)], "unresolved", ["direct_operation_without_evidence"]],
] as const) {
  test(`synthetic fee claim ${label} books no quantity`, () => {
    const events = classify(toPool([WALLET, WALLET], [...logs]));

    assert.deepEqual(events.map((event) => [event.coverageStatus, event.reasonCodes, flows(event.movements)]), [[status, reasons, []]]);
  });
}

test("synthetic setApprovalForAll on the new escrow is a neutral approval", () => {
  const data = encodeFunctionData({ abi: parseAbi(["function setApprovalForAll(address,bool)"]), args: [GAUGE, true] });

  assert.deepEqual(summary(classify(buildTx({ to: SAERO, data, logs: [] }))), [["approval_protocol_contract", "full", [], []]]);
  assert.deepEqual(classify(buildTx({ to: NPM, data, logs: [] })).map((event) => event.eventType), ["manual_position_approval"]);
});

test("no transaction of the Aerodrome fixture is touched by the direct classifier", () => {
  const touched = loadSnapshotTransactions().filter((tx) => classifyAeroDirectTransaction({
    tx, walletAddress: SNAPSHOT_WALLET_ADDRESS as Address, chainId: 8453,
    positionsBefore: () => ({ owed: [0n, 0n], openingKnown: false }),
  }) !== null);

  assert.deepEqual(touched.map((tx) => tx.hash), []);
});

const claimPoolFees = (pool: string, recipient: string) => ({ byte: 0x2f, input: commandInput(0x2f, { pool, recipient }) });
/** The log shape of the real direct claim: the fee vault pays, then the pool states it in `Claim`. */
const feePayment = (pool: string, recipient: string) => [
  erc20(TOKEN_A, POOL_FEES, recipient, 4n), erc20(TOKEN_B, POOL_FEES, recipient, 6n),
  { ...poolClaimed(WALLET, recipient, 4n, 6n), address: pool },
];
const OTHER_POOL = "0x00000000000000000000000000000000000000ad";
const routerClaim = (commands: Array<ReturnType<typeof claimPoolFees>>, logs: Parameters<typeof buildTx>[0]["logs"]) =>
  classify(buildTx({ data: executeData(commands), logs }));

for (const [label, pool, depositId] of [
  ["catalog", BASIC_POOL, `8453:basic_amm:${BASIC_POOL}`], ["unknown", OTHER_POOL, undefined],
] as const) {
  test(`synthetic router fee claim of a ${label} pool books what the Claim log paid the wallet`, () => {
    const events = routerClaim([claimPoolFees(pool, WALLET)], feePayment(pool, WALLET));

    assert.deepEqual(summary(events), [["manual_pool_fee_claim", "full", [], [`in:${TOKEN_A}:4`, `in:${TOKEN_B}:6`]]]);
    assert.deepEqual([events[0]!.metadataJson!.poolId, events[0]!.metadataJson!.depositId], [`8453:${pool}`, depositId]);
  });
}

test("synthetic router fee claims of two pools are two distinct rewards", () => {
  const events = routerClaim(
    [claimPoolFees(BASIC_POOL, WALLET), claimPoolFees(OTHER_POOL, WALLET)],
    [...feePayment(BASIC_POOL, WALLET), ...feePayment(OTHER_POOL, WALLET)],
  );

  assert.equal(events.length, 2);
  assert.equal(new Set(events.map((event) => event.metadataJson!.rewardId)).size, 2);
});

test("synthetic router fee claim paid to a third party books nothing", () => {
  const events = routerClaim([claimPoolFees(BASIC_POOL, THIRD_PARTY)], feePayment(BASIC_POOL, THIRD_PARTY));

  assert.deepEqual(summary(events), [["manual_pool_fee_claim", "partial", ["metarouter_recipient_outside_wallet"], []]]);
});

test("synthetic router fee claim without a Claim log is unresolved", () => {
  assert.deepEqual(summary(routerClaim([claimPoolFees(BASIC_POOL, WALLET)], [erc20(TOKEN_A, BASIC_POOL, WALLET, 4n)])), [
    ["router_execute", "unresolved", ["metarouter_operation_without_evidence"], []],
  ]);
});

const SHARE_ABI = parseAbi([
  "function transfer(address, uint256)", "function transferFrom(address, address, uint256)", "function approve(address, uint256)",
]);
/** A pool is the ERC-20 of its own shares; these calls are token calls, not Aero operations. */
const shareCall = (pool: string, functionName: "transfer" | "transferFrom" | "approve", args: unknown[], logs: Parameters<typeof buildTx>[0]["logs"]) =>
  classify(buildTx({ to: pool, data: encodeFunctionData({ abi: SHARE_ABI, functionName, args: args as never }), logs }))
    .map((event) => [event.eventType, event.coverageStatus, event.movements]);

for (const pool of [BASIC_POOL, CL_POOLS[0]!.address]) {
  test(`synthetic plain share-token calls on catalog pool ${pool} are classified as any token call`, () => {
    const out = [erc20(pool, WALLET, THIRD_PARTY, 100n)];

    // `movements` left undefined: the worker books what the transaction moved.
    assert.deepEqual(shareCall(pool, "transfer", [THIRD_PARTY, 100n], out), [["cash_out_token_transfer", "full", undefined]]);
    assert.deepEqual(shareCall(pool, "transferFrom", [WALLET, THIRD_PARTY, 100n], out), [["cash_out_token_transfer", "partial", undefined]]);
    assert.deepEqual(
      shareCall(pool, "transferFrom", [THIRD_PARTY, WALLET, 100n], [erc20(pool, THIRD_PARTY, WALLET, 100n)]),
      [["unclassified_transaction", "partial", undefined]],
    );
    assert.deepEqual(shareCall(pool, "approve", [THIRD_PARTY, 100n], []), [["unclassified_transaction", "partial", undefined]]);
  });
}

test("synthetic unrecognized calls sending tokens into a catalog pool or gauge stay unresolved", () => {
  for (const target of [BASIC_POOL, GAUGE]) {
    const [event] = classify(buildTx({ to: target, data: "0x12345678", logs: [erc20(TOKEN_A, WALLET, target, 100n)] }));

    assert.deepEqual([event!.eventType, event!.coverageStatus, event!.movements], ["protocol_contract_call_unmapped", "unresolved", []]);
  }
});
