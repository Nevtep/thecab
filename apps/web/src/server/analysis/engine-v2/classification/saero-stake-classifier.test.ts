import assert from "node:assert/strict";
import test from "node:test";
import { encodeFunctionData, type Abi } from "viem";

import type { AbiRegistryEntry, Address, MoralisDecodedTransaction } from "@/server/analysis/decoded-history";
import { loadSnapshotAbiRegistry } from "@/server/analysis/engine-v2/regression/classification-snapshot";
import { withBundledAbis } from "@/server/protocols/aero/bundledAbis";

import { classifyTransactionsChronologically } from "./chronological-classifier";

/**
 * sAERO calls that the escrow's verified ABI declares (Sourcify, bundled in
 * protocols/aero/abis): createStake, increaseStakeAmount, increaseStakingPeriod
 * and delegate. Lock identity and quantity come from the escrow's own logs.
 */
const WALLET = "0x0000000000000000000000000000000000000001";
const SAERO = "0xbf7977e1521e9a3032bf7243ee4712f311f13915";

function registry() {
  return withBundledAbis(8453, loadSnapshotAbiRegistry()) as Map<Address, AbiRegistryEntry>;
}

const LEGACY_ESCROW = "0xebf418fe2512e7e6bd9b87a8f0f294acdc67e6b4";

function call(functionName: string, args: unknown[], escrow = SAERO) {
  const abi = registry().get(escrow as Address)!.abi as Abi;
  return encodeFunctionData({ abi, functionName, args });
}

function escrowLog(label: string, params: Record<string, string>, escrow = SAERO) {
  return { address: escrow, decoded_event: { label, params: Object.entries(params).map(([name, value]) => ({ name, value })) } };
}

function classify(input: string, logs: unknown[], escrow = SAERO) {
  return classifyTransactionsChronologically({
    chainId: 8453,
    walletAddress: WALLET,
    registry: registry(),
    transactions: [{
      hash: "0x1",
      from_address: WALLET,
      to_address: escrow,
      receipt_status: "1",
      input,
      value: "0",
      logs,
    } as MoralisDecodedTransaction],
  })[0]!.classification;
}

test("createStake creates a sAERO lock with the id and quantity of the escrow Deposit log", () => {
  const result = classify(call("createStake", [500n, 52, false]), [
    escrowLog("Deposit", { provider: WALLET, tokenId: "41", depositType: "1", value: "500", unstakeTime: "1909353600", ts: "1" }),
  ]);
  assert.equal(result.eventType, "governance_lock_created");
  assert.equal(result.coverageStatus, "full");
  assert.equal(result.metadataJson?.lockTokenId, "41");
  assert.equal(result.metadataJson?.lockAmountRaw, "500");
  assert.equal(result.metadataJson?.votingEscrowAddress, SAERO);
});

test("increaseStakeAmount adds the Deposit log quantity to that lock", () => {
  const result = classify(call("increaseStakeAmount", [41n, 20n]), [
    escrowLog("Deposit", { provider: WALLET, tokenId: "41", depositType: "2", value: "20", unstakeTime: "1909353600", ts: "2" }),
  ]);
  assert.equal(result.eventType, "governance_lock_increase");
  assert.equal(result.coverageStatus, "full");
  assert.equal(result.metadataJson?.lockTokenId, "41");
  assert.equal(result.metadataJson?.lockAmountRaw, "20");
});

test("increaseStakeAmount without its Deposit log stays partial and keeps the called lock", () => {
  const result = classify(call("increaseStakeAmount", [41n, 20n]), []);
  assert.equal(result.eventType, "governance_lock_increase");
  assert.equal(result.coverageStatus, "partial");
  assert.equal(result.metadataJson?.lockTokenId, "41");
  assert.equal(result.metadataJson?.lockAmountRaw, null);
});

test("increaseStakingPeriod extends that lock", () => {
  const result = classify(call("increaseStakingPeriod", [41n, 104]), []);
  assert.equal(result.eventType, "governance_lock_extend");
  assert.equal(result.coverageStatus, "full");
  assert.equal(result.metadataJson?.lockTokenId, "41");
  assert.equal(result.metadataJson?.votingEscrowAddress, SAERO);
});

test("delegate records the delegated lock and the delegatee from the DelegateChanged log", () => {
  const result = classify(call("delegate", [41n, 77n]), [
    escrowLog("DelegateChanged", { _delegator: WALLET, _fromDelegate: "0", _toDelegate: "77" }),
  ]);
  assert.equal(result.eventType, "governance_lock_delegate");
  assert.equal(result.eventFamily, "governance");
  assert.equal(result.coverageStatus, "full");
  assert.equal(result.metadataJson?.lockTokenId, "41");
  assert.equal(result.metadataJson?.delegateTokenId, "77");
  assert.equal(result.metadataJson?.previousDelegateTokenId, "0");
});

test("delegate without its DelegateChanged log stays partial", () => {
  const result = classify(call("delegate", [41n, 77n]), []);
  assert.equal(result.eventType, "governance_lock_delegate");
  assert.equal(result.coverageStatus, "partial");
  assert.deepEqual(result.reasonCodes, ["missing_explicit_evidence"]);
  assert.equal(result.metadataJson?.delegateTokenId, null);
});

test("a legacy VotingEscrow delegate reads its DelegateChanged fields without underscores", () => {
  const result = classify(call("delegate", [41n, 77n], LEGACY_ESCROW), [
    escrowLog("DelegateChanged", { delegator: WALLET, fromDelegate: "5", toDelegate: "77" }, LEGACY_ESCROW),
  ], LEGACY_ESCROW);
  assert.equal(result.eventType, "governance_lock_delegate");
  assert.equal(result.coverageStatus, "full");
  assert.equal(result.metadataJson?.delegateTokenId, "77");
  assert.equal(result.metadataJson?.previousDelegateTokenId, "5");
});

test("a DelegateChanged log without the delegatee id never makes the delegation full", () => {
  const result = classify(call("delegate", [41n, 77n], LEGACY_ESCROW), [
    escrowLog("DelegateChanged", { _delegator: WALLET, _fromDelegate: "5", _toDelegate: "77" }, LEGACY_ESCROW),
  ], LEGACY_ESCROW);
  assert.equal(result.eventType, "governance_lock_delegate");
  assert.equal(result.coverageStatus, "partial");
  assert.deepEqual(result.reasonCodes, ["missing_explicit_evidence"]);
  assert.equal(result.metadataJson?.delegateTokenId, null);
});
