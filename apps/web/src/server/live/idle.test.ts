import assert from "node:assert/strict";
import test from "node:test";

import { applyLiveIdleBalances } from "./idle";

const TOKEN = "0x00000000000000000000000000000000000000a1";
const CAPTURED = "2026-12-11T10:00:00.000Z";
// 30 free funds arrived first, then this pool's 100, then another pool's 100: the books hold 230.
const lot = (over: object = {}) => ({ tokenAddress: TOKEN, amountRaw: "100", aheadRaw: "30", walletBookedRaw: "230", valueUsd: "50", symbol: "A", decimals: 0, ...over });
const pool = (over: object = {}) => ({
  poolId: "8453:0xpool", currentResidualValueUsd: 50, coveredEndDayUtc: "2026-12-01", coverageStatus: "full", coverageReasonCodes: [] as string[],
  residualTokens: [{ tokenAddress: TOKEN, symbol: "A", amountFormatted: "100", valueUsd: 50 }],
  idleLots: [lot()], ...over,
});
const read = (balance: string | undefined, status = "ok") =>
  ({ status, ageSeconds: 0, snapshot: { capturedAt: CAPTURED, walletBalances: balance === undefined ? {} : { [TOKEN]: balance } } }) as never;

test("a live balance below the books spends the idle balance first in, first out", () => {
  // 230 booked, 160 held: 70 left the wallet, the 30 free first, then 40 of this pool.
  const [row] = applyLiveIdleBalances([pool()], read("160"));
  assert.deepEqual(row.residualTokens.map((token) => [token.amountFormatted, token.valueUsd]), [["60", 30]]);
  assert.equal(row.currentResidualValueUsd, 30);
  assert.equal(row.idleValueAsOf, CAPTURED);
  assert.deepEqual(row.coverageReasonCodes, ["live_idle_balance"]);

  // Only the 30 free funds left: nothing of the pool was spent.
  assert.equal(applyLiveIdleBalances([pool()], read("200"))[0].currentResidualValueUsd, 50);
  // More than the books hold: new arrivals are not this pool's.
  assert.equal(applyLiveIdleBalances([pool()], read("900"))[0].currentResidualValueUsd, 50);
  // Everything ahead and this lot left.
  assert.deepEqual(applyLiveIdleBalances([pool()], read("0"))[0].residualTokens, []);
});

test("a last-good balance spends it too, dated and flagged; no balance keeps the analyzed idle, dated", () => {
  const [stale] = applyLiveIdleBalances([pool()], read("160", "stale"));
  assert.equal(stale.currentResidualValueUsd, 30);
  assert.deepEqual(stale.coverageReasonCodes, ["live_idle_stale"]);
  assert.equal(stale.coverageStatus, "partial");

  for (const missing of [read(undefined), null]) {
    const [row] = applyLiveIdleBalances([pool()], missing as never);
    assert.equal(row.currentResidualValueUsd, 50);
    assert.equal(row.idleValueAsOf, "2026-12-01");
  }
});

test("rows stored before idle lots existed, or without idle, are left alone", () => {
  const legacy = { ...pool(), idleLots: undefined };
  assert.equal(applyLiveIdleBalances([legacy], read("0"))[0], legacy);
});
