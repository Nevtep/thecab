/**
 * Real transactions of the reference wallet that earlier tests covered only
 * with SYNTHETIC ones: a Metarouter increase of a staked position, the move of
 * the sAERO stake into an Autopilot Relay, and a Relay reward claim. Captured
 * with their receipts; the expected amounts are the ones their logs carry.
 */
import assert from "node:assert/strict";
import test from "node:test";

import type { Address, MoralisDecodedTransaction } from "@/server/analysis/decoded-history";
import { aeroFacts } from "@/server/protocols/aero/basicPoolChain";
import { decodeMetarouterExecute, flattenMetarouterOperations } from "@/server/protocols/aero/metarouterDecoder";
import { directTx } from "@/server/protocols/aero/directFixtureTx";
import { METAROUTER_FIXTURE_WALLET, metarouterFixture, metarouterTx } from "@/server/protocols/aero/metarouterFixtureTx";
import { registry } from "@/server/protocols/aero/syntheticMetarouterTx";

import { classifyTransactionsChronologically } from "./chronological-classifier";

const NPM = "0x4857db576ee0e45f10525ec59527bfd10beec60b";
const AERO = "0x3f5bf3edac59d650d8fdf9657a71f2f904a3a4ee";
const WETH = "0x4200000000000000000000000000000000000006";
const USDC = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913";
const SAERO = "0xbf7977e1521e9a3032bf7243ee4712f311f13915";
const RELAY = "0xafa7ca53e0a63d94218728842ed286308435dd86";

function classify(tx: MoralisDecodedTransaction) {
  const [item] = classifyTransactionsChronologically({
    transactions: [tx], walletAddress: METAROUTER_FIXTURE_WALLET as Address, chainId: 8453, registry: registry(), basicFacts: aeroFacts(),
  });
  return [item!.classification, ...(item!.additionalClassifications ?? [])];
}

const flows = (event: ReturnType<typeof classify>[number]) =>
  (event.movements ?? []).filter((movement) => movement.assetType !== "erc721")
    .map((movement) => `${movement.direction}:${movement.tokenAddress}:${movement.amountRaw}`).sort();

test("the real increase decodes as unstake, increase and stake again of the same position", () => {
  const decoded = decodeMetarouterExecute(metarouterFixture("increase").input);
  assert.equal(decoded.status, "decoded");
  const names = flattenMetarouterOperations(decoded.status === "decoded" ? decoded.operations : []).map((operation) => operation.name);
  assert.ok(names.includes("UNSTAKE_GAUGE") && names.includes("STAKE_GAUGE"));
  assert.ok(names.some((name) => name?.startsWith("INCREASE")));
});

test("the real increase adds the amounts the pool received to the staked position and keeps its emissions", () => {
  const events = classify(metarouterTx("increase"));
  assert.deepEqual(events.map((event) => [event.eventType, event.coverageStatus]), [
    ["manual_gauge_reward_claim", "full"],
    ["manual_gauge_unstake", "full"],
    ["manual_position_increase", "full"],
    ["manual_gauge_stake", "full"],
  ]);
  const depositId = `8453:${NPM}:1506435`;
  assert.ok(events.slice(1).every((event) => event.metadataJson?.depositId === depositId));
  assert.deepEqual(flows(events[2]!), [`out:${WETH}:2309689470934819271`, `out:${USDC}:4228044995`]);
  assert.deepEqual(flows(events[0]!), [`in:${AERO}:1350787644329196792`]);
  assert.ok(events.every((event) => event.metadataJson?.protocolVersion === "aero"));
});

test("the real move of the sAERO stake into a Relay is a relay join of that lock, not a withdrawal", () => {
  const [join, ...rest] = classify(metarouterTx("relay-join"));
  assert.equal(rest.length, 0);
  assert.equal(join!.eventType, "governance_relay_join");
  assert.equal(join!.coverageStatus, "full");
  assert.equal(join!.metadataJson?.lockTokenId, "10137");
  assert.equal(join!.metadataJson?.relayAddress, RELAY);
  assert.equal(join!.metadataJson?.votingEscrowAddress, SAERO);
  assert.deepEqual(flows(join!), []);
});

test("the real Relay reward claim counts the USDC the Relay paid the wallet", () => {
  const [claim, ...rest] = classify(directTx("relay-reward-claim"));
  assert.equal(rest.length, 0);
  assert.equal(claim!.eventType, "governance_relay_reward_claim");
  assert.equal(claim!.coverageStatus, "full");
  assert.equal(claim!.metadataJson?.relayAddress, RELAY);
  assert.deepEqual(flows(claim!), [`in:${USDC}:101036671`]);
});
