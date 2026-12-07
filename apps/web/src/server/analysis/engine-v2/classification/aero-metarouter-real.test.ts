/**
 * Real Metarouter transactions (S1, S3, S4): two deposits, a swap of AERO to
 * USDC and a position withdrawal that also claims emissions. The batch variants
 * below them are SYNTHETIC.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";

import type { Address, MoralisDecodedTransaction } from "@/server/analysis/decoded-history";
import { decodeTransactionLogs } from "@/server/history-source/decode-logs";
import { normalizeLog } from "@/server/history-source/normalize";
import { METAROUTER_FIXTURE_WALLET, metarouterFixture, metarouterTx, type MetarouterFixtureName } from "@/server/protocols/aero/metarouterFixtureTx";
import { decodeMetarouterExecute, flattenMetarouterOperations } from "@/server/protocols/aero/metarouterDecoder";
import {
  AERO, GAUGE, NPM, WALLET,
  buildTx, commandInput, emissionsClaimed, erc20, executeData, mintErc20, nft, npmEvent, registry,
} from "@/server/protocols/aero/syntheticMetarouterTx";
import { lookupProtocolContract } from "@/server/protocols/registry";

import { classifyTransactionsChronologically } from "./chronological-classifier";

const USDC = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913";
const CBBTC = "0xcbb7c0000ab88b473b1f5afd9ef808440eed33bf";
const WETH = "0x4200000000000000000000000000000000000006";
const CBBTC_POOL = "0x42609aa1e58c5dd7e5a012dc74118fff975f0eac";
const WETH_POOL = "0x4a7af46bc8abc00048c6c7920a1488daf568366c";
const GAUGE_CBBTC = "0x74a30b3357121a822adb91a539f4b11b5fb7cb3f";
const GAUGE_WETH = "0x46a9dca72d78366571be583aa69c1dc16e6889fb";
const CLAIMED = 2939576053993901143148n;

function classify(tx: MoralisDecodedTransaction, walletAddress: string = METAROUTER_FIXTURE_WALLET) {
  const [item] = classifyTransactionsChronologically({
    transactions: [tx], walletAddress: walletAddress as Address, chainId: 8453, registry: registry(),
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

for (const [name, commands] of [
  ["mint-a", ["MINT_CL_POSITION", "STAKE_GAUGE"]],
  ["mint-b", ["MINT_CL_POSITION", "STAKE_GAUGE"]],
  ["swap", ["CL_SWAP_EXACT_IN"]],
  ["withdraw", ["UNSTAKE_GAUGE", "DECREASE_CL_LIQUIDITY", "COLLECT_CL_FEES", "BURN_CL_POSITION"]],
] as Array<[MetarouterFixtureName, string[]]>) {
  test(`the real calldata of ${name} decodes to its command list`, () => {
    const decoded = decodeMetarouterExecute(metarouterFixture(name).input);
    assert.equal(decoded.status, "decoded");
    const operations = flattenMetarouterOperations(decoded.status === "decoded" ? decoded.operations : []);
    assert.deepEqual(operations.map((operation) => operation.name), commands);
    assert.ok(operations.every((operation) => operation.status === "decoded" && !operation.allowRevert));
  });
}

test("the gauges that took custody of the positions are registered as unverified gauges", () => {
  for (const gauge of [GAUGE_CBBTC, GAUGE_WETH]) {
    const entry = lookupProtocolContract(8453, gauge);
    assert.deepEqual([entry?.role, entry?.protocolVersion, entry?.sourceVerified], ["gauge", "aero", false]);
  }
});

for (const [name, tokenId, gauge, pool, out] of [
  ["mint-a", "6730644", GAUGE_CBBTC, CBBTC_POOL, [`out:${USDC}:9009105500`, `out:${CBBTC}:120071725`]],
  ["mint-b", "6729897", GAUGE_WETH, WETH_POOL, [`out:${WETH}:17052146340953203653`, `out:${USDC}:10474221546`]],
] as const) {
  test(`the real ${name} is a staked deposit with the amounts the pool received`, () => {
    const events = classify(metarouterTx(name));

    assert.deepEqual(summary(events), [
      ["manual_position_created", "full", [], [...out].sort()],
      ["manual_gauge_stake", "full", [], []],
    ]);
    assert.ok(events.every((event) => event.metadataJson!.depositId === `8453:${NPM}:${tokenId}`));
    assert.equal(events[1]!.metadataJson!.gaugeAddress, gauge);
    assert.equal(events[0]!.metadataJson!.poolId, `8453:${pool}`);
  });
}

test("the real swap is a cash conversion of AERO into USDC", () => {
  assert.deepEqual(summary(classify(metarouterTx("swap"))), [
    ["swap", "full", [], [`in:${USDC}:10424464143`, `out:${AERO}:31787604947114030447493`]],
  ]);
});

test("the real withdrawal keeps the emissions claimed by the unstake", () => {
  const events = classify(metarouterTx("withdraw"));

  assert.deepEqual(summary(events), [
    ["manual_gauge_reward_claim", "full", [], [`in:${AERO}:${CLAIMED}`]],
    ["manual_gauge_unstake", "full", [], []],
    ["manual_position_withdraw", "full", [], [`in:${CBBTC}:121545810`]],
  ]);
  const claim = events[0]!.metadataJson!;
  assert.equal(claim.claimContract, GAUGE_CBBTC);
  assert.deepEqual(claim.claimTokenIds, ["6338802"]);
  assert.equal(claim.depositId, `8453:${NPM}:6338802`);
});

const claimCommand = { byte: 0x2d, input: commandInput(0x2d, { gauge: GAUGE, recipient: WALLET, tokenIds: [9n] }) };
const unstake = { byte: 0x2a, input: commandInput(0x2a, { gauge: GAUGE }) };
const claimsOf = (events: ReturnType<typeof classify>) => events.filter((event) => event.eventType === "manual_gauge_reward_claim");

test("a claim command and an unstake of the same position count the mint once", () => {
  const events = classify(buildTx({
    data: executeData([claimCommand, unstake]),
    logs: [mintErc20(AERO, WALLET, 40n), emissionsClaimed(GAUGE, WALLET, 9n, 40n), nft(GAUGE, WALLET, 9n)],
  }), WALLET);

  assert.deepEqual(summary(claimsOf(events)), [["manual_gauge_reward_claim", "full", [], [`in:${AERO}:40`]]]);
});

test("several gauge claim logs give one reward each, with distinct identities", () => {
  const events = claimsOf(classify(buildTx({
    data: executeData([unstake]),
    logs: [
      mintErc20(AERO, WALLET, 40n), emissionsClaimed(GAUGE, WALLET, 9n, 40n),
      mintErc20(AERO, WALLET, 2n), emissionsClaimed(GAUGE, WALLET, 10n, 2n),
      nft(GAUGE, WALLET, 9n),
    ],
  }), WALLET));

  assert.deepEqual(events.map((event) => [flows(event.movements), event.metadataJson!.claimTokenIds]), [
    [[`in:${AERO}:40`], ["9"]],
    [[`in:${AERO}:2`], ["10"]],
  ]);
  assert.equal(new Set(events.map((event) => event.metadataJson!.rewardId)).size, 2);
  // Only the position whose NFT this gauge moved here is named as a deposit.
  assert.deepEqual(events.map((event) => event.metadataJson!.depositId), [`8453:${NPM}:9`, undefined]);
});

for (const [label, logs] of [
  ["without a gauge claim log", [mintErc20(AERO, WALLET, 40n)]],
  ["whose gauge logs do not add up to the mint", [mintErc20(AERO, WALLET, 40n), emissionsClaimed(GAUGE, WALLET, 9n, 39n)]],
] as const) {
  test(`AERO minted by an unstake ${label} is a reward with no owner`, () => {
    const [claim, ...rest] = claimsOf(classify(buildTx({
      data: executeData([unstake]), logs: [...logs, nft(GAUGE, WALLET, 9n)],
    }), WALLET));

    assert.equal(rest.length, 0);
    assert.deepEqual(flows(claim!.movements), [`in:${AERO}:40`]);
    assert.deepEqual(claim!.metadataJson!.claimTokenIds, []);
    assert.equal(claim!.metadataJson!.depositId, undefined);
  });
}

test("the real mint staked through the router keeps the position's fee split known", () => {
  const collect = buildTx({
    from: METAROUTER_FIXTURE_WALLET,
    data: executeData([{ byte: 0x27, input: commandInput(0x27, { tokenId: 6730644n, recipient: METAROUTER_FIXTURE_WALLET }) }]),
    logs: [erc20(USDC, CBBTC_POOL, METAROUTER_FIXTURE_WALLET, 30n), npmEvent("Collect", 6730644n, 30n, 0n)],
  });
  const [item] = classifyTransactionsChronologically({
    // The SYNTHETIC collect is dated after the real mint.
    transactions: [{ ...collect, block_number: "66999999", block_timestamp: "2027-01-01T00:00:00.000Z" }],
    historyTransactions: [metarouterTx("mint-a")],
    walletAddress: METAROUTER_FIXTURE_WALLET as Address, chainId: 8453, registry: registry(),
  });

  assert.equal(item!.classification.eventType, "manual_position_fee_claim");
  assert.equal(item!.classification.coverageStatus, "full");
});

const fixtureNamed = (name: string) => {
  const fixture = JSON.parse(readFileSync(resolve(process.cwd(), "src/server/protocols/aero/__fixtures__", `${name}.json`), "utf8"));
  return decodeTransactionLogs({
    hash: fixture.hash,
    from_address: fixture.from,
    to_address: fixture.to,
    value: fixture.value,
    input: fixture.input,
    receipt_status: fixture.status === "success" ? "1" : "0",
    block_timestamp: "2026-12-06T00:00:00.000Z",
    logs: fixture.logs.map((log: { logIndex: number; address: string; data: `0x${string}`; topics: `0x${string}`[] }) =>
      normalizeLog({ transactionHash: fixture.hash, logIndex: BigInt(log.logIndex), address: log.address, data: log.data, topics: log.topics })),
  }, registry());
};

test("real unstake to earn fees: the emissions belong to the unstaked position", () => {
  const events = classify(fixtureNamed("metarouter-unstake-to-fees"));

  assert.deepEqual(events.map((event) => [event.eventType, event.coverageStatus, event.metadataJson!.depositId]), [
    ["manual_gauge_reward_claim", "full", `8453:${NPM}:6339882`],
    ["manual_gauge_unstake", "full", `8453:${NPM}:6339882`],
  ]);
  assert.deepEqual(flows(events[0]!.movements), [`in:${AERO}:3551996071846856958365`]);
});

test("real failed deposit has no effect", () => {
  assert.deepEqual(classify(fixtureNamed("metarouter-failed-deposit")).map((event) => event.eventType), ["failed_transaction"]);
});

test("real profit transfer to another wallet is capital out", () => {
  assert.deepEqual(classify(fixtureNamed("wallet-usdc-transfer-out")).map((event) => event.eventType), ["cash_out_token_transfer"]);
});

test("real V2 gauge claim counts only the AERO received by the wallet", () => {
  const events = classify(fixtureNamed("claim-emissions-v2-gauge-b"));

  assert.deepEqual(events.map((event) => event.eventType), ["manual_gauge_reward_claim"]);
  assert.deepEqual(flows(events[0]!.movements), [`in:${AERO}:1066380001126093613136`]);
});

