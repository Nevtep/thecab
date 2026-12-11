import type { AbiRegistryEntry, Address, MoralisDecodedTransaction } from "@/server/analysis/decoded-history";

import { normalizeAddress } from "@/server/analysis/decoded-history/address";
import { isGovernanceContractRole, lookupProtocolContract, resolveVotingEscrowAddress } from "@/server/protocols/registry";

import { classifyBaseTransaction, type EngineV2Classification } from "./base-classifiers";
import { decodeCanonicalTransactionCalls, type EngineV2DecodedCall } from "./canonical-call-decoder";

function asString(value: unknown) {
  if (typeof value === "bigint") return value.toString();
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return typeof value === "string" && value.length > 0 ? value : null;
}

function firstTokenId(value: unknown): string | null {
  if (typeof value === "bigint") return value.toString();
  if (typeof value === "number" && Number.isInteger(value)) return String(value);
  if (typeof value === "string" && /^\d+$/.test(value)) return value;
  if (Array.isArray(value)) {
    for (const item of value) {
      const tokenId = firstTokenId(item);
      if (tokenId) return tokenId;
    }
  }
  return null;
}

function flattenAddresses(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value.flatMap((item) => flattenAddresses(item));
  }

  const address = normalizeAddress(value);
  return address ? [address] : [];
}

/** Params of the escrow's only log with that name; null when there are none or several. */
function soleEscrowLog(tx: MoralisDecodedTransaction, escrow: string, label: string) {
  const logs = (tx.logs ?? []).filter((log) => normalizeAddress(log.address) === normalizeAddress(escrow) && log.decoded_event?.label === label);
  if (logs.length !== 1) return null;
  return new Map((logs[0]!.decoded_event!.params ?? []).map((param) => [param.name ?? "", String(param.value)]));
}

/** What the claimed distributors transferred to the wallet; other receipts of the transaction are not rewards. */
function claimedItems(tx: MoralisDecodedTransaction, walletAddress: string, distributors: string[]) {
  const from = new Set(distributors);
  const wallet = normalizeAddress(walletAddress);
  return (tx.logs ?? []).flatMap((log) => {
    if (log.decoded_event?.label !== "Transfer") return [];
    const params = new Map((log.decoded_event.params ?? []).map((param) => [param.name ?? "", String(param.value)]));
    const amountRaw = params.get("amount") ?? params.get("value");
    const tokenAddress = normalizeAddress(log.address);
    return tokenAddress && amountRaw && normalizeAddress(params.get("to")) === wallet && from.has(normalizeAddress(params.get("from")) ?? "")
      ? [{ tokenAddress, amountRaw }]
      : [];
  });
}

/** Pools of one lock's vote, as the voter's `Voted` logs name them; shares are of this vote's weight. */
function votedPools(tx: MoralisDecodedTransaction, voter: string, tokenId: string | null) {
  if (!tokenId) return [];
  const votes = (tx.logs ?? []).flatMap((log) => {
    if (log.decoded_event?.label !== "Voted" || normalizeAddress(log.address) !== normalizeAddress(voter)) return [];
    const params = new Map((log.decoded_event.params ?? []).map((param) => [param.name ?? "", String(param.value)]));
    const poolAddress = normalizeAddress(params.get("pool"));
    const weight = params.get("weight");
    return params.get("tokenId") === tokenId && poolAddress && weight ? [{ poolAddress, weight: BigInt(weight) }] : [];
  });
  const total = votes.reduce((sum, vote) => sum + vote.weight, 0n);
  return votes.map((vote) => ({
    poolAddress: vote.poolAddress,
    weightPercent: total > 0n ? String(Number((vote.weight * 1_000_000n) / total) / 10_000) : null,
  }));
}

function governanceClassificationFromCall(input: {
  call: EngineV2DecodedCall;
  tx: MoralisDecodedTransaction;
  walletAddress: string;
}): EngineV2Classification | null {
  const functionName = input.call.functionName;
  const entry = input.call.entry;
  if (!functionName || !entry) return null;

  // Dispatch by address: a registered contract with another role (a migration
  // contract also exposes `vote` and `claimFees`) is not a governance call.
  const target = lookupProtocolContract(entry.chainId, input.call.targetAddress);
  if (target && !isGovernanceContractRole(target.role)) return null;

  const tokenId = firstTokenId(input.call.args);
  const votingEscrowAddress = resolveVotingEscrowAddress({
    chainId: entry.chainId,
    targetAddress: input.call.targetAddress,
    logAddresses: (input.tx.logs ?? []).map((log) => log.address),
  });
  const evidence = {
    sourceClassifier: "engine-v2-governance",
    functionName,
    callPath: input.call.callPath,
    targetAddress: input.call.targetAddress || null,
    contractKind: input.call.entry?.expectedKind ?? null,
    noTimeWindowOwnershipInference: true,
    identityRule: "explicit_lock_token_id_or_governance_abi",
  } satisfies Record<string, unknown>;

  if (functionName === "vote") {
    const pools = votedPools(input.tx, input.call.targetAddress, tokenId);
    return {
      eventType: "governance_vote",
      eventFamily: "governance",
      coverageStatus: tokenId ? "full" : "partial",
      confidence: "high",
      reasonCodes: tokenId ? [] : ["missing_lock_origin"],
      evidence,
      metadataJson: {
        tokenId,
        lockTokenId: tokenId,
        votingEscrowAddress,
        ...(pools.length > 0 ? { votedPools: pools } : {}),
      },
    };
  }

  if (functionName === "poke" || functionName === "reset") {
    return {
      eventType: functionName === "poke" ? "governance_poke" : "governance_reset",
      eventFamily: "governance",
      coverageStatus: tokenId ? "full" : "partial",
      confidence: "high",
      reasonCodes: tokenId ? [] : ["missing_lock_origin"],
      evidence,
      metadataJson: {
        tokenId,
        lockTokenId: tokenId,
        votingEscrowAddress,
      },
    };
  }

  if (functionName === "depositManaged") {
    const managedTokenId = asString(input.call.args[1]);
    return {
      eventType: "governance_deposit_managed",
      eventFamily: "governance",
      coverageStatus: tokenId && managedTokenId ? "full" : "partial",
      confidence: "high",
      reasonCodes: tokenId && managedTokenId ? [] : ["missing_explicit_evidence"],
      evidence,
      metadataJson: {
        tokenId,
        lockTokenId: tokenId,
        managedTokenId,
        votingEscrowAddress,
      },
    };
  }

  if (functionName === "withdrawManaged") {
    // The escrow says which managed lock it left and how much came back.
    const out = votingEscrowAddress ? soleEscrowLog(input.tx, votingEscrowAddress, "WithdrawManaged") : null;
    return {
      eventType: "governance_managed_exit",
      eventFamily: "governance",
      coverageStatus: out ? "full" : "partial",
      confidence: "high",
      reasonCodes: out ? [] : ["missing_explicit_evidence"],
      evidence,
      metadataJson: {
        tokenId,
        lockTokenId: tokenId,
        managedTokenId: out?.get("_mTokenId") ?? null,
        lockTotalAmountRaw: out?.get("_weight") ?? null,
        votingEscrowAddress,
      },
    };
  }

  if (functionName === "claimBribes" || functionName === "claimFees") {
    const distributorAddresses = Array.from(new Set(input.call.args.flatMap((arg) => flattenAddresses(arg))));
    const distributorAddress = distributorAddresses[0] ?? null;
    const rewardItems = claimedItems(input.tx, input.walletAddress, distributorAddresses);
    return {
      eventType: functionName === "claimBribes" ? "governance_bribe_claim" : "governance_fee_claim",
      eventFamily: "governance",
      coverageStatus: "partial",
      confidence: "high",
      reasonCodes: ["missing_distributor_pool_link"],
      evidence,
      metadataJson: {
        tokenId,
        lockTokenId: tokenId,
        votingEscrowAddress,
        distributorAddress,
        distributorAddresses,
        sourceContract: distributorAddress,
        ...(rewardItems.length > 0 ? { rewardItems } : {}),
      },
    };
  }

  if (functionName === "claim" && input.call.entry?.expectedKind === "governance-rebase") {
    return {
      eventType: "governance_rebase_claim",
      eventFamily: "governance",
      coverageStatus: tokenId ? "full" : "partial",
      confidence: "high",
      reasonCodes: tokenId ? [] : ["missing_lock_origin"],
      evidence,
      metadataJson: {
        tokenId,
        lockTokenId: tokenId,
        votingEscrowAddress,
      },
    };
  }

  if (input.call.entry?.expectedKind === "governance-lock") {
    // sAERO names its calls `createStake`, `increaseStakeAmount` and
    // `increaseStakingPeriod`; they create, fund and extend a lock like the
    // legacy escrow's `createLock`, `increaseAmount` and `increaseUnlockTime`.
    const creates = functionName === "createLock" || functionName === "createStake";
    const increases = functionName === "increaseAmount" || functionName === "increaseStakeAmount";
    if (creates || increases) {
      // The escrow's own `Deposit` log says which lock got how much.
      const deposit = soleEscrowLog(input.tx, input.call.entry.address, "Deposit");
      const lockTokenId = deposit?.get("tokenId") ?? (increases ? tokenId : null);
      const lockAmountRaw = deposit?.get("value") ?? null;
      return {
        eventType: creates ? "governance_lock_created" : "governance_lock_increase",
        eventFamily: "governance",
        coverageStatus: lockTokenId && lockAmountRaw ? "full" : "partial",
        confidence: "high",
        reasonCodes: lockTokenId && lockAmountRaw ? [] : ["missing_explicit_evidence"],
        evidence,
        metadataJson: { tokenId: lockTokenId, lockTokenId, lockAmountRaw, votingEscrowAddress: input.call.entry.address },
      };
    }
    if (functionName === "merge") {
      const merge = soleEscrowLog(input.tx, input.call.entry.address, "Merge");
      const lockTokenId = merge?.get("_to") ?? asString(input.call.args[1]);
      return {
        eventType: "governance_lock_merge",
        eventFamily: "governance",
        coverageStatus: merge ? "full" : "partial",
        confidence: "high",
        reasonCodes: merge ? [] : ["missing_explicit_evidence"],
        evidence,
        metadataJson: {
          tokenId: lockTokenId,
          lockTokenId,
          mergedLockTokenId: merge?.get("_from") ?? asString(input.call.args[0]),
          mergedAmountRaw: merge?.get("_amountFrom") ?? null,
          lockTotalAmountRaw: merge?.get("_amountFinal") ?? null,
          votingEscrowAddress: input.call.entry.address,
        },
      };
    }
    if (functionName === "delegate") {
      // sAERO `delegate(_delegator, _delegatee)`: the escrow's DelegateChanged
      // log confirms which lock now receives this lock's voting power.
      const changed = soleEscrowLog(input.tx, input.call.entry.address, "DelegateChanged");
      return {
        eventType: "governance_lock_delegate",
        eventFamily: "governance",
        coverageStatus: tokenId && changed ? "full" : "partial",
        confidence: "high",
        reasonCodes: tokenId && changed ? [] : ["missing_explicit_evidence"],
        evidence,
        metadataJson: {
          tokenId,
          lockTokenId: tokenId,
          delegateTokenId: changed?.get("_toDelegate") ?? null,
          previousDelegateTokenId: changed?.get("_fromDelegate") ?? null,
          votingEscrowAddress: input.call.entry.address,
        },
      };
    }
    if (functionName === "increaseUnlockTime" || functionName === "increaseStakingPeriod") {
      return {
        eventType: "governance_lock_extend",
        eventFamily: "governance",
        coverageStatus: tokenId ? "full" : "partial",
        confidence: "high",
        reasonCodes: tokenId ? [] : ["missing_lock_origin"],
        evidence,
        metadataJson: {
          tokenId,
          lockTokenId: tokenId,
          votingEscrowAddress: input.call.entry.address,
        },
      };
    }
    if (functionName === "withdraw") {
      return {
        eventType: "governance_lock_withdraw",
        eventFamily: "governance",
        coverageStatus: tokenId ? "full" : "partial",
        confidence: "high",
        reasonCodes: tokenId ? [] : ["missing_lock_origin"],
        evidence,
        metadataJson: {
          tokenId,
          lockTokenId: tokenId,
          votingEscrowAddress: input.call.entry.address,
        },
      };
    }
  }

  return null;
}

export function classifyGovernanceTransaction(input: {
  tx: MoralisDecodedTransaction;
  walletAddress: Address;
  registry: Map<Address, AbiRegistryEntry>;
}): EngineV2Classification | null {
  const baseClassification = classifyBaseTransaction(input);
  if (baseClassification.eventType === "failed_transaction" || baseClassification.coverageStatus === "excluded") {
    return null;
  }

  const decodedCalls = decodeCanonicalTransactionCalls({
    tx: input.tx,
    registry: input.registry,
  });
  const nativeClassification = decodedCalls
    .map((call) => governanceClassificationFromCall({ call, tx: input.tx, walletAddress: input.walletAddress }))
    .find((classification): classification is EngineV2Classification => Boolean(classification));
  if (nativeClassification) {
    return nativeClassification;
  }

  if (!baseClassification.eventType.startsWith("governance_")) return null;

  return {
    ...baseClassification,
    eventFamily: "governance",
    evidence: {
      ...baseClassification.evidence,
      identityRule: "explicit_lock_token_id_or_governance_abi",
      noTimeWindowOwnershipInference: true,
    },
  };
}

