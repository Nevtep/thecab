/** Real lock transactions (merge 0xcf0a5013, Relay exit 0x442f7795), decoded with the stored registry ABI. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";

import type { Address, MoralisDecodedTransaction } from "@/server/analysis/decoded-history";
import { decodeTransactionLogs } from "@/server/history-source/decode-logs";

import { classifyTransactionsChronologically } from "../classification/chronological-classifier";
import { loadSnapshotAbiRegistry } from "./classification-snapshot";

function classifyReal(file: string) {
  const registry = loadSnapshotAbiRegistry();
  const raw = JSON.parse(readFileSync(resolve(process.cwd(), `src/server/analysis/engine-v2/regression/fixtures/${file}`), "utf8")) as MoralisDecodedTransaction;
  const [item] = classifyTransactionsChronologically({
    transactions: [decodeTransactionLogs(raw, registry)], walletAddress: raw.from_address as Address, chainId: 8453, registry,
  });
  return item!.classification;
}

test("a real lock merge names both locks and their quantities", () => {
  const classification = classifyReal("merge-lock-tx.json");

  assert.equal(classification.eventType, "governance_lock_merge");
  assert.equal(classification.coverageStatus, "full");
  const metadata = classification.metadataJson!;
  assert.equal(metadata.lockTokenId, "110971");
  assert.equal(metadata.mergedLockTokenId, "113464");
  assert.equal(metadata.mergedAmountRaw, "1656841041078544063970");
  assert.equal(metadata.lockTotalAmountRaw, "12646480207613592622261");
});

test("a real exit from a managed lock reports the lock, the managed lock and what came back", () => {
  const classification = classifyReal("managed-exit-tx.json");

  assert.equal(classification.eventType, "governance_managed_exit");
  assert.equal(classification.coverageStatus, "full");
  assert.equal(classification.metadataJson!.lockTokenId, "113464");
  assert.equal(classification.metadataJson!.managedTokenId, "10298");
  assert.ok(classification.metadataJson!.lockTotalAmountRaw);
});
