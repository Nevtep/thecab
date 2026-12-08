import assert from "node:assert/strict";
import test, { mock } from "node:test";

import * as schema from "@/server/db/schema";

test("a token priced by either price history counts as previously priced", async () => {
  mock.module("@/server/db/client", {
    namedExports: {
      getDb: () => ({
        selectDistinct: () => ({
          from: (table: unknown) => ({
            where: async () => [{ tokenAddress: table === schema.engineV2PricePoints ? "0xBB" : "0xaa" }],
          }),
        }),
      }),
    },
  });
  const { readPreviouslyPricedTokens } = await import("@/server/providers/priced-tokens.repository");

  assert.deepEqual([...await readPreviouslyPricedTokens(8453, ["0xaa", "0xbb"])].sort(), ["0xaa", "0xbb"]);
});
