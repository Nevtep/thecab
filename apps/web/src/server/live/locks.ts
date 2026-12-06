import type { Address } from "viem";

import { listProtocolContracts, type ProtocolVersion } from "@/server/protocols/registry";

import { veAbi } from "./abis";
import { multicall as defaultMulticall, type LiveCallResult } from "./multicall";

export type LiveLockState = "normal" | "locked" | "managed" | "unknown";

export type LiveLock = {
  chainId: number;
  protocolVersion: ProtocolVersion;
  votingEscrow: Address;
  tokenId: string;
  lockedAmountRaw: string | null;
  /** Unix seconds; 0 for permanent locks. */
  endTimestamp: string | null;
  isPermanent: boolean | null;
  votingPowerRaw: string | null;
  state: LiveLockState;
  expired: boolean | null;
  reasonCodes: string[];
};

export type LiveLocksResult = { locks: LiveLock[]; coverage: "full" | "partial"; reasonCodes: string[] };

const value = <T,>(r: LiveCallResult | undefined): T | null => (r && r.status === "success" ? (r.value as T) : null);
const ESCROW_TYPES: LiveLockState[] = ["normal", "locked", "managed"];

/**
 * Locks currently owned by the wallet. A `depositManaged` never creates a lock (BUG-EV2-002/004):
 * a managed NFT shows up here only if the wallet owns it on chain.
 * New (Aero) VotingEscrow ABI is unverified until F2-T0, so every field degrades individually.
 */
export async function readLiveLocks(input: {
  chainId: number;
  walletAddress: string;
  block: bigint;
  now?: Date;
  multicall?: typeof defaultMulticall;
}): Promise<LiveLocksResult> {
  const mc = input.multicall ?? defaultMulticall;
  const { chainId, block } = input;
  const wallet = input.walletAddress.toLowerCase() as Address;
  const nowSeconds = BigInt(Math.floor((input.now ?? new Date()).getTime() / 1000));
  const locks: LiveLock[] = [];
  const reasonCodes = new Set<string>();

  const escrows = listProtocolContracts({ chainId }).filter((e) => e.role === "voting_escrow" && e.protocolVersion !== "shared");
  for (const escrow of escrows) {
    const version = escrow.protocolVersion as ProtocolVersion;
    const target = escrow.address as Address;
    const balance = value<bigint>((await mc({ chainId, block, calls: [{ target, abi: veAbi, functionName: "balanceOf", args: [wallet] }] }))[0]);
    if (balance === null) { reasonCodes.add(`lock_enumeration_unavailable:${version}`); continue; }
    if (balance === 0n) continue;
    const ids = (await mc({ chainId, block, calls: Array.from({ length: Number(balance) }, (_, i) => ({ target, abi: veAbi, functionName: "tokenOfOwnerByIndex", args: [wallet, BigInt(i)] })) }))
      .flatMap((r) => (r.status === "success" ? [r.value as bigint] : []));
    if (ids.length < Number(balance)) reasonCodes.add(`lock_enumeration_incomplete:${version}`);

    const results = await mc({
      chainId, block,
      calls: ids.flatMap((id) => [
        { target, abi: veAbi, functionName: "locked", args: [id] },
        { target, abi: veAbi, functionName: "balanceOfNFT", args: [id] },
        { target, abi: veAbi, functionName: "escrowType", args: [id] },
      ]),
    });
    ids.forEach((id, i) => {
      const codes: string[] = [];
      const locked = value<readonly [bigint, bigint, boolean]>(results[i * 3]);
      const power = value<bigint>(results[i * 3 + 1]);
      const type = value<number | bigint>(results[i * 3 + 2]);
      if (!locked) codes.push("locked_unavailable");
      if (power === null) codes.push("voting_power_unavailable");
      if (type === null) codes.push("escrow_type_unavailable");
      const isPermanent = locked ? locked[2] : null;
      const end = locked ? locked[1] : null;
      locks.push({
        chainId, protocolVersion: version, votingEscrow: target, tokenId: id.toString(),
        lockedAmountRaw: locked ? locked[0].toString() : null,
        endTimestamp: end === null ? null : end.toString(),
        isPermanent,
        votingPowerRaw: power === null ? null : power.toString(),
        state: type === null ? "unknown" : ESCROW_TYPES[Number(type)] ?? "unknown",
        expired: end === null || isPermanent === null ? null : !isPermanent && end <= nowSeconds,
        reasonCodes: codes,
      });
      for (const code of codes) reasonCodes.add(`${code}:${version}`);
    });
  }
  return { locks, coverage: reasonCodes.size === 0 ? "full" : "partial", reasonCodes: [...reasonCodes].sort() };
}
