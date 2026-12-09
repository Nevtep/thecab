import assert from "node:assert/strict";
import test, { mock } from "node:test";

const KNOWN = "0x4200000000000000000000000000000000000006";
const NEVER_PRICED = "0x0000000000000000000000000000000000000d01";
const NEW_AERO = "0x3f5bf3edac59d650d8fdf9657a71f2f904a3a4ee";

test("a token that had a price before is never remembered as having none", async () => {
  const flags = new Set<string>();
  const requested: string[][] = [];

  mock.module("@/server/providers/provider-cache.repository", {
    namedExports: {
      readProviderCachedResponse: async (input: { endpoint: string; cacheKey: string }) =>
        input.endpoint.endsWith("/not-found") && flags.has(input.cacheKey) ? { notFound: true } : null,
      insertProviderCachedResponse: async (input: { endpoint: string; cacheKey: string }) => {
        if (input.endpoint.endsWith("/not-found")) flags.add(input.cacheKey);
      },
    },
  });
  mock.module("@/server/prices/price-store", {
    namedExports: {
      readPricedTokenAddresses: async (_chainId: number, addresses: string[]) =>
        new Set(addresses.filter((address) => address === KNOWN)),
    },
  });
  mock.module("@/server/cache/redis", { namedExports: { getRedisClient: () => null } });
  mock.module("@/server/env", { namedExports: { getEnv: () => ({ ALCHEMY_API_KEY: "test" }) } });
  mock.method(globalThis, "fetch", async (_url: string, init: { body: string }) => {
    const addresses = (JSON.parse(init.body).addresses as Array<{ address: string }>).map((item) => item.address);
    requested.push(addresses);
    return new Response(JSON.stringify({ data: addresses.map((address) => ({ address, prices: [] })) }));
  });

  // A flag left behind by an earlier empty answer must not hide a token that has a price history.
  flags.add(`8453:${KNOWN}:price-not-found`);
  const { getCurrentTokenPricesByAddress } = await import("@/server/providers/alchemy/prices");
  await getCurrentTokenPricesByAddress(8453, [KNOWN, NEVER_PRICED]);

  assert.deepEqual(requested.map((batch) => [...batch].sort()), [[NEVER_PRICED, KNOWN].sort()]);
  assert.equal(flags.has(`8453:${NEVER_PRICED}:price-not-found`), true);

  flags.delete(`8453:${KNOWN}:price-not-found`);
  await getCurrentTokenPricesByAddress(8453, [KNOWN]);
  assert.equal(flags.has(`8453:${KNOWN}:price-not-found`), false);

  // The protocol's own AERO always trades: one empty answer must not hide it for a day,
  // even with no price of its own stored yet, nor may a flag already cached.
  flags.add(`8453:${NEW_AERO}:price-not-found`);
  requested.length = 0;
  await getCurrentTokenPricesByAddress(8453, [NEW_AERO]);
  assert.deepEqual(requested, [[NEW_AERO]]);

  flags.delete(`8453:${NEW_AERO}:price-not-found`);
  await getCurrentTokenPricesByAddress(8453, [NEW_AERO, NEVER_PRICED]);
  assert.equal(flags.has(`8453:${NEW_AERO}:price-not-found`), false);
});
