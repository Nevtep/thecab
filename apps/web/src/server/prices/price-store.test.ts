import assert from "node:assert/strict";
import test, { mock } from "node:test";

import * as schema from "@/server/db/schema";

const writes: Array<{ values: Record<string, unknown>; onlyOverMissing: boolean }> = [];
let nearby: Array<Record<string, unknown>> = [];

mock.module("@/server/db/client", {
  namedExports: {
    getDb: () => ({
      insert: (table: unknown) => ({
        values: (values: Record<string, unknown>) => {
          assert.equal(table, schema.engineV2PricePoints);
          return {
            onConflictDoUpdate: async (config: { setWhere?: unknown }) => {
              writes.push({ values, onlyOverMissing: config.setWhere !== undefined });
            },
          };
        },
      }),
      select: () => ({ from: () => ({ where: () => Object.assign(Promise.resolve(nearby), { orderBy: async () => nearby }) }) }),
    }),
  },
});

const at = new Date("2026-01-01T12:00:00Z");

test("a missing price never overwrites a stored one", async () => {
  const { storePrice } = await import("./price-store");
  const base = { chainId: 8453, tokenAddress: "0xAA", pricedAt: at, resolution: "historical" as const };

  await storePrice({ ...base, priceUsd: null });
  await storePrice({ ...base, priceUsd: "2" });

  assert.deepEqual(writes.map((write) => [write.onlyOverMissing, write.values.status, write.values.tokenAddress]), [
    [true, "unavailable", "0xaa"],
    [false, "resolved", "0xaa"],
  ]);
});

test("a resolved price wins over a nearer recorded miss", async () => {
  const { findStoredPriceNear } = await import("./price-store");
  const row = (minutes: number, status: string, priceUsd: string | null, resolution = "historical") =>
    ({ resolution, id: `${minutes}`, pricedAt: new Date(at.getTime() + minutes * 60_000), status, priceUsd });
  const input = { chainId: 8453, tokenAddress: "0xaa", at, maxDistanceMs: 3_600_000 };

  nearby = [row(1, "unavailable", null), row(30, "resolved", "2")];
  assert.equal((await findStoredPriceNear(input))?.id, "30");

  nearby = [row(1, "unavailable", null)];
  assert.equal((await findStoredPriceNear(input))?.id, "1");

  // A day without a daily price says nothing about the price at an hour.
  nearby = [row(1, "unavailable", null, "daily")];
  assert.equal(await findStoredPriceNear(input), null);
});

test("the new AERO takes the legacy AERO price until it has one of its own", async () => {
  const { withLegacyAeroHistory } = await import("./price-store");
  const legacy = "0x940181a94a35a4569e4529a3cdfb74e38fd98631";
  const next = "0x3f5bf3edac59d650d8fdf9657a71f2f904a3a4ee";
  const row = (tokenAddress: string, day: number, priceUsd: string) =>
    ({ tokenAddress, pricedAt: new Date(`2026-10-${day}T00:00:00Z`), priceUsd });

  const rows = withLegacyAeroHistory([row(next, 23, "0.78"), row(legacy, 22, "0.81"), row(legacy, 24, "0.73")], [next]);

  assert.deepEqual(rows.map((r) => [r.tokenAddress, r.pricedAt.getUTCDate(), r.priceUsd]), [
    [next, 22, "0.81"],
    [next, 23, "0.78"],
  ]);
});

test("accounting reads never value with the decision panel's hourly prices", async () => {
  const { readPrices, findStoredPriceNear } = await import("./price-store");
  const row = (minutes: number, resolution: string, priceUsd: string) =>
    ({ id: `${resolution}-${minutes}`, tokenAddress: "0xaa", resolution, pricedAt: new Date(at.getTime() + minutes * 60_000), status: "resolved", priceUsd });

  nearby = [row(-720, "daily", "1"), row(1, "hourly", "9")];
  const input = { chainId: 8453, tokenAddresses: ["0xaa"] };
  assert.deepEqual((await readPrices(input)).map((price) => price.id), ["daily--720"]);
  assert.equal((await findStoredPriceNear({ chainId: 8453, tokenAddress: "0xaa", at, maxDistanceMs: 86_400_000 }))?.id, "daily--720");
  // The decision panel asks for them by name.
  assert.deepEqual((await readPrices({ ...input, resolutions: ["hourly"] })).map((price) => price.id), ["hourly-1"]);
});
