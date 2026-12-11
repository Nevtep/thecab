import assert from "node:assert/strict";
import test from "node:test";

import { queryKeys } from "@/queries/keys";

import { buildWalletResultPath, placeholderWithinScope } from "./walletResult.queries";

test("the wallet result is refreshed with the rest of the overview, for every range", () => {
  const scope = queryKeys.overviewScope({ chainId: 8453, walletAddress: "0xabc" }).map((item) => JSON.stringify(item));
  const key = queryKeys.overviewWalletResult({ chainId: 8453, walletAddress: "0xabc", range: "90d" });
  assert.deepEqual(key, ["overview-wallet-result", 8453, "0xabc", "90d"]);
  assert.ok(scope.includes(JSON.stringify(key.slice(0, 3))));
  // The existing overview entries stay in the scope.
  assert.ok(scope.includes(JSON.stringify(["overview-aero-break-even", 8453, "0xabc"])));
});

test("the wallet result path carries the chain, wallet and range", () => {
  assert.equal(
    buildWalletResultPath({ walletAddress: "0xabc", chainId: 8453, range: "full_history" }),
    "/api/wallet/overview/wallet-result?walletAddress=0xabc&chainId=8453&range=full_history",
  );
});

test("while a new range loads the previous result is kept, but never across wallets or chains", () => {
  const previous = { chainId: 8453 } as never;
  const query = (chainId: number, wallet: string, range: string) => ({ queryKey: ["overview-wallet-result", chainId, wallet, range] as const });
  const input = { walletAddress: "0xabc", chainId: 8453, range: "90d" as const };
  assert.equal(placeholderWithinScope(input)(previous, query(8453, "0xabc", "30d")), previous);
  assert.equal(placeholderWithinScope(input)(previous, query(8453, "0xdef", "30d")), undefined);
  assert.equal(placeholderWithinScope(input)(previous, query(10, "0xabc", "30d")), undefined);
  assert.equal(placeholderWithinScope(input)(previous, undefined), undefined);
});
