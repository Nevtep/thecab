/** Migration classification (S5) on the real fixtures. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";

import type { AbiRegistryEntry, Address, MoralisDecodedTransaction } from "@/server/analysis/decoded-history";
import { decodeTransactionLogs } from "@/server/history-source/decode-logs";
import { buildTx, executeData, nft, nftMint, npmEvent } from "@/server/protocols/aero/syntheticMetarouterTx";
import { METAROUTER_ADDRESS } from "@/server/protocols/aero/metarouterCommands";
import { MIGRATION_WALLET, migrationRegistry, migrationTx } from "@/server/protocols/aero/migrationFixtureTx";

import { classifyTransactionsChronologically } from "./chronological-classifier";

const LEGACY_NPM = "0x827922686190790b37229fd06084350e74485b72";
const NPM = "0x4857db576ee0e45f10525ec59527bfd10beec60b";
const LEGACY_ESCROW = "0xebf418fe2512e7e6bd9b87a8f0f294acdc67e6b4";
const ESCROW = "0xbf7977e1521e9a3032bf7243ee4712f311f13915";
const LEGACY_AERO = "0x940181a94a35a4569e4529a3cdfb74e38fd98631";
const AERO = "0x3f5bf3edac59d650d8fdf9657a71f2f904a3a4ee";
const LP_MIGRATOR = "0x293ba185d875b5c562b552082cfef630dab57bad";
const LOCK_MIGRATOR = "0x22a2f7340a3fb4c7c389d91ee954766b12476721";
const WETH = "0x4200000000000000000000000000000000000006";
const USDC = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913";
const OLD_DEPOSIT = `8453:${LEGACY_NPM}:78321973`;
const NEW_DEPOSIT = `8453:${NPM}:62671`;

function classify(tx: MoralisDecodedTransaction) {
  const [item] = classifyTransactionsChronologically({
    transactions: [tx], walletAddress: MIGRATION_WALLET as Address, chainId: 8453, registry: migrationRegistry(),
  });
  return [item!.classification, ...(item!.additionalClassifications ?? [])];
}

const flows = (movements: Array<{ direction?: string; tokenAddress?: string | null; amountRaw: string | null; assetType: string }> | undefined) =>
  (movements ?? [])
    .filter((movement) => movement.assetType !== "erc721")
    .map((movement) => `${movement.direction}:${movement.tokenAddress}:${movement.amountRaw}`)
    .sort();

const without = (address: string, topicCount: number) => (logs: Array<{ address: string; topics: string[] }>) =>
  logs.filter((log) => !(log.address === address && log.topics.length === topicCount)) as never;

const LP_EXPECTED = ["manual_position_fee_claim", "manual_position_withdraw", "lp_migrated"];

function assertLpEvents(events: ReturnType<typeof classify>) {
  assert.deepEqual(events.map((event) => event.eventType), LP_EXPECTED);
  const [fees, leftover, migrated] = events;
  // Fees are Collect minus Decrease and belong to the old position.
  assert.equal(fees!.metadataJson!.depositId, OLD_DEPOSIT);
  assert.deepEqual(flows(fees!.movements), [`in:${WETH}:154487993676006247`, `in:${USDC}:363327127`]);
  // The returned tokens already include the fees, so the principal withdrawal is P - N: returned minus fees.
  assert.equal(leftover!.metadataJson!.depositId, OLD_DEPOSIT);
  assert.deepEqual(flows(leftover!.movements), [`in:${WETH}:7883139247387422`, `in:${USDC}:184033558`]);
  assert.equal(migrated!.eventFamily, "deposit");
  assert.equal(migrated!.metadataJson!.depositId, NEW_DEPOSIT);
  assert.equal(migrated!.metadataJson!.migratedFromDepositId, OLD_DEPOSIT);
  assert.equal(migrated!.metadataJson!.poolId, "8453:0x2a430bebd2082d8e05d56d64dede8944279bbc24");
  assert.deepEqual(flows(migrated!.movements), []);
  // What the new position holds from the old one, for the value history.
  assert.deepEqual(migrated!.metadataJson!.carriedQuantities, [
    { tokenAddress: WETH, amountRaw: "15107385016924454848" },
    { tokenAddress: USDC, amountRaw: "9274366100" },
  ]);
}

test("an LP migration links old and new positions and separates fees from leftover principal", () => {
  const events = classify(migrationTx("migration-slipstream-lp"));

  assertLpEvents(events);
  assert.equal(events[1]!.metadataJson!.poolId, "8453:0xb2cc224c1c9fee385f8ad6a55b4d94e92359dc59");
});

test("the same LP migration inside a Metarouter batch is read from its logs", () => {
  assertLpEvents(classify(migrationTx("migration-slipstream-lp", { to: METAROUTER_ADDRESS, input: executeData([]) })));
});

test("a lock migration links the old veNFT to the new one as a neutral event", () => {
  const events = classify(migrationTx("migration-deposit-venft"));

  assert.deepEqual(events.map((event) => event.eventType), ["lock_migrated"]);
  const [event] = events;
  assert.equal(event!.eventFamily, "governance");
  assert.equal(event!.coverageStatus, "full");
  assert.equal(event!.metadataJson!.lockTokenId, "10137");
  assert.equal(event!.metadataJson!.votingEscrowAddress, ESCROW);
  assert.equal(event!.metadataJson!.migratedFromLockKey, `8453:${LEGACY_ESCROW}:110971`);
  assert.equal(event!.metadataJson!.amountRaw, "12742737717594777746486");
  assert.deepEqual(flows(event!.movements), []);
});

test("a liquid migration is one to one from legacy AERO to AERO", () => {
  const events = classify(migrationTx("migration-deposit-liquid"));

  assert.deepEqual(events.map((event) => event.eventType), ["liquid_migrated"]);
  assert.equal(events[0]!.coverageStatus, "full");
  assert.equal(events[0]!.metadataJson!.fromTokenAddress, LEGACY_AERO);
  assert.equal(events[0]!.metadataJson!.toTokenAddress, AERO);
  assert.deepEqual(flows(events[0]!.movements), [
    `in:${AERO}:41172556742237245929197`, `out:${LEGACY_AERO}:41172556742237245929197`,
  ]);
});

test("without the migrator event the new lock stays partial and unlinked", () => {
  const events = classify(migrationTx("migration-deposit-venft", { logs: without(LOCK_MIGRATOR, 4) }));

  assert.deepEqual(events.map((event) => [event.eventType, event.metadataJson!.migrationSide, event.metadataJson!.lockTokenId]), [
    ["lock_migrated", "source", "110971"],
    ["lock_migrated", "destination", "10137"],
  ]);
  for (const event of events) {
    assert.equal(event.coverageStatus, "partial");
    assert.deepEqual(event.reasonCodes, ["migration_link_unresolved"]);
    assert.equal(event.metadataJson!.migratedFromLockKey, undefined);
  }
});

test("without the migrator event the new position stays partial and unlinked", () => {
  const events = classify(migrationTx("migration-slipstream-lp", { logs: without(LP_MIGRATOR, 4) }));
  const destination = events.find((event) => event.metadataJson!.migrationSide === "destination");

  assert.equal(destination!.eventType, "lp_migrated");
  assert.equal(destination!.coverageStatus, "partial");
  assert.ok(destination!.reasonCodes.includes("migration_link_unresolved"));
  assert.equal(destination!.metadataJson!.depositId, NEW_DEPOSIT);
  assert.equal(events.some((event) => event.metadataJson!.migratedFromDepositId !== undefined), false);
  assert.equal(events.some((event) => event.eventType === "manual_position_created"), false);
});

test("a migrator call without any migration evidence is unresolved and never capital out", () => {
  const events = classify(migrationTx("migration-deposit-liquid", {
    logs: (logs) => logs.filter((log) => log.address === LEGACY_AERO),
  }));

  assert.equal(events.length, 1);
  assert.equal(events[0]!.coverageStatus, "unresolved");
  assert.deepEqual(events[0]!.reasonCodes, ["migration_without_evidence"]);
  assert.deepEqual(events[0]!.movements, []);
});

test("a router batch that mints a lock without migrator evidence is not read as a migration", () => {
  const events = classify(migrationTx("migration-deposit-venft", {
    to: METAROUTER_ADDRESS, input: executeData([]), logs: without(LOCK_MIGRATOR, 4),
  }));

  assert.equal(events.some((event) => event.eventType === "lock_migrated"), false);
});

/** SYNTHETIC earlier transaction of the legacy position: its NFT mint and, optionally, an uncollected decrease. */
function legacyHistory(options: { opening: boolean; decreased?: [bigint, bigint] }) {
  const logs = [
    ...(options.opening ? [{ ...nftMint(MIGRATION_WALLET, 78321973n), address: LEGACY_NPM }] : []),
    ...(options.decreased ? [{ ...npmEvent("DecreaseLiquidity", 78321973n, ...options.decreased), address: LEGACY_NPM }] : []),
  ];
  // Decoded as the task decodes history: with the registry that holds the legacy ABIs.
  return decodeTransactionLogs({
    ...buildTx({ hash: "0xea41", from: MIGRATION_WALLET, to: LEGACY_NPM, data: "0x12345678", logs }),
    block_timestamp: "2026-09-01T00:00:00.000Z",
    block_number: "1",
  }, migrationRegistry());
}

function classifyWithHistory(history: MoralisDecodedTransaction) {
  const tx = migrationTx("migration-slipstream-lp");
  const [item] = classifyTransactionsChronologically({
    transactions: [tx], historyTransactions: [history],
    walletAddress: MIGRATION_WALLET as Address, chainId: 8453, registry: migrationRegistry(),
  });
  return [item!.classification, ...(item!.additionalClassifications ?? [])];
}

test("a legacy NPM opening in history makes the migration source fully known", () => {
  const events = classifyWithHistory(legacyHistory({ opening: true }));

  assertLpEvents(events);
  assert.ok(events.every((event) => event.coverageStatus === "full"));
});

test("without the source opening the migration keeps its amounts as partial", () => {
  const events = classify(migrationTx("migration-slipstream-lp"));

  assertLpEvents(events);
  for (const event of events) {
    assert.equal(event.coverageStatus, "partial");
    assert.deepEqual(event.reasonCodes, ["position_collect_split_unresolved"]);
  }
});

test("principal left uncollected by an earlier transaction is not a migration fee", () => {
  const events = classifyWithHistory(legacyHistory({ opening: true, decreased: [1000n, 7n] }));
  const fees = events.find((event) => event.eventType === "manual_position_fee_claim")!;

  assert.deepEqual(flows(fees.movements), [`in:${WETH}:${154487993676006247n - 1000n}`, `in:${USDC}:${363327127n - 7n}`]);
});

/** A legacy CLGauge the wallet fixtures stake in, with its stored verified ABI. */
const LEGACY_GAUGE = "0x6399ed6725cc163d019aa64ff55b22149d7179a8";
const legacyGaugeEntry = () => JSON.parse(readFileSync(
  resolve(process.cwd(), "../../docs/api-research/abis/base-8453", `${LEGACY_GAUGE}.json`),
  "utf8",
)) as AbiRegistryEntry;

/** SYNTHETIC history of the migrated position: mint, stake in a legacy gauge and unstake. */
function stakedLegacyHistory() {
  const moves = [
    nftMint(MIGRATION_WALLET, 78321973n),
    nft(MIGRATION_WALLET, LEGACY_GAUGE, 78321973n),
    nft(LEGACY_GAUGE, MIGRATION_WALLET, 78321973n),
  ];
  return moves.map((move, index) => decodeTransactionLogs({
    ...buildTx({ hash: `0xea5${index}`, from: MIGRATION_WALLET, to: LEGACY_GAUGE, data: "0x12345678", logs: [{ ...move, address: LEGACY_NPM }] }),
    block_timestamp: "2026-09-01T00:00:00.000Z",
    block_number: String(index + 1),
  }, migrationRegistry()));
}

function classifyAfterStake(registry: Map<Address, AbiRegistryEntry>) {
  const [item] = classifyTransactionsChronologically({
    transactions: [migrationTx("migration-slipstream-lp")], historyTransactions: stakedLegacyHistory(),
    walletAddress: MIGRATION_WALLET as Address, chainId: 8453, registry,
  });
  return [item!.classification, ...(item!.additionalClassifications ?? [])];
}

test("staking in a legacy gauge with a verified gauge ABI keeps the migration source known", () => {
  const events = classifyAfterStake(new Map([...migrationRegistry(), [LEGACY_GAUGE as Address, legacyGaugeEntry()]]));

  assertLpEvents(events);
  assert.ok(events.every((event) => event.coverageStatus === "full"));
});

test("a stake in a contract no source identifies as a gauge is a custody gap", () => {
  for (const event of classifyAfterStake(migrationRegistry())) {
    assert.equal(event.coverageStatus, "partial");
    assert.ok(event.reasonCodes.includes("position_collect_split_unresolved"));
  }
});

test("a migration whose collect is paid one unit short still reconciles and books what arrived", () => {
  // The pool rounds down, so the migrator also has one unit less of WETH to give back.
  const oneUnitLess = (logs: Array<{ logIndex: string | number; data: string }>) => logs.map((log) =>
    [627, 643].includes(Number(log.logIndex))
      ? { ...log, data: `0x${(BigInt(log.data) - 1n).toString(16).padStart(64, "0")}` }
      : log) as never;

  const events = classify(migrationTx("migration-slipstream-lp", { logs: oneUnitLess }));

  assert.deepEqual(events.map((event) => event.eventType), LP_EXPECTED);
  assert.equal(events.some((event) => event.reasonCodes.includes("migration_amounts_unreconciled")), false);
  assert.deepEqual(flows(events[0]!.movements), [`in:${WETH}:154487993676006246`, `in:${USDC}:363327127`]);
  assert.deepEqual(flows(events[1]!.movements), [`in:${WETH}:7883139247387422`, `in:${USDC}:184033558`]);
});
