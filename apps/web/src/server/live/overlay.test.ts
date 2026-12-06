import assert from "node:assert/strict";
import test from "node:test";

import { applyLiveDepositValues } from "./overlay";

const row = (over: Record<string, unknown>) =>
  ({
    tokenId: "1",
    status: "active",
    currentValueUsd: 100,
    unrealizedPnlUsd: 10,
    totalReturnUsd: 12,
    isInRange: true,
    coverageReasonCodes: [],
    ...over,
  }) as never;

const snapshot = (positions: unknown[]) => ({ positions }) as never;
const live = (tokenId: string, principalUsd: number | null, over: Record<string, unknown> = {}) => ({
  tokenId,
  closed: false,
  inRange: false,
  valuation: { principalUsd },
  ...over,
});

test("overlays value and range for matching tokenId", () => {
  const [out] = applyLiveDepositValues([row({})], snapshot([live("1", 130)]));
  assert.equal(out.currentValueUsd, 130);
  assert.equal(out.unrealizedPnlUsd, 40);
  assert.equal(out.totalReturnUsd, 42);
  assert.equal(out.isInRange, false);
  assert.deepEqual(out.coverageReasonCodes, ["live_current_value"]);
});

test("leaves rows untouched when price is missing, closed, or no tokenId match", () => {
  const rows = [row({ tokenId: "1" }), row({ tokenId: "2", status: "closed" }), row({ tokenId: "3" }), row({ tokenId: null })];
  const out = applyLiveDepositValues(rows, snapshot([live("1", null), live("2", 5), live("9", 5)]));
  assert.deepEqual(out, rows);
});
