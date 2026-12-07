import type { Address } from "viem";

import type { ProtocolVersion } from "@/server/protocols/registry";

import { rootVoterAbi, veVoterAbi } from "./abis";
import { multicall as defaultMulticall } from "./multicall";

export type LiveLockVotes =
  /** Aerodrome: pools voted in the current weekly epoch. */
  | { kind: "epoch_pools"; pools: Array<{ pool: Address; weightRaw: string }> }
  /** Aero: AERO allocated per chain. Pool-level votes live in each chain's voter. */
  | { kind: "chain_allocations"; chains: Array<{ chainId: string; amountRaw: string }> };

const WEEK = 7n * 24n * 60n * 60n;
/** `poolVote` is an array getter, read until it reverts; batches this size. */
const POOL_VOTE_BATCH = 10;
const MAX_POOL_VOTES = 100;

/** Current votes of one escrow NFT, or `null` when they cannot be read completely. */
export async function readLockVotes(input: {
  chainId: number;
  block: bigint;
  version: ProtocolVersion;
  voter: Address;
  tokenId: bigint;
  now: Date;
  multicall?: typeof defaultMulticall;
}): Promise<LiveLockVotes | null> {
  const mc = input.multicall ?? defaultMulticall;
  const { chainId, block, voter: target, tokenId } = input;
  const read = (calls: Array<{ functionName: string; args: readonly unknown[] }>, abi: typeof veVoterAbi | typeof rootVoterAbi) =>
    mc({ chainId, block, calls: calls.map((call) => ({ target, abi, ...call })) });

  if (input.version === "aero") {
    const [ids] = await read([{ functionName: "allocationChainIds", args: [tokenId] }], rootVoterAbi);
    if (ids.status !== "success") return null;
    const chains = ids.value as readonly bigint[];
    const amounts = await read(chains.map((id) => ({ functionName: "allocationChainAmounts", args: [tokenId, id] })), rootVoterAbi);
    if (amounts.some((item) => item.status !== "success")) return null;
    return { kind: "chain_allocations", chains: chains.map((id, i) => ({ chainId: id.toString(), amountRaw: String((amounts[i] as { value: unknown }).value) })) };
  }

  const [last] = await read([{ functionName: "lastVoted", args: [tokenId] }], veVoterAbi);
  if (last.status !== "success") return null;
  const now = BigInt(Math.floor(input.now.getTime() / 1000));
  // Epochs start every Thursday 00:00 UTC (ProtocolTimeLibrary.epochStart).
  if ((last.value as bigint) < now - (now % WEEK)) return { kind: "epoch_pools", pools: [] };

  const pools: Address[] = [];
  for (let offset = 0; offset < MAX_POOL_VOTES; offset += POOL_VOTE_BATCH) {
    const batch = await read(Array.from({ length: POOL_VOTE_BATCH }, (_, i) => ({ functionName: "poolVote", args: [tokenId, BigInt(offset + i)] })), veVoterAbi);
    const end = batch.findIndex((item) => item.status !== "success");
    // Only reverts all the way to the end mark the end of the array: anything else hides entries.
    if (end >= 0 && batch.slice(end).some((item) => item.status === "success" || item.reason !== "call_reverted")) return null;
    pools.push(...batch.slice(0, end < 0 ? batch.length : end).map((item) => (item as { value: unknown }).value as Address));
    if (end >= 0) break;
  }
  // A vote was cast this epoch, so an empty list means the pools could not be read.
  if (pools.length === 0 || pools.length >= MAX_POOL_VOTES) return null;
  const weights = await read(pools.map((pool) => ({ functionName: "votes", args: [tokenId, pool] })), veVoterAbi);
  if (weights.some((item) => item.status !== "success")) return null;
  return { kind: "epoch_pools", pools: pools.map((pool, i) => ({ pool, weightRaw: String((weights[i] as { value: unknown }).value) })) };
}
