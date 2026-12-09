/**
 * Autopilot Relay movements and the sAERO escrow `Rebalance` event (S9).
 * Inputs are SYNTHETIC logs encoded with the verified ABIs.
 */
import assert from "node:assert/strict";
import test from "node:test";

import type { Address, MoralisDecodedTransaction } from "@/server/analysis/decoded-history";
import {
  AERO, GAUGE, RELAY, SAERO, SWAP_POOL, THIRD_PARTY, TOKEN_A, TOKEN_B, WALLET,
  buildTx, commandInput, erc20, executeData, mintErc20, registry, relayEvent, stakeRebalance,
  nft,
} from "@/server/protocols/aero/syntheticMetarouterTx";

import { classifyTransactionsChronologically } from "./chronological-classifier";

function classify(tx: MoralisDecodedTransaction) {
  const [item] = classifyTransactionsChronologically({
    transactions: [tx], walletAddress: WALLET as Address, chainId: 8453, registry: registry(),
  });
  return [item!.classification, ...(item!.additionalClassifications ?? [])];
}

const requested = (recipient = WALLET) => relayEvent("DepositRequested", { tokenId: 11n, recipient, amount: 500n, id: 3n });
const movedToRelay = stakeRebalance([{ tokenId: 11n, amount: 500n }], [{ tokenId: 20366n, amount: 500n, recipient: RELAY }]);
const directCall = { to: RELAY, data: "0x12345678" as const };

test("a Relay deposit request is a governance join of the source stake", () => {
  const events = classify(buildTx({ ...directCall, logs: [movedToRelay, requested()] }));

  assert.deepEqual(events.map((event) => event.eventType), ["governance_relay_join"]);
  const [join] = events;
  assert.equal(join!.eventFamily, "governance");
  assert.equal(join!.coverageStatus, "full");
  assert.equal(join!.metadataJson!.relayAddress, RELAY);
  assert.equal(join!.metadataJson!.lockTokenId, "11");
  assert.equal(join!.metadataJson!.votingEscrowAddress, SAERO);
  assert.equal(join!.metadataJson!.relayAmountRaw, "500");
  assert.equal(join!.metadataJson!.protocolVersion, "aero");
});

test("without the escrow naming the stake, the join does not claim a lock", () => {
  const [join] = classify(buildTx({ ...directCall, logs: [requested()] }));
  assert.equal(join!.eventType, "governance_relay_join");
  assert.equal(join!.coverageStatus, "partial");
  assert.deepEqual(join!.reasonCodes, ["relay_source_stake_unresolved"]);
  assert.equal(join!.metadataJson!.lockTokenId, undefined);
});

test("a deposit for another recipient is not this wallet's join", () => {
  const [event] = classify(buildTx({ ...directCall, logs: [movedToRelay, requested(THIRD_PARTY)] }));
  assert.equal(event!.coverageStatus, "unresolved");
  assert.ok(event!.reasonCodes.includes("relay_recipient_outside_wallet"));
});

test("a registered withdrawal is a pending exit and a processed one is complete", () => {
  const [pending] = classify(buildTx({
    ...directCall, logs: [relayEvent("WithdrawRegistered", { holder: WALLET, shares: 90n, destination: 11n, id: 4n })],
  }));
  assert.equal(pending!.eventType, "governance_relay_exit");
  assert.equal(pending!.coverageStatus, "partial");
  assert.deepEqual(pending!.reasonCodes, ["relay_exit_pending_processing"]);

  const [done] = classify(buildTx({
    ...directCall,
    logs: [
      stakeRebalance([{ tokenId: 20366n, amount: 500n }], [{ tokenId: 12n, amount: 500n, recipient: WALLET }]),
      relayEvent("WithdrawProcessed", { holder: WALLET, sharesBurnt: 90n, amount: 500n, destinationTokenId: 12n }),
    ],
  }));
  assert.equal(done!.eventType, "governance_relay_exit");
  assert.equal(done!.coverageStatus, "full");
  assert.equal(done!.metadataJson!.lockTokenId, "12");
  assert.equal(done!.metadataJson!.relayAmountRaw, "500");
});

test("the Metarouter relay deposit command is classified from the Relay's logs", () => {
  const data = executeData([{ byte: 0x32, input: commandInput(0x32, { tokenId: 11n, amount: 500n, relay: RELAY, recipient: WALLET }) }]);
  assert.deepEqual(classify(buildTx({ data, logs: [movedToRelay, requested()] })).map((event) => event.eventType), ["governance_relay_join"]);

  const silent = classify(buildTx({ data, logs: [] }));
  assert.ok(silent.every((event) => event.coverageStatus === "unresolved"));
});

test("an escrow Rebalance on its own is a stake reallocation, never a user rebalance", () => {
  const events = classify(buildTx({
    to: SAERO,
    data: "0x12345678",
    logs: [stakeRebalance([{ tokenId: 11n, amount: 500n }], [{ tokenId: 12n, amount: 500n, recipient: WALLET }])],
  }));

  assert.deepEqual(events.map((event) => event.eventType), ["governance_stake_reallocation"]);
  const [event] = events;
  assert.equal(event!.eventFamily, "governance");
  assert.ok(!event!.eventType.includes("rebalance"));
  assert.deepEqual(event!.metadataJson!.sourceStakes, [{ tokenId: "11", amountRaw: "500" }]);
  assert.deepEqual(event!.metadataJson!.destinationStakes, [{ tokenId: "12", amountRaw: "500", recipient: WALLET }]);
  assert.equal(event!.coverageStatus, "partial");
  assert.deepEqual(event!.reasonCodes, ["stake_reallocation_not_accounted"]);
});

test("a Relay-shaped log from an unregistered contract is not trusted", () => {
  const log = { ...requested(), address: "0x00000000000000000000000000000000000000f1" };
  const events = classify(buildTx({ to: log.address, data: "0x12345678", logs: [log] }));
  assert.ok(events.every((event) => !event.eventType.startsWith("governance_relay")));
});

test("a reward mint of the same amount is never taken for the Relay shares", () => {
  const SHARE = "0x00000000000000000000000000000000000000f5";
  const events = classify(buildTx({
    data: executeData([
      { byte: 0x2d, input: commandInput(0x2d, { gauge: GAUGE, recipient: WALLET }) },
      { byte: 0x32, input: commandInput(0x32, { tokenId: 11n, amount: 500n, relay: RELAY, recipient: WALLET }) },
      { byte: 0x00 },
    ]),
    logs: [
      mintErc20(AERO, WALLET, 100n),
      movedToRelay, requested(),
      relayEvent("DepositProcessed", { tokenId: 11n, recipient: WALLET, amount: 500n, sharesMinted: 100n }),
      mintErc20(SHARE, WALLET, 100n),
      erc20(TOKEN_A, WALLET, SWAP_POOL, 40n), erc20(TOKEN_B, SWAP_POOL, WALLET, 7n),
    ],
  }));
  const swap = events.find((event) => event.eventType === "swap")!;

  // The Relay does not name its share token here, so the swap cannot be netted.
  assert.deepEqual(swap.movements, []);
  assert.ok(swap.reasonCodes.includes("swap_quantities_unresolved"));
});

const stakeNft = (tokenId: bigint) => ({ ...nft(ZERO_ADDRESS, WALLET, tokenId), address: SAERO });
const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000";
const nftIds = (movements: Array<{ assetType: string; tokenId?: string | null }> | undefined) =>
  (movements ?? []).filter((movement) => movement.assetType === "erc721").map((movement) => movement.tokenId);

test("each Relay withdrawal and reallocation carries only the stake NFTs it names", () => {
  const withdrawal = (tokenId: bigint) => [
    stakeNft(tokenId),
    stakeRebalance([{ tokenId: 20366n, amount: 500n }], [{ tokenId, amount: 500n, recipient: WALLET }]),
  ];
  const exits = classify(buildTx({
    ...directCall,
    logs: [
      ...withdrawal(12n),
      relayEvent("WithdrawProcessed", { holder: WALLET, sharesBurnt: 90n, amount: 500n, destinationTokenId: 12n }),
      ...withdrawal(13n),
      relayEvent("WithdrawProcessed", { holder: WALLET, sharesBurnt: 90n, amount: 500n, destinationTokenId: 13n }),
    ],
  }));
  const reallocations = classify(buildTx({ to: SAERO, data: "0x12345678", logs: [...withdrawal(12n), ...withdrawal(13n)] }));

  assert.deepEqual(exits.map((event) => nftIds(event.movements)), [["12"], ["13"]]);
  assert.deepEqual(reallocations.map((event) => nftIds(event.movements)), [["12"], ["13"]]);
});


const processed = (tokenId: bigint, recipient = WALLET) =>
  relayEvent("DepositProcessed", { tokenId, recipient, amount: 500n, sharesMinted: 100n });

for (const [label, tokenId, recipient] of [["token id", 99n, WALLET], ["recipient", 11n, THIRD_PARTY]] as const) {
  test(`a processed deposit with another ${label} than the request is not folded into it`, () => {
    const events = classify(buildTx({ ...directCall, logs: [movedToRelay, requested(), processed(tokenId, recipient)] }));
    assert.deepEqual(
      events.map((event) => [event.eventType, event.metadataJson!.relaySourceTokenId, event.coverageStatus === "unresolved"]),
      [["governance_relay_join", "11", false], ["governance_relay_join", String(tokenId), recipient !== WALLET]],
    );
  });
}

test("a request processed in the same transaction is still one join", () => {
  const events = classify(buildTx({ ...directCall, logs: [movedToRelay, requested(), processed(11n)] }));
  assert.deepEqual(events.map((event) => event.metadataJson!.relaySharesRaw), ["100"]);
});

const registered = relayEvent("WithdrawRegistered", { holder: WALLET, shares: 90n, destination: 11n, id: 4n });
const completed = (holder: string) => relayEvent("WithdrawProcessed", { holder, sharesBurnt: 90n, amount: 500n, destinationTokenId: 11n });
const reasonsOfExits = (logs: Parameters<typeof buildTx>[0]["logs"]) =>
  classify(buildTx({ ...directCall, logs })).map((event) => event.reasonCodes);

test("another holder's completion does not complete the wallet's registered withdrawal", () => {
  assert.deepEqual(reasonsOfExits([registered, completed(THIRD_PARTY)]), [["relay_exit_pending_processing"]]);
});

test("a completion logged before the registration is not that request's completion", () => {
  assert.deepEqual(reasonsOfExits([completed(WALLET), registered]).at(-1), ["relay_exit_pending_processing"]);
});

test("the wallet's completion after its registration is one finished exit", () => {
  assert.deepEqual(reasonsOfExits([registered, completed(WALLET)]), [["relay_destination_stake_unresolved"]]);
});

const rewardClaimed = (holder = WALLET) => relayEvent("RewardClaimed", { holder, token: TOKEN_A, to: holder, amount: 101n });

test("claiming a Relay reward is a governance reward of the amount the Relay logged", () => {
  const events = classify(buildTx({ ...directCall, logs: [erc20(TOKEN_A, RELAY, WALLET, 101n), rewardClaimed()] }));

  assert.deepEqual(events.map((event) => event.eventType), ["governance_relay_reward_claim"]);
  const [claim] = events;
  assert.equal(claim!.eventFamily, "governance");
  assert.equal(claim!.coverageStatus, "full");
  assert.equal(claim!.metadataJson!.rewardType, "relay_reward");
  assert.equal(claim!.metadataJson!.relayAddress, RELAY);
  assert.deepEqual(claim!.metadataJson!.rewardItems, [{ tokenAddress: TOKEN_A, amountRaw: "101" }]);
});

test("a Relay reward claimed for another holder is not this wallet's reward", () => {
  const events = classify(buildTx({ ...directCall, logs: [rewardClaimed(THIRD_PARTY)] }));
  assert.ok(!events.some((event) => event.eventType === "governance_relay_reward_claim"));
});

test("a Relay reward paid to another address is not collected by this wallet", () => {
  const [claim] = classify(buildTx({ ...directCall, logs: [relayEvent("RewardClaimed", { holder: WALLET, token: TOKEN_A, to: THIRD_PARTY, amount: 101n })] }));

  assert.equal(claim!.coverageStatus, "unresolved");
  assert.equal(claim!.metadataJson!.amountRaw, undefined);
  assert.equal(claim!.metadataJson!.tokenAddress, undefined);
  assert.equal(claim!.metadataJson!.redirectedAmountRaw, "101");
});
