/**
 * Autopilot Relay movements and the sAERO escrow `Rebalance` event (S9).
 *
 * Only logs of listed Relays and of the verified sAERO escrow count. A Relay
 * deposit or withdrawal claims a lock of the wallet only when the escrow's own
 * log in the same transaction names that token id. The escrow `Rebalance` moves
 * stake between sAERO ids: it is a protocol operation, never the user
 * rebalancing procedure, so no event type here says "rebalance". Completions a
 * keeper runs later are not the wallet's transactions and are not inferred.
 * No log of a wallet transaction names a Relay's share token, so share transfers
 * are never matched by amount: they stay unexplained.
 */
import type { MoralisDecodedTransaction } from "@/server/analysis/decoded-history";
import { listProtocolContracts, lookupProtocolContract } from "@/server/protocols/registry";

import { logIndexOf, toEventMovement, type Draft, type Movement } from "./aero-draft";

type StakeDelta = { tokenId: string; amountRaw: string; recipient?: string };

type RelayInput = {
  tx: MoralisDecodedTransaction;
  wallet: string;
  chainId: number;
  movements: Movement[];
};

type RelayLog = { relay: string; order: number; label: string; params: Map<string, string> };

const walletSide = (movement: Movement) => movement.direction === "in" || movement.direction === "out";

function decodedLogs(tx: MoralisDecodedTransaction) {
  return (tx.logs ?? []).flatMap((log, index) => (log.address && log.decoded_event
    ? [{
      address: log.address.toLowerCase(),
      order: Number(log.log_index ?? index),
      label: log.decoded_event.label ?? "",
      params: new Map((log.decoded_event.params ?? []).map((param) => [param.name ?? "", String(param.value)])),
    }]
    : []));
}

function stakeDeltas(json: string | undefined): StakeDelta[] {
  try {
    return (JSON.parse(json ?? "[]") as Array<Record<string, unknown>>).map((item) => ({
      tokenId: String(item.tokenId),
      amountRaw: String(item.amount),
      ...(item.recipient ? { recipient: String(item.recipient).toLowerCase() } : {}),
    }));
  } catch {
    return [];
  }
}

export function relayDrafts(input: RelayInput): { drafts: Draft[]; sharesUnidentified: boolean } {
  const logs = decodedLogs(input.tx);
  const escrow = listProtocolContracts({ chainId: input.chainId, role: "voting_escrow", protocolVersion: "aero" })[0]?.address ?? null;
  const rebalances = logs.filter((log) => log.address === escrow && log.label === "Rebalance").map((log) => ({
    order: log.order,
    sources: stakeDeltas(log.params.get("sources")),
    destinations: stakeDeltas(log.params.get("destinations")),
  }));
  const relayLogs: RelayLog[] = logs
    .filter((log) => lookupProtocolContract(input.chainId, log.address)?.role === "relay")
    .map((log) => ({ relay: log.address, order: log.order, label: log.label, params: log.params }));
  /** The wallet minted or burned shares that no transfer of this batch can be tied to. */
  let sharesUnidentified = false;
  const escrowNfts = input.movements
    .filter((movement) => movement.assetType === "erc721" && movement.tokenAddress === escrow && walletSide(movement));
  /** An event only carries the stake NFTs its own log names. */
  const nftsOf = (tokenIds: Array<string | undefined>) => escrowNfts
    .filter((movement) => tokenIds.includes(String(movement.tokenId)))
    .sort((left, right) => logIndexOf(left) - logIndexOf(right))
    .map(toEventMovement);

  const draft = (
    eventType: "governance_relay_join" | "governance_relay_exit",
    log: RelayLog,
    options: { tokenId: string | undefined; side: "sources" | "destinations"; reasons: string[]; unresolved?: boolean; metadata: Record<string, unknown> },
  ): Draft => {
    const named = options.tokenId !== undefined
      && rebalances.some((item) => item[options.side].some((delta) => delta.tokenId === options.tokenId));
    return {
      eventType,
      eventFamily: "governance",
      order: log.order,
      reasons: options.reasons,
      unresolved: options.unresolved,
      movements: nftsOf([options.tokenId]),
      metadata: {
        sourceSurface: "governance",
        protocolSurface: "relay",
        relayAddress: log.relay,
        votingEscrowAddress: escrow,
        governanceEventId: `${input.tx.hash.toLowerCase()}:${eventType}:${log.relay}:${log.order}`,
        ...(named && !options.unresolved ? { lockTokenId: options.tokenId, tokenId: options.tokenId } : {}),
        ...options.metadata,
      },
    };
  };
  const escrowNames = (side: "sources" | "destinations", tokenId: string | undefined) =>
    rebalances.some((item) => item[side].some((delta) => delta.tokenId === tokenId));

  const drafts: Draft[] = [];
  const ofRelay = (relay: string, label: string) => relayLogs.filter((log) => log.relay === relay && log.label === label);
  for (const log of relayLogs) {
    const { params } = log;
    // A deposit processed in the same transaction as its request (same token id and recipient) is one join.
    const processedAlone = log.label === "DepositProcessed" && !ofRelay(log.relay, "DepositRequested")
      .some((item) => item.params.get("tokenId") === params.get("tokenId")
        && item.params.get("recipient") === params.get("recipient"));
    if (log.label === "DepositRequested" || processedAlone) {
      const mine = params.get("recipient") === input.wallet;
      const tokenId = params.get("tokenId");
      const processed = ofRelay(log.relay, "DepositProcessed")
        .find((item) => item.params.get("recipient") === input.wallet && item.params.get("tokenId") === tokenId);
      const shares = processed?.params.get("sharesMinted");
      if (shares) sharesUnidentified = true;
      drafts.push(draft("governance_relay_join", log, {
        tokenId,
        side: "sources",
        unresolved: !mine,
        reasons: !mine ? ["relay_recipient_outside_wallet"] : escrowNames("sources", tokenId) ? [] : ["relay_source_stake_unresolved"],
        metadata: {
          relaySourceTokenId: tokenId,
          relayAmountRaw: params.get("amount"),
          ...(params.get("id") ? { relayRequestId: params.get("id") } : {}),
          ...(shares ? { relaySharesRaw: shares } : {}),
        },
      }));
    }
    if (params.get("holder") !== input.wallet) continue;
    if (log.label === "RewardClaimed") {
      const tokenAddress = params.get("token")?.toLowerCase();
      const amountRaw = params.get("amount");
      const received = params.get("to") === input.wallet;
      drafts.push({
        eventType: "governance_relay_reward_claim",
        eventFamily: "governance",
        order: log.order,
        reasons: received ? [] : ["relay_reward_sent_outside_wallet"],
        unresolved: !received,
        movements: input.movements
          .filter((movement) => movement.direction === "in" && movement.tokenAddress === tokenAddress && movement.amountRaw === amountRaw)
          .map(toEventMovement),
        metadata: {
          sourceSurface: "governance",
          protocolSurface: "relay",
          relayAddress: log.relay,
          claimContract: log.relay,
          governanceEventId: `${input.tx.hash.toLowerCase()}:governance_relay_reward_claim:${log.order}`,
          rewardId: `${input.tx.hash.toLowerCase()}:governance_relay_reward_claim:${log.order}`,
          rewardType: "relay_reward",
          // A payout sent elsewhere is kept as evidence only, so nothing books it as collected.
          ...(received
            ? { rewardItems: [{ tokenAddress, amountRaw }], tokenAddress, amountRaw }
            : { redirectedTokenAddress: tokenAddress, redirectedAmountRaw: amountRaw }),
        },
      });
    }
    if (log.label === "WithdrawProcessed") {
      const tokenId = params.get("destinationTokenId");
      sharesUnidentified = true;
      drafts.push(draft("governance_relay_exit", log, {
        tokenId,
        side: "destinations",
        reasons: escrowNames("destinations", tokenId) ? [] : ["relay_destination_stake_unresolved"],
        metadata: { relayDestinationTokenId: tokenId, relayAmountRaw: params.get("amount"), relaySharesRaw: params.get("sharesBurnt") },
      }));
    }
    // `WithdrawProcessed` carries no request id: only the holder's completions logged after the
    // registration can be it.
    if (log.label === "WithdrawRegistered" && !ofRelay(log.relay, "WithdrawProcessed")
      .some((item) => item.params.get("holder") === input.wallet && item.order > log.order)) {
      drafts.push(draft("governance_relay_exit", log, {
        tokenId: undefined,
        side: "destinations",
        reasons: ["relay_exit_pending_processing"],
        metadata: { relayRequestedDestination: params.get("destination"), relaySharesRaw: params.get("shares"), relayRequestId: params.get("id") },
      }));
    }
  }

  // The escrow log is the mechanism of a Relay movement; on its own it is the operation.
  if (relayLogs.length === 0) {
    for (const rebalance of rebalances) {
      drafts.push({
        eventType: "governance_stake_reallocation",
        eventFamily: "governance",
        order: rebalance.order,
        // Locked amounts per sAERO id are not adjusted from this event yet.
        reasons: ["stake_reallocation_not_accounted"],
        movements: nftsOf([...rebalance.sources, ...rebalance.destinations].map((delta) => delta.tokenId)),
        metadata: {
          sourceSurface: "governance",
          protocolSurface: "voting_escrow",
          votingEscrowAddress: escrow,
          governanceEventId: `${input.tx.hash.toLowerCase()}:governance_stake_reallocation:${rebalance.order}`,
          sourceStakes: rebalance.sources,
          destinationStakes: rebalance.destinations,
        },
      });
    }
  }
  return { drafts, sharesUnidentified };
}
