/**
 * Aero Metarouter and claimEmissions classification (S3, S4). Metarouter inputs
 * are SYNTHETIC (protocols/aero/syntheticMetarouterTx.ts); claim inputs are the
 * real fixtures.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";

import type { Address, MoralisDecodedTransaction } from "@/server/analysis/decoded-history";
import { decodeTransactionLogs } from "@/server/history-source/decode-logs";
import { normalizeLog } from "@/server/history-source/normalize";
import {
  AERO, GAUGE, NPM, POOL, ROUTER, SWAP_POOL, THIRD_PARTY, TOKEN_A, TOKEN_B, WALLET,
  buildTx, commandInput, erc20, executeData, mintErc20, nft, nftBurn, nftMint, npmEvent, poolClaimed, registry,
} from "@/server/protocols/aero/syntheticMetarouterTx";
import { aeroFacts } from "@/server/protocols/aero/basicPoolChain";

import { classifyTransactionsChronologically } from "./chronological-classifier";

const DEPOSIT = (tokenId: bigint) => `8453:${NPM}:${tokenId}`;

function classify(tx: MoralisDecodedTransaction, walletAddress = WALLET, historyTransactions: MoralisDecodedTransaction[] = []) {
  const [item] = classifyTransactionsChronologically({
    transactions: [tx], historyTransactions, walletAddress: walletAddress as Address, chainId: 8453, registry: registry(), basicFacts: aeroFacts(),
  });
  return [item!.classification, ...(item!.additionalClassifications ?? [])];
}

const flows = (movements: Array<{ direction?: string; tokenAddress?: string | null; amountRaw: string | null; assetType: string }> | undefined) =>
  (movements ?? [])
    .filter((movement) => movement.assetType !== "erc721")
    .map((movement) => `${movement.direction}:${movement.tokenAddress}:${movement.amountRaw}`)
    .sort();

const mintCommand = { byte: 0x24, input: commandInput(0x24, { token0: TOKEN_A, token1: TOKEN_B, recipient: WALLET }) };
const mintLogs = [
  erc20(TOKEN_A, WALLET, ROUTER, 100n),
  erc20(TOKEN_B, WALLET, POOL, 50n),
  erc20(TOKEN_A, ROUTER, POOL, 90n),
  nftMint(WALLET, 63039n),
  npmEvent("IncreaseLiquidity", 63039n, 90n, 50n),
  erc20(TOKEN_A, ROUTER, WALLET, 10n),
];

test("a mint batch creates a position from logs and leftovers are not rewards", () => {
  const events = classify(buildTx({ data: executeData([mintCommand]), logs: mintLogs }));

  assert.deepEqual(events.map((event) => event.eventType), ["manual_position_created"]);
  const [event] = events;
  assert.equal(event!.eventFamily, "deposit");
  assert.equal(event!.coverageStatus, "full");
  assert.equal(event!.metadataJson!.depositId, DEPOSIT(63039n));
  assert.equal(event!.metadataJson!.poolId, `8453:${POOL}`);
  assert.equal(event!.metadataJson!.protocolVersion, "aero");
  assert.deepEqual(flows(event!.movements), [`out:${TOKEN_A}:90`, `out:${TOKEN_B}:50`]);
});

test("a swap batch is one swap with the wallet's net quantities", () => {
  const events = classify(buildTx({
    data: executeData([{ byte: 0x00 }]),
    logs: [erc20(TOKEN_A, WALLET, SWAP_POOL, 100n), erc20(TOKEN_B, SWAP_POOL, WALLET, 7n)],
  }));

  assert.deepEqual(events.map((event) => event.eventType), ["swap"]);
  assert.equal(events[0]!.coverageStatus, "full");
  assert.deepEqual(flows(events[0]!.movements), [`in:${TOKEN_B}:7`, `out:${TOKEN_A}:100`]);
});

/** The earlier transaction that minted a position: its opening in history. */
const openingOf = (tokenId: bigint) => ({
  ...buildTx({ hash: "0x0911", data: executeData([mintCommand]), logs: [nftMint(WALLET, tokenId)] }),
  block_number: "1",
  block_timestamp: "2026-10-23T00:00:00.000Z",
});

test("a batch keeps every operation, fees are Collect minus Decrease and no rebalance event exists", () => {
  const events = classify(buildTx({
    data: executeData([
      { byte: 0x26, input: commandInput(0x26, { tokenId: 5n }) },
      { byte: 0x27, input: commandInput(0x27, { tokenId: 5n, recipient: ROUTER }) },
      { byte: 0x28, input: commandInput(0x28, { tokenId: 5n }) },
      { byte: 0x00 },
      mintCommand,
    ]),
    logs: [
      npmEvent("DecreaseLiquidity", 5n, 50n, 40n),
      erc20(TOKEN_A, POOL, ROUTER, 53n),
      erc20(TOKEN_B, POOL, ROUTER, 42n),
      npmEvent("Collect", 5n, 53n, 42n),
      nftBurn(WALLET, 5n),
      erc20(TOKEN_B, ROUTER, SWAP_POOL, 22n),
      erc20(TOKEN_A, SWAP_POOL, ROUTER, 30n),
      erc20(TOKEN_A, ROUTER, POOL, 80n),
      erc20(TOKEN_B, ROUTER, POOL, 20n),
      nftMint(WALLET, 6n),
      npmEvent("IncreaseLiquidity", 6n, 80n, 20n),
      erc20(TOKEN_A, ROUTER, WALLET, 3n),
    ],
  }), WALLET, [openingOf(5n)]);

  assert.deepEqual(events.map((event) => event.eventType), [
    "manual_position_withdraw", "manual_position_fee_claim", "swap", "manual_position_created",
  ]);
  const [withdraw, fees, swap, mint] = events;
  assert.equal(withdraw!.metadataJson!.depositId, DEPOSIT(5n));
  assert.deepEqual(flows(withdraw!.movements), [`in:${TOKEN_A}:50`, `in:${TOKEN_B}:40`]);
  assert.deepEqual(flows(fees!.movements), [`in:${TOKEN_A}:3`, `in:${TOKEN_B}:2`]);
  assert.deepEqual(fees!.metadataJson!.rewardItems, [
    { tokenAddress: TOKEN_A, amountRaw: "3" }, { tokenAddress: TOKEN_B, amountRaw: "2" },
  ]);
  // Conservation: wallet net (+3 A) minus position quantities.
  assert.deepEqual(flows(swap!.movements), [`in:${TOKEN_A}:30`, `out:${TOKEN_B}:22`]);
  assert.equal(mint!.metadataJson!.depositId, DEPOSIT(6n));
});

test("token id 0 resolves to the NFT minted in the same batch, from logs", () => {
  const events = classify(buildTx({
    data: executeData([mintCommand, { byte: 0x29, input: commandInput(0x29, { gauge: GAUGE }) }]),
    logs: [
      erc20(TOKEN_A, WALLET, POOL, 90n), erc20(TOKEN_B, WALLET, POOL, 50n),
      nftMint(ROUTER, 7n), npmEvent("IncreaseLiquidity", 7n, 90n, 50n), nft(ROUTER, GAUGE, 7n),
    ],
  }));

  assert.deepEqual(events.map((event) => event.eventType), ["manual_position_created", "manual_gauge_stake"]);
  assert.equal(events[1]!.metadataJson!.depositId, DEPOSIT(7n));
  assert.equal(events[1]!.metadataJson!.gaugeAddress, GAUGE);
});

test("an unknown command stays unresolved and never becomes capital out", () => {
  const events = classify(buildTx({
    data: executeData([{ byte: 0x7f, input: "0x" }]),
    logs: [erc20(TOKEN_A, WALLET, THIRD_PARTY, 100n)],
  }));

  assert.deepEqual(events.map((event) => event.eventType), ["router_execute"]);
  assert.equal(events[0]!.coverageStatus, "unresolved");
  assert.deepEqual(events[0]!.reasonCodes, ["metarouter_unknown_command"]);
  assert.deepEqual(events[0]!.movements, []);
});

test("known operations of a batch with an unknown command are kept but not trusted as complete", () => {
  const events = classify(buildTx({ data: executeData([mintCommand, { byte: 0x7f, input: "0x" }]), logs: mintLogs }));

  assert.deepEqual(events.map((event) => event.eventType), ["manual_position_created", "router_execute"]);
  assert.equal(events[0]!.coverageStatus, "partial");
});

test("a payment-only batch is unresolved, not a cash out", () => {
  const events = classify(buildTx({
    data: executeData([{ byte: 0x05, input: commandInput(0x05, { token: TOKEN_A, recipient: THIRD_PARTY }) }]),
    logs: [erc20(TOKEN_A, WALLET, THIRD_PARTY, 100n)],
  }));

  assert.deepEqual(events.map((event) => event.eventType), ["router_execute"]);
  assert.equal(events[0]!.coverageStatus, "unresolved");
});

test("an allow-revert command without effects in the logs produces no operation", () => {
  const events = classify(buildTx({ data: executeData([mintCommand, { byte: 0x80 }]), logs: mintLogs }));

  assert.deepEqual(events.map((event) => event.eventType), ["manual_position_created"]);
});

test("value sent to a third party by a batch is never reported as complete", () => {
  const events = classify(buildTx({
    data: executeData([{ byte: 0x00, input: commandInput(0x00, { recipient: THIRD_PARTY }) }]),
    logs: [erc20(TOKEN_A, WALLET, SWAP_POOL, 100n), erc20(TOKEN_B, SWAP_POOL, THIRD_PARTY, 7n)],
  }));

  assert.deepEqual(events.map((event) => event.eventType), ["swap"]);
  assert.equal(events[0]!.coverageStatus, "partial");
  assert.ok(events[0]!.reasonCodes.includes("metarouter_recipient_outside_wallet"));
});

test("a gauge claim inside a batch counts only the AERO minted to the wallet", () => {
  const events = classify(buildTx({
    data: executeData([{ byte: 0x2d, input: commandInput(0x2d, { gauge: GAUGE, recipient: WALLET, tokenIds: [9n] }) }]),
    logs: [mintErc20(AERO, WALLET, 100n), mintErc20(AERO, THIRD_PARTY, 5n)],
  }));

  assert.deepEqual(events.map((event) => event.eventType), ["manual_gauge_reward_claim"]);
  assert.equal(events[0]!.metadataJson!.amountRaw, "100");
  assert.equal(events[0]!.metadataJson!.claimContract, GAUGE);
  assert.deepEqual(events[0]!.metadataJson!.claimTokenIds, ["9"]);
  assert.equal(events[0]!.metadataJson!.tokenId, undefined);
});

type Fixture = {
  hash: string; from: string; to: string; value: string; input: string;
  logs: Array<{ logIndex: number; address: string; topics: string[]; data: string }>;
};

function fixtureTx(name: string) {
  const fixture = JSON.parse(readFileSync(resolve(process.cwd(), "src/server/protocols/aero/__fixtures__", `${name}.json`), "utf8")) as Fixture;
  return decodeTransactionLogs({
    hash: fixture.hash,
    from_address: fixture.from,
    to_address: fixture.to,
    value: fixture.value,
    input: fixture.input,
    receipt_status: "1",
    block_timestamp: "2026-11-01T00:00:00.000Z",
    logs: fixture.logs.map((log) => normalizeLog({ transactionHash: fixture.hash, logIndex: BigInt(log.logIndex), address: log.address, data: log.data, topics: log.topics })),
  }, registry());
}

for (const [name, tokenIds] of [["claim-emissions-cl-gauge", ["234792"]], ["claim-emissions-v2-gauge", []]] as const) {
  test(`real ${name}: the reward is only the AERO received by the wallet`, () => {
    const tx = fixtureTx(name);
    const wallet = tx.from_address!;
    const toWallet = tx.logs!.find((log) => log.address === AERO && log.decoded_event?.params?.some((param) => param.name === "to" && param.value === wallet))!;
    const amount = toWallet.decoded_event!.params!.find((param) => param.name === "amount" || param.name === "value")!.value!;
    const events = classify(tx, wallet);

    assert.deepEqual(events.map((event) => event.eventType), ["manual_gauge_reward_claim"]);
    assert.equal(events[0]!.coverageStatus, "full");
    assert.equal(events[0]!.metadataJson!.tokenAddress, AERO);
    assert.equal(events[0]!.metadataJson!.amountRaw, amount);
    assert.equal(events[0]!.metadataJson!.claimContract, tx.to_address);
    assert.deepEqual(events[0]!.metadataJson!.claimTokenIds, tokenIds);
    assert.deepEqual(flows(events[0]!.movements), [`in:${AERO}:${amount}`]);
  });
}

test("an Aero protocol call with only outbound tokens is not turned into capital out", () => {
  const [event] = classify(buildTx({
    to: "0x293ba185d875b5c562b552082cfef630dab57bad",
    data: "0x12345678",
    logs: [erc20(TOKEN_A, WALLET, THIRD_PARTY, 100n)],
  }));

  assert.equal(event!.eventType, "protocol_contract_call_unmapped");
  assert.equal(event!.coverageStatus, "unresolved");
  assert.deepEqual(event!.movements, []);
});

test("an outbound token call to a contract outside the Aero registry keeps its previous classification", () => {
  const [event] = classify(buildTx({
    to: THIRD_PARTY,
    data: "0x12345678",
    logs: [erc20(TOKEN_A, WALLET, THIRD_PARTY, 100n)],
  }));

  assert.equal(event!.eventType, "cash_out_token_transfer");
});

test("a plain AERO transfer call is still a cash out", () => {
  const [event] = classify(buildTx({
    to: AERO,
    data: "0xa9059cbb",
    logs: [erc20(AERO, WALLET, THIRD_PARTY, 100n)],
  }));

  assert.equal(event!.eventType, "cash_out_token_transfer");
});

test("increasing and unstaking an existing position keep its manager and token id identity", () => {
  const events = classify(buildTx({
    data: executeData([
      { byte: 0x2a, input: commandInput(0x2a, { gauge: GAUGE }) },
      { byte: 0x25, input: commandInput(0x25, { tokenId: 8n }) },
    ]),
    logs: [nft(GAUGE, WALLET, 8n), erc20(TOKEN_A, WALLET, POOL, 11n), npmEvent("IncreaseLiquidity", 8n, 11n, 0n)],
  }));

  assert.deepEqual(events.map((event) => [event.eventType, event.metadataJson!.depositId]), [
    ["manual_gauge_unstake", DEPOSIT(8n)], ["manual_position_increase", DEPOSIT(8n)],
  ]);
});

test("principal that was not collected moves nothing and stays partial", () => {
  const events = classify(buildTx({
    data: executeData([{ byte: 0x26, input: commandInput(0x26, { tokenId: 5n }) }]),
    logs: [npmEvent("DecreaseLiquidity", 5n, 50n, 40n)],
  }));

  assert.deepEqual(events.map((event) => event.eventType), ["manual_position_withdraw"]);
  assert.deepEqual(events[0]!.movements, []);
  assert.ok(events[0]!.reasonCodes.includes("principal_not_collected_in_tx"));
});

test("V2 pool fees are what the pool's Claim log says its fee vault paid the wallet", () => {
  const feeVault = "0x00000000000000000000000000000000000000fe";
  const events = classify(buildTx({
    data: executeData([{ byte: 0x2f, input: commandInput(0x2f, { pool: POOL, recipient: WALLET }) }]),
    logs: [erc20(TOKEN_A, feeVault, WALLET, 3n), { ...poolClaimed(WALLET, WALLET, 3n, 0n), address: POOL }],
  }));

  assert.deepEqual(events.map((event) => event.eventType), ["manual_pool_fee_claim"]);
  assert.deepEqual(flows(events[0]!.movements), [`in:${TOKEN_A}:3`]);
});

test("a known command without supported accounting stays unresolved", () => {
  const events = classify(buildTx({
    data: executeData([{ byte: 0x14 }]),
    logs: [erc20(TOKEN_A, WALLET, THIRD_PARTY, 100n)],
  }));

  assert.deepEqual(events.map((event) => [event.eventType, event.coverageStatus]), [["router_execute", "unresolved"]]);
  assert.deepEqual(events[0]!.reasonCodes, ["metarouter_operation_not_supported"]);
});

test("a required command that left no logs is reported as unresolved", () => {
  const events = classify(buildTx({ data: executeData([mintCommand]), logs: [] }));

  assert.deepEqual(events.map((event) => event.eventType), ["router_execute"]);
  assert.deepEqual(events[0]!.reasonCodes, ["metarouter_operation_without_evidence"]);
});

test("a wallet flow that no operation explains keeps the operation partial", () => {
  const events = classify(buildTx({
    data: executeData([mintCommand]),
    logs: [...mintLogs, erc20(TOKEN_B, WALLET, THIRD_PARTY, 4n)],
  }));

  assert.equal(events[0]!.coverageStatus, "partial");
  assert.ok(events[0]!.reasonCodes.includes("wallet_flow_not_explained_by_operations"));
});

test("a position minted to a third party is not a deposit of the wallet", () => {
  const events = classify(buildTx({
    data: executeData([{ byte: 0x24, input: commandInput(0x24, { token0: TOKEN_A, token1: TOKEN_B, recipient: THIRD_PARTY }) }]),
    logs: [
      erc20(TOKEN_A, WALLET, POOL, 90n), erc20(TOKEN_B, WALLET, POOL, 50n),
      nftMint(THIRD_PARTY, 9n), npmEvent("IncreaseLiquidity", 9n, 90n, 50n),
    ],
  }));

  assert.equal(events[0]!.coverageStatus, "partial");
  assert.equal(events[0]!.metadataJson!.depositId, undefined);
  assert.ok(events[0]!.reasonCodes.includes("metarouter_recipient_outside_wallet"));
});

test("a failed Metarouter transaction has no operations", () => {
  const events = classify({ ...buildTx({ data: executeData([mintCommand]), logs: [] }), receipt_status: "0" });

  assert.deepEqual(events.map((event) => event.eventType), ["failed_transaction"]);
});

const TOKEN_C = "0x00000000000000000000000000000000000000c3";
const increaseCommand = (tokenId: bigint) => ({ byte: 0x25, input: commandInput(0x25, { tokenId }) });

test("token pairs come from the transfers of each position event, never from a matching amount", () => {
  const [event] = classify(buildTx({
    data: executeData([increaseCommand(8n), increaseCommand(8n)]),
    logs: [
      erc20(TOKEN_C, WALLET, THIRD_PARTY, 100n),
      erc20(TOKEN_A, WALLET, POOL, 30n), erc20(TOKEN_B, WALLET, POOL, 10n), npmEvent("IncreaseLiquidity", 8n, 30n, 10n),
      erc20(TOKEN_A, WALLET, POOL, 70n), erc20(TOKEN_B, WALLET, POOL, 20n), npmEvent("IncreaseLiquidity", 8n, 70n, 20n),
    ],
  }));

  assert.deepEqual(flows(event!.movements), [`out:${TOKEN_A}:100`, `out:${TOKEN_B}:30`]);
  assert.equal(event!.metadataJson!.poolId, `8453:${POOL}`);
});

test("a position event without its own pool transfers keeps its tokens unresolved", () => {
  const [event] = classify(buildTx({
    data: executeData([increaseCommand(8n)]),
    logs: [
      erc20(TOKEN_A, WALLET, THIRD_PARTY, 30n), erc20(TOKEN_B, WALLET, SWAP_POOL, 10n),
      npmEvent("IncreaseLiquidity", 8n, 30n, 10n),
    ],
  }));

  assert.deepEqual(flows(event!.movements), []);
  assert.ok(event!.reasonCodes.includes("position_token_unresolved"));
  assert.equal(event!.metadataJson!.poolId, undefined);
});

test("an incoming transfer of the same amount does not prove a collect reached the wallet", () => {
  const events = classify(buildTx({
    data: executeData([
      { byte: 0x27, input: commandInput(0x27, { tokenId: 5n, recipient: THIRD_PARTY }) },
      { byte: 0x00 },
    ]),
    logs: [
      erc20(TOKEN_A, POOL, THIRD_PARTY, 50n), npmEvent("Collect", 5n, 50n, 0n),
      erc20(TOKEN_B, WALLET, SWAP_POOL, 10n), erc20(TOKEN_A, SWAP_POOL, WALLET, 50n),
    ],
  }));

  // What the third party collected explains none of the wallet's swap receipt.
  const swap = events.find((event) => event.eventType === "swap")!;
  assert.deepEqual(flows(swap.movements), [`in:${TOKEN_A}:50`, `out:${TOKEN_B}:10`]);
});

test("without the position's opening, a same-tx decrease books only the visible principal", () => {
  const events = classify(buildTx({
    data: executeData([
      { byte: 0x26, input: commandInput(0x26, { tokenId: 5n }) },
      { byte: 0x27, input: commandInput(0x27, { tokenId: 5n, recipient: WALLET }) },
    ]),
    logs: [npmEvent("DecreaseLiquidity", 5n, 10n, 0n), erc20(TOKEN_A, POOL, WALLET, 110n), npmEvent("Collect", 5n, 110n, 0n)],
  }));

  assert.deepEqual(events.map((event) => event.eventType), ["manual_position_withdraw"]);
  assert.deepEqual(flows(events[0]!.movements), [`in:${TOKEN_A}:10`]);
  assert.ok(events[0]!.reasonCodes.includes("position_collect_split_unresolved"));
  assert.equal((events[0]!.metadataJson!.unresolvedMovements as Array<{ amountRaw: string }>)[0]!.amountRaw, "100");
});

test("restaking the same position in one batch keeps every gauge operation in order", () => {
  const events = classify(buildTx({
    data: executeData([
      { byte: 0x29, input: commandInput(0x29, { gauge: GAUGE }) },
      { byte: 0x2a, input: commandInput(0x2a, { gauge: GAUGE }) },
      { byte: 0x29, input: commandInput(0x29, { gauge: GAUGE }) },
    ]),
    logs: [nft(WALLET, GAUGE, 8n), nft(GAUGE, WALLET, 8n), nft(WALLET, GAUGE, 8n)],
  }));

  assert.deepEqual(events.map((event) => event.eventType), [
    "manual_gauge_stake", "manual_gauge_unstake", "manual_gauge_stake",
  ]);
});

/** SYNTHETIC earlier transaction that only moves a position NFT (and its other logs). */
const earlier = (hash: string, block: number, logs: Parameters<typeof buildTx>[0]["logs"], from = WALLET) => ({
  ...buildTx({ hash, from, to: NPM, data: "0x12345678", logs }),
  block_number: String(block),
  block_timestamp: `2026-10-23T00:00:0${block}.000Z`,
});

/** A collect of position 5 with no decrease in the same batch: all of it is fees only if the history is complete. */
const laterCollect = (history: MoralisDecodedTransaction[]) => classify(buildTx({
  data: executeData([{ byte: 0x27, input: commandInput(0x27, { tokenId: 5n, recipient: WALLET }) }]),
  logs: [erc20(TOKEN_A, POOL, WALLET, 30n), npmEvent("Collect", 5n, 30n, 0n)],
}), WALLET, history);

for (const [label, holder] of [["another wallet", THIRD_PARTY], ["an unregistered contract", SWAP_POOL]] as const) {
  test(`a position that left to ${label} and came back no longer has a known fee split`, () => {
    const events = laterCollect([
      earlier("0x0911", 1, [nftMint(WALLET, 5n)]),
      earlier("0x0912", 2, [nft(WALLET, holder, 5n)]),
      earlier("0x0913", 3, [nft(holder, WALLET, 5n)], holder),
    ]);

    assert.deepEqual(events.map((event) => event.eventType), ["manual_position_collect"]);
    assert.deepEqual(events[0]!.reasonCodes, ["position_collect_split_unresolved"]);
    assert.deepEqual(events[0]!.movements, []);
  });
}

test("principal owed before a custody gap is not booked as principal after it", () => {
  const events = laterCollect([
    earlier("0x0911", 1, [nftMint(WALLET, 5n), npmEvent("DecreaseLiquidity", 5n, 30n, 0n)]),
    earlier("0x0912", 2, [nft(WALLET, THIRD_PARTY, 5n)]),
    earlier("0x0913", 3, [nft(THIRD_PARTY, WALLET, 5n)], THIRD_PARTY),
  ]);

  assert.deepEqual(events.map((event) => event.eventType), ["manual_position_collect"]);
  assert.deepEqual(events[0]!.reasonCodes, ["position_collect_split_unresolved"]);
});

test("the wallet's own stake in a catalog gauge is not a custody gap", () => {
  const events = laterCollect([
    earlier("0x0911", 1, [nftMint(ROUTER, 5n), nft(ROUTER, GAUGE, 5n)]),
    earlier("0x0912", 2, [nft(GAUGE, ROUTER, 5n), nft(ROUTER, WALLET, 5n)]),
  ]);

  assert.deepEqual(events.map((event) => event.eventType), ["manual_position_fee_claim"]);
  assert.deepEqual(flows(events[0]!.movements), [`in:${TOKEN_A}:30`]);
});

// NonfungiblePositionManager.collect logs the amounts it asked for; the pool rounds down.
test("a collect paid one unit short still identifies its tokens and books what arrived", () => {
  const events = classify(buildTx({
    data: executeData([{ byte: 0x27, input: commandInput(0x27, { tokenId: 5n, recipient: WALLET }) }]),
    logs: [erc20(TOKEN_A, POOL, WALLET, 49n), erc20(TOKEN_B, POOL, WALLET, 19n), npmEvent("Collect", 5n, 50n, 20n)],
  }), WALLET, [earlier("0xopen", 1, [nftMint(WALLET, 5n), npmEvent("IncreaseLiquidity", 5n, 100n, 100n)])]);

  const claim = events.find((event) => event.eventType === "manual_position_fee_claim")!;
  assert.deepEqual(flows(claim.movements), [`in:${TOKEN_A}:49`, `in:${TOKEN_B}:19`]);
  assert.deepEqual(claim.reasonCodes, []);
});

test("a transfer more than one unit short of the collect identifies nothing", () => {
  const events = classify(buildTx({
    data: executeData([{ byte: 0x27, input: commandInput(0x27, { tokenId: 5n, recipient: WALLET }) }]),
    logs: [erc20(TOKEN_A, POOL, WALLET, 48n), npmEvent("Collect", 5n, 50n, 0n)],
  }));

  assert.ok(events.some((event) => event.reasonCodes.includes("position_token_unresolved")));
});
