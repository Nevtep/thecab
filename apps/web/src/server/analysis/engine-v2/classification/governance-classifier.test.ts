import assert from "node:assert/strict";
import test from "node:test";
import { encodeFunctionData } from "viem";

import type { AbiRegistryEntry } from "@/server/analysis/decoded-history";

import { classifyGovernanceTransaction } from "./governance-classifier";

const walletAddress = "0x0000000000000000000000000000000000000001";
const voter = "0x0000000000000000000000000000000000000002";
const abi = [
  {
    type: "function",
    name: "depositManaged",
    stateMutability: "nonpayable",
    inputs: [{ name: "tokenId", type: "uint256" }, { name: "mTokenId", type: "uint256" }],
    outputs: [],
  },
  {
    type: "function",
    name: "vote",
    stateMutability: "nonpayable",
    inputs: [
      { name: "tokenId", type: "uint256" },
      { name: "pools", type: "address[]" },
      { name: "weights", type: "uint256[]" },
    ],
    outputs: [],
  },
  {
    type: "function",
    name: "claimFees",
    stateMutability: "nonpayable",
    inputs: [
      { name: "fees", type: "address[][]" },
      { name: "tokens", type: "address[][]" },
      { name: "tokenId", type: "uint256" },
    ],
    outputs: [],
  },
  {
    type: "function",
    name: "multicall",
    stateMutability: "nonpayable",
    inputs: [{ name: "data", type: "bytes[]" }],
    outputs: [{ name: "results", type: "bytes[]" }],
  },
] as const;

const rewardsDistributor = "0x0000000000000000000000000000000000000004";
const rewardsDistributorAbi = [
  {
    type: "function",
    name: "claim",
    stateMutability: "nonpayable",
    inputs: [{ name: "tokenId", type: "uint256" }],
    outputs: [],
  },
] as const;

function voterEntry(): AbiRegistryEntry {
  return {
    chainId: 8453,
    address: voter,
    label: "Voter",
    protocol: "aerodrome",
    expectedKind: "governance-voter",
    fetchedAt: "2026-01-01T00:00:00.000Z",
    sources: { basescanApi: "", basescanCode: "" },
    source: {
      contractName: "Voter",
      compilerVersion: null,
      optimizationUsed: null,
      runs: null,
      constructorArguments: null,
      evmVersion: null,
      library: null,
      licenseType: null,
      proxy: false,
      implementation: null,
      swarmSource: null,
    },
    abi,
    warnings: [],
  };
}

test("classifyGovernanceTransaction identifies depositManaged with explicit lock and managed ids", () => {
  const result = classifyGovernanceTransaction({
    walletAddress,
    registry: new Map([[voter, voterEntry()]]),
    tx: {
      hash: "0x1",
      from_address: walletAddress,
      to_address: voter,
      receipt_status: "1",
      input: encodeFunctionData({ abi, functionName: "depositManaged", args: [113464n, 10298n] }),
    },
  });

  assert.equal(result?.eventType, "governance_deposit_managed");
  assert.equal(result?.coverageStatus, "full");
  assert.equal(result?.metadataJson?.managedTokenId, "10298");
  assert.equal(result?.evidence.noTimeWindowOwnershipInference, true);
});

test("classifyGovernanceTransaction identifies vote with high confidence", () => {
  const result = classifyGovernanceTransaction({
    walletAddress,
    registry: new Map([[voter, voterEntry()]]),
    tx: {
      hash: "0x1",
      from_address: walletAddress,
      to_address: voter,
      receipt_status: "1",
      input: encodeFunctionData({
        abi,
        functionName: "vote",
        args: [110971n, ["0x0000000000000000000000000000000000000003"], [1n]],
      }),
    },
  });

  assert.equal(result?.eventType, "governance_vote");
  assert.equal(result?.confidence, "high");
});

test("classifyGovernanceTransaction identifies nested claimFees and persists explicit distributor metadata", () => {
  const nestedClaim = encodeFunctionData({
    abi,
    functionName: "claimFees",
    args: [[[
      "0x0000000000000000000000000000000000000005",
    ]], [[
      "0x0000000000000000000000000000000000000006",
    ]], 110971n],
  });
  const result = classifyGovernanceTransaction({
    walletAddress,
    registry: new Map([[voter, voterEntry()]]),
    tx: {
      hash: "0x2",
      from_address: walletAddress,
      to_address: voter,
      receipt_status: "1",
      input: encodeFunctionData({ abi, functionName: "multicall", args: [[nestedClaim]] }),
    },
  });

  assert.equal(result?.eventType, "governance_fee_claim");
  assert.equal(result?.coverageStatus, "partial");
  assert.deepEqual(result?.reasonCodes, ["missing_distributor_pool_link"]);
  assert.equal(result?.metadataJson?.lockTokenId, "110971");
  assert.equal(result?.metadataJson?.distributorAddress, "0x0000000000000000000000000000000000000005");
});

test("classifyGovernanceTransaction identifies RewardsDistributor.claim without legacy partial value effect", () => {
  const result = classifyGovernanceTransaction({
    walletAddress,
    registry: new Map([[
      rewardsDistributor,
      {
        chainId: 8453,
        address: rewardsDistributor,
        label: "RewardsDistributor",
        protocol: "aerodrome",
        expectedKind: "governance-rebase",
        fetchedAt: "2026-01-01T00:00:00.000Z",
        sources: { basescanApi: "", basescanCode: "" },
        source: {
          contractName: "RewardsDistributor",
          compilerVersion: null,
          optimizationUsed: null,
          runs: null,
          constructorArguments: null,
          evmVersion: null,
          library: null,
          licenseType: null,
          proxy: false,
          implementation: null,
          swarmSource: null,
        },
        abi: rewardsDistributorAbi,
        warnings: [],
      },
    ]]),
    tx: {
      hash: "0x3",
      from_address: walletAddress,
      to_address: rewardsDistributor,
      receipt_status: "1",
      input: encodeFunctionData({ abi: rewardsDistributorAbi, functionName: "claim", args: [113464n] }),
    },
  });

  assert.equal(result?.eventType, "governance_rebase_claim");
  assert.equal(result?.coverageStatus, "full");
  assert.deepEqual(result?.reasonCodes, []);
  assert.equal(result?.metadataJson?.lockTokenId, "113464");
});

test("classifyGovernanceTransaction does not override failed RewardsDistributor claims", () => {
  const result = classifyGovernanceTransaction({
    walletAddress,
    registry: new Map([[
      rewardsDistributor,
      {
        chainId: 8453,
        address: rewardsDistributor,
        label: "RewardsDistributor",
        protocol: "aerodrome",
        expectedKind: "governance-rebase",
        fetchedAt: "2026-01-01T00:00:00.000Z",
        sources: { basescanApi: "", basescanCode: "" },
        source: {
          contractName: "RewardsDistributor",
          compilerVersion: null,
          optimizationUsed: null,
          runs: null,
          constructorArguments: null,
          evmVersion: null,
          library: null,
          licenseType: null,
          proxy: false,
          implementation: null,
          swarmSource: null,
        },
        abi: rewardsDistributorAbi,
        warnings: [],
      },
    ]]),
    tx: {
      hash: "0x4",
      from_address: walletAddress,
      to_address: rewardsDistributor,
      receipt_status: "0",
      input: encodeFunctionData({ abi: rewardsDistributorAbi, functionName: "claim", args: [113464n] }),
    },
  });

  assert.equal(result, null);
});


const escrow = "0x0000000000000000000000000000000000000007";
const lockAbi = [
  { type: "function", name: "createLock", stateMutability: "nonpayable", inputs: [{ name: "_value", type: "uint256" }, { name: "_lockDuration", type: "uint256" }], outputs: [] },
  { type: "function", name: "increaseAmount", stateMutability: "nonpayable", inputs: [{ name: "_tokenId", type: "uint256" }, { name: "_value", type: "uint256" }], outputs: [] },
  { type: "function", name: "merge", stateMutability: "nonpayable", inputs: [{ name: "_from", type: "uint256" }, { name: "_to", type: "uint256" }], outputs: [] },
  { type: "function", name: "reset", stateMutability: "nonpayable", inputs: [{ name: "_tokenId", type: "uint256" }], outputs: [] },
] as const;

function lockEntry(): AbiRegistryEntry {
  return { ...voterEntry(), address: escrow, label: "VotingEscrow", expectedKind: "governance-lock", abi: lockAbi };
}

function escrowCall(data: `0x${string}`, event: string, params: Record<string, string>, to = escrow) {
  return classifyGovernanceTransaction({
    walletAddress,
    registry: new Map([[escrow, lockEntry()], [voter, { ...voterEntry(), abi: lockAbi }]]),
    tx: {
      hash: "0x3",
      from_address: walletAddress,
      to_address: to,
      receipt_status: "1",
      input: data,
      logs: [{ address: escrow, decoded_event: { label: event, params: Object.entries(params).map(([name, value]) => ({ name, value })) } }],
    },
  });
}

test("creating and increasing a lock take id and quantity from the escrow Deposit log", () => {
  const created = escrowCall(encodeFunctionData({ abi: lockAbi, functionName: "createLock", args: [500n, 1n] }), "Deposit", { tokenId: "9", value: "500" });
  assert.equal(created?.eventType, "governance_lock_created");
  assert.equal(created?.metadataJson?.lockTokenId, "9");
  assert.equal(created?.metadataJson?.lockAmountRaw, "500");

  const increased = escrowCall(encodeFunctionData({ abi: lockAbi, functionName: "increaseAmount", args: [9n, 20n] }), "Deposit", { tokenId: "9", value: "20" });
  assert.equal(increased?.eventType, "governance_lock_increase");
  assert.equal(increased?.metadataJson?.lockTokenId, "9");
  assert.equal(increased?.metadataJson?.lockAmountRaw, "20");
});

test("a merge names both locks and the quantity the surviving one holds", () => {
  const merged = escrowCall(encodeFunctionData({ abi: lockAbi, functionName: "merge", args: [4n, 9n] }), "Merge", {
    _from: "4", _to: "9", _amountFrom: "300", _amountTo: "500", _amountFinal: "800",
  });
  assert.equal(merged?.eventType, "governance_lock_merge");
  assert.equal(merged?.coverageStatus, "full");
  assert.equal(merged?.metadataJson?.lockTokenId, "9");
  assert.equal(merged?.metadataJson?.mergedLockTokenId, "4");
  assert.equal(merged?.metadataJson?.mergedAmountRaw, "300");
  assert.equal(merged?.metadataJson?.lockTotalAmountRaw, "800");
});

test("resetting votes is a governance event of that lock", () => {
  const reset = escrowCall(encodeFunctionData({ abi: lockAbi, functionName: "reset", args: [9n] }), "Abstained", {}, voter);
  assert.equal(reset?.eventType, "governance_reset");
  assert.equal(reset?.metadataJson?.lockTokenId, "9");
});

test("taking a lock out of a managed lock reports what came back", () => {
  const abiOut = [{ type: "function", name: "withdrawManaged", stateMutability: "nonpayable", inputs: [{ name: "_tokenId", type: "uint256" }], outputs: [] }] as const;
  const result = classifyGovernanceTransaction({
    walletAddress,
    registry: new Map([[voter, { ...voterEntry(), abi: abiOut }]]),
    tx: {
      hash: "0x4", from_address: walletAddress, to_address: voter, receipt_status: "1",
      input: encodeFunctionData({ abi: abiOut, functionName: "withdrawManaged", args: [4n] }),
      logs: [{ address: "0xebf418fe2512e7e6bd9b87a8f0f294acdc67e6b4", decoded_event: { label: "WithdrawManaged", params: [{ name: "_tokenId", value: "4" }, { name: "_mTokenId", value: "7" }, { name: "_weight", value: "310" }] } }],
    },
  });

  assert.equal(result?.eventType, "governance_managed_exit");
  assert.equal(result?.metadataJson?.lockTokenId, "4");
  assert.equal(result?.metadataJson?.managedTokenId, "7");
  assert.equal(result?.metadataJson?.lockTotalAmountRaw, "310");
});

test("a bribe claim lists only what its distributors paid the wallet", () => {
  const claimAbi = [{ type: "function", name: "claimBribes", stateMutability: "nonpayable", inputs: [{ name: "_bribes", type: "address[]" }, { name: "_tokens", type: "address[][]" }, { name: "_tokenId", type: "uint256" }], outputs: [] }] as const;
  const bribe = "0x0000000000000000000000000000000000000005";
  const token = "0x0000000000000000000000000000000000000006";
  const paid = (from: string, amount: string) => ({
    address: token,
    decoded_event: { label: "Transfer", params: [{ name: "from", value: from }, { name: "to", value: walletAddress }, { name: "amount", value: amount }] },
  });
  const result = classifyGovernanceTransaction({
    walletAddress,
    registry: new Map([[voter, { ...voterEntry(), abi: claimAbi }]]),
    tx: {
      hash: "0x5", from_address: walletAddress, to_address: voter, receipt_status: "1",
      input: encodeFunctionData({ abi: claimAbi, functionName: "claimBribes", args: [[bribe], [[token]], 9n] }),
      logs: [paid(bribe, "81"), paid("0x0000000000000000000000000000000000000099", "500"), paid(bribe, "25")],
    },
  });

  assert.deepEqual(result?.metadataJson?.rewardItems, [{ tokenAddress: token, amountRaw: "81" }, { tokenAddress: token, amountRaw: "25" }]);
});

test("a vote records the pools its Voted logs name, with each one's share", () => {
  const poolA = "0x00000000000000000000000000000000000000aa";
  const poolB = "0x00000000000000000000000000000000000000bb";
  const voted = (pool: string, tokenId: string, weight: string) => ({
    address: voter,
    decoded_event: { label: "Voted", params: [{ name: "pool", value: pool }, { name: "tokenId", value: tokenId }, { name: "weight", value: weight }] },
  });
  const result = classifyGovernanceTransaction({
    registry: new Map([[voter, voterEntry()]]),
    walletAddress,
    tx: {
      hash: "0xvote",
      receipt_status: "1",
      from_address: walletAddress,
      to_address: voter,
      input: encodeFunctionData({ abi, functionName: "vote", args: [7n, [poolA, poolB], [1n, 3n]] }),
      logs: [voted(poolA, "7", "25"), voted(poolB, "7", "75"), voted(poolA, "8", "40")],
    },
  });

  assert.deepEqual(result?.metadataJson?.votedPools, [
    { poolAddress: poolA, weightPercent: "25" },
    { poolAddress: poolB, weightPercent: "75" },
  ]);
});
