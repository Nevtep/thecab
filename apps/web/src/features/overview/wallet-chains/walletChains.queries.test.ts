import assert from "node:assert/strict";
import test from "node:test";

import { queryKeys } from "@/queries/keys";

test("the overview invalidation scope includes the every-chain holdings of the wallet", () => {
  const scope = queryKeys.overviewScope({ chainId: 8453, walletAddress: "0xabc" });
  assert.ok(scope.some((key) => JSON.stringify(key) === JSON.stringify(queryKeys.walletChains({ walletAddress: "0xabc" }))));
});

test("holdings of a previous wallet are never shown as a placeholder for another one", async () => {
  const { getWalletChainsQueryOptions } = await import("./walletChains.queries");
  const options = getWalletChainsQueryOptions("0xabc");
  assert.deepEqual(options.queryKey, queryKeys.walletChains({ walletAddress: "0xabc" }));
  assert.equal("placeholderData" in options, false);
});
