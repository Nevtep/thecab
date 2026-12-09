import assert from "node:assert/strict";
import test from "node:test";

import { describeActivitySummary } from "@/features/activity/activity.mappers";
import { observedWeekDate } from "@/features/governance/governance.labels";
import { readableEventDetail } from "@/features/overview/portfolio-evolution/portfolioEvolution.utils";

test("an activity summary is split into an action to translate and a token symbol", () => {
  assert.deepEqual(
    describeActivitySummary("governance:0x8335...2913", { chainId: 8453, tokenAddress: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913" }),
    { action: "governance", asset: "USDC" },
  );
  assert.deepEqual(
    describeActivitySummary("transfer:0x7ea5...83a8", { chainId: 8453, tokenAddress: "0x7ea5000000000000000000000000000000083a80" }),
    { action: "transfer", asset: "0x7ea5...83a8" },
  );
  assert.equal(describeActivitySummary("Posición retirada", { chainId: 8453, tokenAddress: null }), null);
});

test("internal event codes are not shown as event detail", () => {
  for (const code of ["manual_gauge_reward_claim", "cash_out_token_transfer", "swap"]) {
    assert.equal(readableEventDetail(code), null);
  }
  assert.equal(readableEventDetail("Fee claim"), "Fee claim");
  assert.equal(readableEventDetail(null), null);
});

test("an observed governance week yields its date in either stored form", () => {
  assert.equal(observedWeekDate("Observed week 2026-10-22"), "2026-10-22");
  assert.equal(observedWeekDate("observed:2026-10-22"), "2026-10-22");
  assert.equal(observedWeekDate("Epoch 12"), null);
});
