import assert from "node:assert/strict";
import test, { mock } from "node:test";

const NEW_AERO = "0x3f5bf3edac59d650d8fdf9657a71f2f904a3a4ee";

mock.module("@/server/db/client", { namedExports: { getDb: () => assert.fail("no database in this test") } });
mock.module("@/server/prices/price-store", {
  namedExports: {
    // Without storedOnly the store answers for the new AERO with the legacy AERO price.
    readPrices: async (input: { storedOnly?: boolean }) =>
      input.storedOnly ? [] : [{ tokenAddress: NEW_AERO, priceUsd: "0.36", pricedAt: new Date(0) }],
    storePrice: async () => undefined,
  },
});

test("the legacy AERO price never stands in as the latest price of the new AERO", async () => {
  const { readLatestOverviewPricePoints } = await import("@/server/overview/overview.repository");

  assert.deepEqual(await readLatestOverviewPricePoints({ chainId: 8453, tokenAddresses: [NEW_AERO] }), []);
});
