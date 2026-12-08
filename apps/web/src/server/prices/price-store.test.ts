import assert from "node:assert/strict";
import test, { mock } from "node:test";

import * as schema from "@/server/db/schema";

const writes: Array<{ values: Record<string, unknown>; onConflict: "update" | "ignore" }> = [];
let nearby: Array<Record<string, unknown>> = [];

mock.module("@/server/db/client", {
  namedExports: {
    getDb: () => ({
      insert: (table: unknown) => ({
        values: (values: Record<string, unknown>) => {
          assert.equal(table, schema.engineV2PricePoints);
          return {
            onConflictDoUpdate: async () => { writes.push({ values, onConflict: "update" }); },
            onConflictDoNothing: async () => { writes.push({ values, onConflict: "ignore" }); },
          };
        },
      }),
      select: () => ({ from: () => ({ where: async () => nearby }) }),
    }),
  },
});

const at = new Date("2026-01-01T12:00:00Z");

test("a missing price never overwrites a stored one", async () => {
  const { storePrice } = await import("./price-store");
  const base = { chainId: 8453, tokenAddress: "0xAA", pricedAt: at, resolution: "historical" as const };

  await storePrice({ ...base, priceUsd: null });
  await storePrice({ ...base, priceUsd: "2" });

  assert.deepEqual(writes.map((write) => [write.onConflict, write.values.status, write.values.tokenAddress]), [
    ["ignore", "unavailable", "0xaa"],
    ["update", "resolved", "0xaa"],
  ]);
});

test("a resolved price wins over a nearer recorded miss", async () => {
  const { findStoredPriceNear } = await import("./price-store");
  const row = (minutes: number, status: string, priceUsd: string | null) =>
    ({ id: `${minutes}`, pricedAt: new Date(at.getTime() + minutes * 60_000), status, priceUsd });
  const input = { chainId: 8453, tokenAddress: "0xaa", at, maxDistanceMs: 3_600_000 };

  nearby = [row(1, "unavailable", null), row(30, "resolved", "2")];
  assert.equal((await findStoredPriceNear(input))?.id, "30");

  nearby = [row(1, "unavailable", null)];
  assert.equal((await findStoredPriceNear(input))?.id, "1");
});
