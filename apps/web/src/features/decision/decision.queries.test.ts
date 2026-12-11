import assert from "node:assert/strict";
import test from "node:test";

import { queryKeys } from "@/queries/keys";

import { buildDecisionPath, decisionRefForDeposit, getDecisionQueryOptions } from "./decision.queries";

const WALLET = "0x00000000000000000000000000000000000000a1";
const DEPOSIT = "8453:0x4857db576ee0e45f10525ec59527bfd10beec60b:7203233";

test("a decision reads one deposit of one chain with the chosen widening distance", () => {
  const ref = decisionRefForDeposit({ depositId: DEPOSIT, walletAddress: WALLET.toUpperCase().replace("0X", "0x"), widenPct: 2 });
  assert.ok(ref);
  assert.equal(
    buildDecisionPath(ref),
    `/api/rebalance/decision?walletAddress=${WALLET}&chainId=8453&tokenId=7203233&depositId=${encodeURIComponent(DEPOSIT)}&widenPct=2`,
  );
  const options = getDecisionQueryOptions(ref);
  assert.deepEqual(options.queryKey, ["rebalance-decision", 8453, WALLET, "7203233", DEPOSIT, 2]);
});

test("only deposits of the rebalance position manager get a decision", () => {
  assert.equal(decisionRefForDeposit({ depositId: "8453:0x0000000000000000000000000000000000000001:7", walletAddress: WALLET, widenPct: 2 }), null);
  assert.equal(decisionRefForDeposit({ depositId: "not-a-deposit", walletAddress: WALLET, widenPct: 2 }), null);
});

test("decisions are refreshed with the rest of the overview", () => {
  const scope = queryKeys.overviewScope({ chainId: 8453, walletAddress: WALLET });
  assert.ok(scope.some((key) => JSON.stringify(key) === JSON.stringify(["rebalance-decision", 8453, WALLET])));
});
