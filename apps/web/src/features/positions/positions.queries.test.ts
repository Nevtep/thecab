import assert from "node:assert/strict";
import test from "node:test";

import { buildPositionDetailApiPath, buildPositionsApiPath } from "@/features/positions/positions.queries";
import { createDefaultPositionsUrlState } from "@/features/positions/positions.urlState";
import { queryKeys } from "@/queries/keys";

const WALLET = "0xabc";

test("positions query keys carry the chain and the wallet", () => {
  const filters = { kind: "all" };
  assert.deepEqual(queryKeys.positions({ chainId: 8453, walletAddress: WALLET, filters }), ["positions", 8453, WALLET, JSON.stringify(filters)]);
  assert.deepEqual(queryKeys.positionDetail({ chainId: 8453, walletAddress: WALLET, positionKey: "strategy:8453:x" }), ["position", 8453, WALLET, "strategy:8453:x"]);
});

test("refresh and post-analysis reload cover the positions list, its detail and the kind-specific sections", () => {
  const scope = queryKeys.overviewScope({ chainId: 8453, walletAddress: WALLET }).map((key) => JSON.stringify(key));
  for (const key of [["positions", 8453, WALLET], ["position", 8453, WALLET], ["deposit", 8453], ["strategy", 8453]]) {
    assert.ok(scope.includes(JSON.stringify(key)), JSON.stringify(key));
  }
  // The existing scope stays as it was.
  assert.ok(scope.includes(JSON.stringify(["overview", 8453, WALLET])));
  assert.ok(scope.includes(JSON.stringify(["rebalance-decision", 8453, WALLET])));
});

test("API paths carry the chain and encode the position key", () => {
  assert.equal(buildPositionsApiPath({ chainId: 8453, state: createDefaultPositionsUrlState() }).startsWith("/api/positions?chainId=8453&kind=all&status=open"), true);
  assert.equal(buildPositionDetailApiPath({ chainId: 8453, positionKey: "deposit:8453:0xpm:1" }), "/api/positions/deposit%3A8453%3A0xpm%3A1?chainId=8453");
});
