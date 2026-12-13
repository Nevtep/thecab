/**
 * `EXECUTE_CROSS_CHAIN` evidence rules (PR #23 review). Operations and logs come from the
 * real Ethereum tx 3; the optional flag and the ISM word are SYNTHETIC edits of it.
 */
import assert from "node:assert/strict";
import test from "node:test";

import type { Hex } from "viem";

import { decodeMetarouterExecute, flattenMetarouterOperations } from "@/server/protocols/aero/metarouterDecoder";
import { METAROUTER_FIXTURE_WALLET, metarouterTx } from "@/server/protocols/aero/metarouterFixtureTx";

import { remoteCallDrafts } from "./aero-bridge";

const REMOTE_CALL_DISPATCHED = "0xa82f02bdb198e6cca80598e390600aa519d0f9efca0322efa45096af14fa2087";

function input(edit: { optional?: boolean; ism?: string } = {}) {
  const tx = metarouterTx("ethereum-bridge-out");
  const decoded = decodeMetarouterExecute(tx.input as Hex);
  assert.equal(decoded.status, "decoded");
  if (decoded.status !== "decoded") throw new Error("fixture must decode");
  const operations = flattenMetarouterOperations(decoded.operations)
    .filter((operation) => operation.name === "EXECUTE_CROSS_CHAIN")
    .map((operation) => ({ ...operation, mayHaveReverted: edit.optional ?? operation.mayHaveReverted }));
  const logs = (tx.logs ?? []).map((log) => (edit.ism && log.topic0?.toLowerCase() === REMOTE_CALL_DISPATCHED
    ? { ...log, data: `${log.data!.slice(0, 66)}${edit.ism.replace(/^0x/, "").padStart(64, "0")}${log.data!.slice(130)}` }
    : log));
  return { chainId: 1, tx: { ...tx, logs }, wallet: METAROUTER_FIXTURE_WALLET, operations };
}

test("an optional cross-chain call that dispatched is still the wallet's remote call", () => {
  const result = remoteCallDrafts(input({ optional: true }));
  assert.deepEqual(result.drafts.map((draft) => draft.eventType), ["bridge_remote_call"]);
  assert.deepEqual(result.unexplained, []);
});

test("an optional cross-chain call with a dispatch that cannot be paired stays unexplained", () => {
  const base = input({ optional: true });
  const result = remoteCallDrafts({ ...base, operations: [...base.operations, ...base.operations] });
  assert.deepEqual(result.drafts, []);
  assert.equal(result.unexplained.length, 2);
});

test("a remote call through a custom destination ISM is left unexplained: its account is not derived for it", () => {
  const result = remoteCallDrafts(input({ ism: "0x00000000000000000000000000000000000000ee" }));
  assert.deepEqual(result.drafts, []);
  assert.equal(result.unexplained.length, 1);
});
