import type { Address } from "viem";

import { listProtocolContracts, type ProtocolVersion } from "@/server/protocols/registry";

import { relayAbi, relayFactoryAbi, shareTokenAbi, stakedVeAbi, veAbi } from "./abis";
import { multicall as defaultMulticall, type LiveCallResult } from "./multicall";
import { readLockVotes, type LiveLockVotes } from "./votes";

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
  /** Set when the stake is pooled in an Autopilot Relay; `tokenId` is then the Relay's sAERO. */
  relay?: { address: Address; name: string | null };
  /** Current votes of the escrow NFT (the Relay's own for pooled stakes); `null` if unreadable. */
  votes?: LiveLockVotes | null;
  /** Aero: raw `delegates(tokenId)` of an owned sAERO stake; `null` if unreadable. */
  delegateTokenId?: string | null;
};

/** What the wallet can claim from an Autopilot Relay (`Relay.claimable`), non-zero amounts only. */
export type LiveRelayReward = { relay: Address; token: Address; amountRaw: string };

export type LiveLocksResult = {
  locks: LiveLock[];
  relayRewards?: LiveRelayReward[];
  coverage: "full" | "partial";
  reasonCodes: string[];
};

const value = <T,>(r: LiveCallResult | undefined): T | null => (r && r.status === "success" ? (r.value as T) : null);
const ESCROW_TYPES: LiveLockState[] = ["normal", "locked", "managed"];

type Multicall = typeof defaultMulticall;
type StakedTuple = readonly [bigint, number | bigint, boolean];

/**
 * Stakes the wallet holds through Relays: its PT share of each Relay's backing. Every Relay the
 * factory created is checked, so none is assumed.
 */
async function readRelayStakes(input: {
  mc: Multicall;
  chainId: number;
  block: bigint;
  wallet: Address;
  votingEscrow: Address;
  factory: Address;
  nowSeconds: bigint;
  reasonCodes: Set<string>;
  rewards: LiveRelayReward[];
}): Promise<LiveLock[]> {
  const { mc, chainId, block, wallet, factory, votingEscrow, reasonCodes } = input;
  const read = (calls: Parameters<Multicall>[0]["calls"]) => mc({ chainId, block, calls });

  const length = value<bigint>((await read([{ target: factory, abi: relayFactoryAbi, functionName: "allRelaysLength" }]))[0]);
  if (length === 0n) return [];
  const relays = length === null
    ? null
    : value<Address[]>((await read([{ target: factory, abi: relayFactoryAbi, functionName: "allRelays", args: [0n, length] }]))[0]);
  if (!relays) { reasonCodes.add("relay_enumeration_unavailable:aero"); return []; }

  // Rewards stay claimable after the shares are gone, so every Relay is asked.
  const rewardsRead = readRelayRewards({ read, relays, wallet, reasonCodes, rewards: input.rewards });
  // Awaited below; this keeps an early rejection from being reported as unhandled.
  rewardsRead.catch(() => {});

  const tokens = (await read(relays.map((target) => ({ target, abi: relayAbi, functionName: "principalToken" })))).map((r) => value<Address>(r));
  const known = relays.flatMap((relay, i) => (tokens[i] ? [{ relay, token: tokens[i]! }] : []));
  const balances = (await read(known.map(({ token }) => ({ target: token, abi: shareTokenAbi, functionName: "balanceOf", args: [wallet] })))).map((r) => value<bigint>(r));
  if (known.length < relays.length || balances.includes(null)) reasonCodes.add("relay_enumeration_incomplete:aero");

  const stakes = await Promise.all(known.map(async ({ relay, token }, i): Promise<LiveLock | null> => {
    const shares = balances[i];
    if (!shares) return null;
    const results = await read([
      { target: relay, abi: relayAbi, functionName: "totalBacking" },
      { target: token, abi: shareTokenAbi, functionName: "totalSupply" },
      { target: relay, abi: relayAbi, functionName: "relayConfig" },
    ]);
    const backing = value<bigint>(results[0]);
    const supply = value<bigint>(results[1]);
    const config = value<{ tokenId: bigint; name: string }>(results[2]);
    const staked = config
      ? value<StakedTuple>((await read([{ target: votingEscrow, abi: stakedVeAbi, functionName: "staked", args: [config.tokenId] }]))[0])
      : null;
    const amount = backing !== null && supply ? (shares * backing) / supply : null;
    const codes = [
      ...(amount === null ? ["relay_backing_unavailable"] : []),
      ...(staked ? [] : ["relay_stake_unavailable"]),
    ];
    const isPermanent = staked ? staked[2] : null;
    const end = staked ? BigInt(staked[1]) : null;
    for (const code of codes) reasonCodes.add(`${code}:aero`);
    return {
      chainId, protocolVersion: "aero", votingEscrow,
      // Without the Relay's configuration its address still identifies the position.
      tokenId: config ? config.tokenId.toString() : relay.toLowerCase(),
      lockedAmountRaw: amount === null ? null : amount.toString(),
      endTimestamp: end === null ? null : end.toString(),
      isPermanent,
      votingPowerRaw: null,
      state: "locked",
      expired: end === null || isPermanent === null ? null : !isPermanent && end <= input.nowSeconds,
      reasonCodes: codes,
      relay: { address: relay.toLowerCase() as Address, name: config?.name ?? null },
    };
  }));
  await rewardsRead;
  return stakes.filter((stake): stake is LiveLock => stake !== null);
}

async function readRelayRewards(input: {
  read: (calls: Parameters<Multicall>[0]["calls"]) => ReturnType<Multicall>;
  relays: Address[];
  wallet: Address;
  reasonCodes: Set<string>;
  rewards: LiveRelayReward[];
}) {
  const lists = (await input.read(input.relays.map((target) => ({ target, abi: relayAbi, functionName: "rewardTokens" }))))
    .map((r) => value<readonly Address[]>(r));
  const pairs = input.relays.flatMap((relay, i) => (lists[i] ?? []).map((token) => ({ relay, token })));
  const amounts = (await input.read(pairs.map(({ relay, token }) => ({ target: relay, abi: relayAbi, functionName: "claimable", args: [input.wallet, token] }))))
    .map((r) => value<bigint>(r));
  if (lists.includes(null) || amounts.includes(null)) input.reasonCodes.add("relay_rewards_unavailable:aero");
  pairs.forEach(({ relay, token }, i) => {
    const amount = amounts[i];
    if (amount) input.rewards.push({ relay: relay.toLowerCase() as Address, token: token.toLowerCase() as Address, amountRaw: amount.toString() });
  });
}

/**
 * Locks currently owned by the wallet. A `depositManaged` never creates a lock (BUG-EV2-002/004):
 * a managed NFT shows up here only if the wallet owns it on chain.
 * Aerodrome and Aero escrows expose different reads; every field degrades individually.
 * Aero stakes pooled in a Relay are not wallet NFTs and are read through the Relay.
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
  const reasonCodes = new Set<string>();
  const relayRewards: LiveRelayReward[] = [];

  const escrows = listProtocolContracts({ chainId }).filter((e) => e.role === "voting_escrow" && e.protocolVersion !== "shared");
  // Escrows, and each escrow's Relays and own locks, do not depend on each other.
  const locks = (await Promise.all(escrows.map(async (escrow) => {
    const version = escrow.protocolVersion as ProtocolVersion;
    const target = escrow.address as Address;
    const isAero = version === "aero";
    const abi = isAero ? stakedVeAbi : veAbi;
    const factories = isAero ? listProtocolContracts({ chainId, role: "relay_factory" }) : [];
    const stakesRead = Promise.all(factories.map((factory) => readRelayStakes({ mc, chainId, block, wallet, votingEscrow: target, factory: factory.address as Address, nowSeconds, reasonCodes, rewards: relayRewards })));
    const ownRead = async (): Promise<LiveLock[]> => {
      const locks: LiveLock[] = [];
      const balance = value<bigint>((await mc({ chainId, block, calls: [{ target, abi, functionName: "balanceOf", args: [wallet] }] }))[0]);
      if (balance === null) { reasonCodes.add(`lock_enumeration_unavailable:${version}`); return locks; }
      if (balance === 0n) return locks;
      const ids = (await mc({ chainId, block, calls: Array.from({ length: Number(balance) }, (_, i) => ({ target, abi, functionName: "tokenOfOwnerByIndex", args: [wallet, BigInt(i)] })) }))
        .flatMap((r) => (r.status === "success" ? [r.value as bigint] : []));
      if (ids.length < Number(balance)) reasonCodes.add(`lock_enumeration_incomplete:${version}`);

      const fields = isAero ? ["staked", "balanceOfNFT", "delegates"] : ["locked", "balanceOfNFT", "escrowType"];
      const results = await mc({
        chainId, block,
        calls: ids.flatMap((id) => fields.map((functionName) => ({ target, abi, functionName, args: [id] }))),
      });
      ids.forEach((id, i) => {
        const codes: string[] = [];
        // Aero returns (amount, end, isPermanent) from `staked`; Aerodrome the same shape from `locked`.
        const stake = value<StakedTuple>(results[i * fields.length]);
        const power = value<bigint>(results[i * fields.length + 1]);
        const type = isAero ? null : value<number | bigint>(results[i * fields.length + 2]);
        const delegate = isAero ? value<bigint>(results[i * fields.length + 2]) : null;
        // An emptied Aero NFT (stake moved elsewhere) holds nothing.
        if (isAero && stake && stake[0] === 0n) return;
        if (!stake) codes.push("locked_unavailable");
        if (power === null) codes.push("voting_power_unavailable");
        if (!isAero && type === null) codes.push("escrow_type_unavailable");
        if (isAero && delegate === null) codes.push("delegation_unavailable");
        const isPermanent = stake ? stake[2] : null;
        const end = stake ? BigInt(stake[1]) : null;
        // The Aero escrow has no managed NFTs, so a readable owned stake is a normal one.
        const state: LiveLockState = isAero
          ? (stake ? "normal" : "unknown")
          : type === null ? "unknown" : ESCROW_TYPES[Number(type)] ?? "unknown";
        locks.push({
          chainId, protocolVersion: version, votingEscrow: target, tokenId: id.toString(),
          lockedAmountRaw: stake ? stake[0].toString() : null,
          endTimestamp: end === null ? null : end.toString(),
          isPermanent,
          votingPowerRaw: power === null ? null : power.toString(),
          state,
          expired: end === null || isPermanent === null ? null : !isPermanent && end <= nowSeconds,
          reasonCodes: codes,
          ...(isAero ? { delegateTokenId: delegate === null ? null : delegate.toString() } : {}),
        });
        for (const code of codes) reasonCodes.add(`${code}:${version}`);
      });
      return locks;
    };
    const [stakes, own] = await Promise.all([stakesRead, ownRead()]);
    return [...stakes.flat(), ...own];
  }))).flat();
  await Promise.all(locks.map(async (lock) => {
    // Managed escrows are not the wallet's own lock; an id that is not numeric has no NFT to read.
    if (lock.state === "managed" || !/^\d+$/.test(lock.tokenId)) return;
    const role = lock.protocolVersion === "aero" ? "root_voter" : "voter";
    const voter = listProtocolContracts({ chainId, role }).find((entry) => entry.protocolVersion === lock.protocolVersion);
    if (!voter) return;
    const leafVoter = lock.protocolVersion === "aero"
      ? listProtocolContracts({ chainId, role: "leaf_voter" })[0]?.address as Address | undefined
      : undefined;
    lock.votes = await readLockVotes({
      leafVoter,
      chainId, block, version: lock.protocolVersion, voter: voter.address as Address,
      tokenId: BigInt(lock.tokenId), now: input.now ?? new Date(), multicall: mc,
    });
    if (lock.votes === null) reasonCodes.add(`votes_unavailable:${lock.protocolVersion}`);
    if (lock.votes?.kind === "chain_allocations" && lock.votes.gauges === null) reasonCodes.add("leaf_votes_unavailable:aero");
  }));

  return { locks, relayRewards, coverage: reasonCodes.size === 0 ? "full" : "partial", reasonCodes: [...reasonCodes].sort() };
}
