import assert from "node:assert/strict";
import test from "node:test";
import { encodeFunctionData, type Abi } from "viem";

import type { AbiRegistryEntry, Address, MoralisDecodedTransaction } from "@/server/analysis/decoded-history";
import { loadSnapshotAbiRegistry } from "@/server/analysis/engine-v2/regression/classification-snapshot";
import { withBundledAbis } from "@/server/protocols/aero/bundledAbis";

import { classifyTransactionsChronologically } from "./chronological-classifier";

const WALLET = "0x0000000000000000000000000000000000000001";
const LEGACY_ESCROW = "0xebf418fe2512e7e6bd9b87a8f0f294acdc67e6b4";
const SAERO = "0xbf7977e1521e9a3032bf7243ee4712f311f13915";
const LEGACY_VOTER = "0x16613524e02ad97edfef371bc883f2f5d6c480a5";
const MIGRATION = "0x22a2f7340a3fb4c7c389d91ee954766b12476721";
const POOL = "0x00000000000000000000000000000000000000aa";

/** The sAERO escrow comes first, so a "first escrow in the registry" lookup would pick it. */
function registry() {
  const bundled = withBundledAbis(8453, loadSnapshotAbiRegistry());
  return new Map<Address, AbiRegistryEntry>([[SAERO as Address, bundled.get(SAERO as Address)!], ...bundled]);
}

function call(address: string, functionName: string, args: unknown[]) {
  const abi = registry().get(address as Address)!.abi as Abi;
  return encodeFunctionData({ abi, functionName, args });
}

function classify(tx: Partial<MoralisDecodedTransaction> & { to_address: string }) {
  return classifyTransactionsChronologically({
    chainId: 8453,
    walletAddress: WALLET,
    registry: registry(),
    transactions: [{
      hash: "0x1",
      from_address: WALLET,
      receipt_status: "1",
      input: "0x",
      value: "0",
      logs: [],
      ...tx,
    } as MoralisDecodedTransaction],
  })[0]!.classification;
}

const vote = () => ({ to_address: LEGACY_VOTER, input: call(LEGACY_VOTER, "vote", [7n, [POOL], [1n]]) });

test("every classification stores the protocol version in metadata and evidence", () => {
  const legacy = classify(vote());
  assert.equal(legacy.evidence.protocolVersion, "aerodrome");
  assert.equal(legacy.metadataJson?.protocolVersion, "aerodrome");
  const aero = classify({ to_address: SAERO, input: call(SAERO, "withdraw", [7n, WALLET]) });
  assert.equal(aero.evidence.protocolVersion, "aero");
  assert.equal(aero.metadataJson?.protocolVersion, "aero");
});

test("without registry evidence the protocol version stays null", () => {
  const result = classify({ to_address: POOL, value: "1" });
  assert.equal(result.evidence.protocolVersion, null);
  assert.equal(result.metadataJson?.protocolVersion, null);
  assert.equal("protocolVersions" in result.evidence, false);
});

test("evidence of both versions picks neither and records both", () => {
  const result = classify({
    to_address: MIGRATION,
    logs: [{ address: LEGACY_ESCROW }, { address: SAERO }] as MoralisDecodedTransaction["logs"],
  });
  assert.equal(result.evidence.protocolVersion, null);
  assert.deepEqual(result.evidence.protocolVersions, ["aero", "aerodrome"]);
  assert.equal(result.metadataJson?.protocolVersion, null);
  assert.deepEqual(result.metadataJson?.protocolVersions, ["aero", "aerodrome"]);
});

test("third-party transactions also carry the protocol version", () => {
  const result = classify({ from_address: POOL, to_address: LEGACY_VOTER });
  assert.equal(result.evidence.protocolVersion, "aerodrome");
});

test("a legacy Voter call resolves the legacy escrow even when sAERO is listed first", () => {
  assert.equal(classify(vote()).metadataJson?.votingEscrowAddress, LEGACY_ESCROW);
});

test("a sAERO escrow call resolves the sAERO escrow", () => {
  const result = classify({ to_address: SAERO, input: call(SAERO, "withdraw", [7n, WALLET]) });
  assert.equal(result.eventType, "governance_lock_withdraw");
  assert.equal(result.metadataJson?.votingEscrowAddress, SAERO);
});

test("governance rules do not apply to a registered non-governance contract with the same function name", () => {
  const result = classify({ to_address: MIGRATION, input: call(MIGRATION, "vote", [[POOL], [1n]]) });
  assert.notEqual(result.eventType, "governance_vote");
  assert.equal(result.metadataJson?.votingEscrowAddress, undefined);
});
