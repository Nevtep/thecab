import assert from "node:assert/strict";
import test from "node:test";

import { queryKeys } from "@/queries/keys";

import {
  badgeFor,
  opensOnDefaultChange,
  buildDecisionBadgesPath,
  buildDecisionPath,
  decisionActionTarget,
  decisionRefForDeposit,
  getDecisionBadgesQueryOptions,
  getDecisionQueryOptions,
} from "./decision.queries";

const WALLET = "0x00000000000000000000000000000000000000a1";
const DEPOSIT = "8453:0x4857db576ee0e45f10525ec59527bfd10beec60b:7203233";
const LEGACY = "8453:0x827922686190790b37229fd06084350e74485b72:7203233";

test("a decision reads one deposit of one chain with the chosen widening distance", () => {
  const ref = decisionRefForDeposit({ depositId: DEPOSIT, walletAddress: WALLET.toUpperCase().replace("0X", "0x"), widenPct: 2 });
  assert.ok(ref);
  assert.equal(buildDecisionPath(ref), `/api/rebalance/decision?walletAddress=${WALLET}&chainId=8453&depositId=${encodeURIComponent(DEPOSIT)}&widenPct=2`);
  assert.deepEqual(getDecisionQueryOptions(ref).queryKey, ["rebalance-decision", 8453, WALLET, DEPOSIT, 2]);
});

test("read-only analysis covers any concentrated deposit; only signing needs the rebalance position manager", () => {
  const legacy = decisionRefForDeposit({ depositId: LEGACY, walletAddress: WALLET, widenPct: 2 });
  assert.ok(legacy);
  assert.equal(decisionActionTarget(legacy), null);
  const current = decisionRefForDeposit({ depositId: DEPOSIT, walletAddress: WALLET, widenPct: 2 });
  assert.deepEqual(decisionActionTarget(current!), { chainId: 8453, walletAddress: WALLET, tokenId: "7203233" });
  assert.equal(decisionRefForDeposit({ depositId: "not-a-deposit", walletAddress: WALLET, widenPct: 2 }), null);
});

test("every badge of a wallet's chain comes from one shared request", () => {
  const options = getDecisionBadgesQueryOptions({ chainId: 8453, walletAddress: WALLET });
  assert.deepEqual(options.queryKey, ["rebalance-decision", 8453, WALLET, "badges"]);
  assert.equal(buildDecisionBadgesPath({ chainId: 8453, walletAddress: WALLET }), `/api/rebalance/decision/badges?walletAddress=${WALLET}&chainId=8453`);
  const rows = [{ depositId: LEGACY, badge: { kind: "in_range" as const, sigmaDay: null, covers: null }, live: { source: "cache" as const, ageSeconds: 1, blockNumber: "1", capturedAt: "x" } }];
  assert.equal(badgeFor(rows, LEGACY.toUpperCase().replace("0X", "0x"))?.depositId, LEGACY);
  assert.equal(badgeFor(rows, DEPOSIT), null);
});

test("decisions are refreshed with the rest of the overview", () => {
  const scope = queryKeys.overviewScope({ chainId: 8453, walletAddress: WALLET });
  assert.ok(scope.some((key) => JSON.stringify(key) === JSON.stringify(["rebalance-decision", 8453, WALLET])));
});

test("the cockpit opens when its deposit becomes out of range while mounted, and never closes on its own", () => {
  assert.equal(opensOnDefaultChange(false, true), true);
  assert.equal(opensOnDefaultChange(true, false), false);
  assert.equal(opensOnDefaultChange(true, true), false);
});
