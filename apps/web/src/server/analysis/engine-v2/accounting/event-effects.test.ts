import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";

import { accountManualDeposits } from "./deposit-accounting";
import { EVENT_EFFECTS } from "./event-effects";
import { accountRewards } from "./reward-accounting";

const SOURCES = ["src/server/analysis/engine-v2/classification", "src/server/analysis/decoded-history"];

test("every position event the classifiers can emit has an accounting effect", () => {
  const emitted = SOURCES.flatMap((directory) => readdirSync(directory)
    .filter((file) => file.endsWith(".ts") && !file.endsWith(".test.ts"))
    .flatMap((file) => readFileSync(path.join(directory, file), "utf8")
      .match(/"(manual_(position|pool|gauge)_[a-z_]+|strategy_(deposit|withdraw|reward_claim)|lp_migrated)"/g) ?? []))
    .map((literal) => literal.slice(1, -1));
  assert.ok(emitted.length > 0);
  assert.deepEqual([...new Set(emitted)].filter((type) => !(type in EVENT_EFFECTS)), []);
});

const AERO = "0x940181a94a35a4569e4529a3cdfb74e38fd98631";
const MANAGER = "0x827922686190790b37229fd06084350e74485b72";
const nft = (direction: string) => ({ assetType: "erc721", direction, tokenAddress: MANAGER, tokenId: "7", amountRaw: "1" });

const event = (id: string, eventType: string, day: number, metadataJson: object, movements: object[] = []) => ({
  id, chainId: 8453, walletAddress: "0xw", txHash: `0x${id}`, eventType, eventFamily: "deposit",
  occurredAt: new Date(Date.UTC(2026, 0, day)), sequenceIndex: day, coverageStatus: "full", confidence: "high", reasonCodes: [],
  metadataJson, evidenceJson: { movements },
});

// The shapes the classifier produces: unstaking a CL position pays its AERO in the same transaction.
const history = [
  event("a", "manual_position_created", 1, { tokenId: "7", positionManagerAddress: MANAGER, valueUsd: "1000", poolId: "8453:0xpool" }),
  event("b", "manual_gauge_stake", 2, { tokenId: null }, [nft("out")]),
  event("c", "manual_gauge_unstake", 3, { tokenId: null, valueUsd: "40" }, [
    { assetType: "erc20", direction: "in", tokenAddress: AERO, amountRaw: "5", valueUsdAtEvent: "40" }, nft("in"),
  ]),
  event("d", "manual_position_withdraw", 4, { tokenId: "7", positionManagerAddress: MANAGER, valueUsd: "1100" }),
] as never[];

test("unstaking is custody: the AERO it pays is a reward of the position, never capital", () => {
  const [deposit, ...others] = accountManualDeposits({ events: history });
  assert.equal(others.length, 0);
  assert.equal(deposit.capitalInUsd, "1000");
  assert.equal(deposit.capitalOutUsd, "1100");
  assert.equal(deposit.status, "closed");

  const rewards = accountRewards({ events: history, deposits: [deposit] });
  assert.deepEqual(rewards.map((reward) => [reward.ownerStatus, reward.linkedEntityId, reward.amountUsd, reward.poolId, reward.affectsTotals]), [
    ["manual_deposit", deposit.depositId, "40", "8453:0xpool", true],
  ]);
});
