/**
 * An Aero CL position closes only on burn or full withdrawal (product spec,
 * manual deposit identity). All transactions here are SYNTHETIC.
 */
import assert from "node:assert/strict";
import test from "node:test";

import { encodeFunctionData, type Abi, type Hex } from "viem";

import type { Address, MoralisDecodedTransaction } from "@/server/analysis/decoded-history";
import { classifyTransactionsChronologically } from "@/server/analysis/engine-v2/classification/chronological-classifier";
import { getBundledAbi } from "@/server/protocols/aero/bundledAbis";
import { runEngineV2ClassifyChronological } from "@/server/trigger/tasks/engine-v2-classification.task";
import {
  NPM, POOL, ROUTER, TOKEN_A, TOKEN_B, WALLET,
  buildTx, erc20, executeData, nftBurn, nftMint, npmEvent, registry,
} from "@/server/protocols/aero/syntheticMetarouterTx";

import { accountManualDeposits } from "./deposit-accounting";

type Logs = Parameters<typeof buildTx>[0]["logs"];

const npm = (functionName: string, args: unknown[]) =>
  encodeFunctionData({ abi: getBundledAbi(8453, NPM)!.abi as Abi, functionName, args });
const decreaseParams = { tokenId: 7n, liquidity: 1n, amount0Min: 0n, amount1Min: 0n, deadline: 1n };
const collectParams = { tokenId: 7n, recipient: WALLET, amount0Max: 100n, amount1Max: 100n };
const withdrawData = npm("multicall", [[npm("decreaseLiquidity", [decreaseParams]), npm("collect", [collectParams])]]);
const increaseData = npm("increaseLiquidity", [{
  tokenId: 7n, amount0Desired: 3n, amount1Desired: 4n, amount0Min: 0n, amount1Min: 0n, deadline: 1n,
}]);

const mintData = npm("mint", [{
  token0: TOKEN_A, token1: TOKEN_B, tickSpacing: 100, tickLower: -100, tickUpper: 100, amount0Desired: 10n,
  amount1Desired: 20n, amount0Min: 0n, amount1Min: 0n, recipient: WALLET, deadline: 1n, sqrtPriceX96: 0n,
}]);
const paidIn = (liquidity: bigint) => [
  erc20(TOKEN_A, WALLET, POOL, 10n), erc20(TOKEN_B, WALLET, POOL, 20n),
  npmEvent("IncreaseLiquidity", 7n, 10n, 20n, WALLET, liquidity),
];
const withdrawn = (liquidity: bigint, recipient: string = WALLET): Logs => [
  npmEvent("DecreaseLiquidity", 7n, 5n, 6n, recipient, liquidity),
  erc20(TOKEN_A, POOL, recipient, 5n), erc20(TOKEN_B, POOL, recipient, 6n),
  npmEvent("Collect", 7n, 5n, 6n, recipient),
];

const at = (day: number, tx: MoralisDecodedTransaction) => ({
  ...tx, block_number: String(53_000_000 + day), block_timestamp: `2026-11-0${day}T00:00:00.000Z`,
});
const direct = (day: number, data: Hex, logs: Logs) => at(day, buildTx({ to: NPM, data, logs, hash: `0x0${day}` }));
const mint = direct(1, mintData, [nftMint(WALLET, 7n), ...paidIn(100n)]);

function eventsOf(transactions: MoralisDecodedTransaction[]) {
  return classifyTransactionsChronologically({
    transactions, walletAddress: WALLET as Address, chainId: 8453, registry: registry(),
  }).flatMap((item) => [item.classification, ...(item.additionalClassifications ?? [])].map((event, index) => ({
    id: `${item.tx.hash}:${index}`,
    chainId: 8453,
    walletAddress: WALLET,
    sequenceIndex: item.sequenceIndex,
    txHash: item.tx.hash,
    occurredAt: new Date(item.tx.block_timestamp!),
    eventType: event.eventType,
    eventFamily: event.eventFamily,
    coverageStatus: event.coverageStatus,
    confidence: event.confidence,
    reasonCodes: event.reasonCodes,
    metadataJson: event.metadataJson,
    evidenceJson: { ...event.evidence, movements: event.movements },
  })));
}

function stateOf(events: ReturnType<typeof eventsOf>) {
  const [result] = accountManualDeposits({ events });
  return [result!.status, result!.coverageStatus, result!.closedAt?.toISOString().slice(0, 10) ?? null];
}

const deposit = (transactions: MoralisDecodedTransaction[]) => stateOf(eventsOf(transactions));

test("a direct partial decrease leaves the position open", () => {
  assert.deepEqual(deposit([mint, direct(2, withdrawData, withdrawn(40n))]), ["open", "full", null]);
});

test("a Metarouter partial decrease leaves the position open", () => {
  const data = executeData([{ byte: 0x26 }, { byte: 0x27 }]);
  const logs: Logs = [
    npmEvent("DecreaseLiquidity", 7n, 5n, 6n, ROUTER, 40n),
    erc20(TOKEN_A, POOL, ROUTER, 5n), erc20(TOKEN_B, POOL, ROUTER, 6n), npmEvent("Collect", 7n, 5n, 6n),
    erc20(TOKEN_A, ROUTER, WALLET, 5n), erc20(TOKEN_B, ROUTER, WALLET, 6n),
  ];
  const [status, , closedAt] = deposit([mint, at(2, buildTx({ data, logs, hash: "0x02" }))]);
  assert.deepEqual([status, closedAt], ["open", null]);
});

test("withdrawing all the known liquidity closes the position without a burn", () => {
  assert.deepEqual(deposit([mint, direct(2, withdrawData, withdrawn(100n))]), ["closed", "full", "2026-11-02"]);
});

test("liquidity added after a full withdrawal reopens the position", () => {
  assert.deepEqual(
    deposit([mint, direct(2, withdrawData, withdrawn(100n)), direct(3, increaseData, paidIn(30n))]),
    ["open", "full", null],
  );
});

test("staking an emptied position does not stop a later increase from reopening it", () => {
  const [opening, emptying, increase] = eventsOf([mint, direct(2, withdrawData, withdrawn(100n)), direct(3, increaseData, paidIn(30n))]);
  const staking = ["manual_gauge_stake", "manual_gauge_unstake"].map((eventType) => ({ ...opening!, id: eventType, eventType }));
  assert.deepEqual(stateOf([opening!, emptying!, ...staking, increase!]), ["open", "full", null]);
});

test("all liquidity decreased but not collected is not closed until it is paid out", () => {
  const decrease = direct(2, npm("decreaseLiquidity", [decreaseParams]), [npmEvent("DecreaseLiquidity", 7n, 5n, 6n, WALLET, 100n)]);
  assert.equal(deposit([mint, decrease])[0], "open");
  const collect = direct(3, npm("collect", [collectParams]), withdrawn(0n).slice(1));
  assert.equal(deposit([mint, decrease, collect])[0], "closed");
});

test("a burn closes the position", () => {
  const burn = direct(3, npm("burn", [7n]), [nftBurn(WALLET, 7n)]);
  assert.deepEqual(deposit([mint, direct(2, withdrawData, withdrawn(100n)), burn]), ["closed", "full", "2026-11-03"]);
});

test("without the opening the remaining liquidity is unknown and closure is not claimed", () => {
  const [status, coverage, closedAt] = deposit([direct(2, withdrawData, withdrawn(40n))]);
  assert.deepEqual([status, closedAt], ["unknown", null]);
  assert.notEqual(coverage, "full");
});

test("an incremental run with only a decrease reads the earlier history of the position", async () => {
  const closures: unknown[] = [];
  const decrease = direct(2, npm("decreaseLiquidity", [decreaseParams]), [npmEvent("DecreaseLiquidity", 7n, 5n, 6n, WALLET, 40n)]);
  await runEngineV2ClassifyChronological(
    { chainId: 8453, walletAddress: WALLET, mode: "fixture" },
    {
      loadTransactions: async () => [decrease],
      loadPositionHistory: async () => [mint],
      loadRegistry: async () => registry(),
      persistClassifications: async (items) => {
        closures.push(...items.map((item) => item.classification.metadataJson!.positionClosure));
      },
      trigger: async () => undefined,
    },
  );
  assert.deepEqual(closures, ["remaining"]);
});
