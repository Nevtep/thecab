import assert from "node:assert/strict";
import test from "node:test";

import { readCapitalBreakEven } from "./capitalBreakEven.service";
import type { CashFlowRow } from "./wallet-result/wallet-result.calc";

const BASE = 8453;
const TOK = "0x1111111111111111111111111111111111111111";
const flow = (flowKind: string, valueUsd: number): CashFlowRow => ({ flowKind, valueUsd, occurredAt: new Date("2026-01-01T00:00:00Z"), coverageStatus: "full", reasonCodes: [] });
const asset = { symbol: "TOK", tokenAddress: TOK, balance: "2", priceUsd: 100, isHiddenByDefault: false };

test("the figure reads the stored cash flows from the first day to now and the shared live read", async () => {
  const seen: Array<{ startAt: Date; endAt: Date }> = [];
  const now = new Date("2026-12-11T12:00:00Z");
  const view = await readCapitalBreakEven(
    { chainId: BASE, walletAddress: "0xw", assets: [asset], rows: [] },
    {
      now: () => now,
      readCashFlows: async (input) => { seen.push({ startAt: input.startAt, endAt: input.endAt }); return [flow("cash_in", 1000), flow("cash_out", 400)]; },
      getLiveSnapshot: async () => null,
    },
  );
  assert.deepEqual(seen, [{ startAt: new Date(0), endAt: now }]);
  assert.equal(view.netCapitalUsd, 600);
  assert.equal(view.rows[0].breakEvenPriceUsd, 300);
  assert.equal(view.coverage.state, "partial", "no live read: the wallet value is not fully covered");
  assert.ok(view.coverage.reasonCodes.includes("capital_live_snapshot_unavailable"));
});

test("a failed read of the cash flows makes the figure unavailable, never a price", async () => {
  const view = await readCapitalBreakEven(
    { chainId: BASE, walletAddress: "0xw", assets: [asset], rows: [] },
    { readCashFlows: async () => { throw new Error("db down"); }, getLiveSnapshot: async () => null },
  );
  assert.equal(view.coverage.state, "unavailable");
  assert.deepEqual(view.coverage.reasonCodes, ["capital_net_capital_unavailable"]);
  assert.equal(view.rows.every((row) => row.breakEvenPriceUsd === null), true);
});

test("an incomplete wallet-token read reaches the figure's coverage", async () => {
  const view = await readCapitalBreakEven(
    { chainId: BASE, walletAddress: "0xw", assets: [asset], rows: [], walletTokensIncomplete: true },
    { readCashFlows: async () => [flow("cash_in", 1000)], getLiveSnapshot: async () => null },
  );
  assert.ok(view.coverage.reasonCodes.includes("capital_wallet_tokens_incomplete"));
});
