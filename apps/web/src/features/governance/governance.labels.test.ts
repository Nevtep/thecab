import assert from "node:assert/strict";
import test from "node:test";

import { governanceRewardContextText, observedWeekDate } from "@/features/governance/governance.labels";

const epochText = (value: string) => {
  const date = observedWeekDate(value);
  return date ? `Semana observada ${date}` : value;
};

test("a reward's epoch context is shown through the translated week label, not the stored English text", () => {
  assert.equal(governanceRewardContextText({ kind: "epoch", label: "Observed week 2026-12-03" }, epochText), "Semana observada 2026-12-03");
  assert.equal(governanceRewardContextText({ kind: "epoch", label: "Epoch observed:2026-10-22" }, epochText), "Semana observada 2026-10-22");
});

test("a reward's pool context keeps the pool name and a generic context shows nothing", () => {
  assert.equal(governanceRewardContextText({ kind: "pool", label: "USDC / AERO Volatile" }, epochText), "USDC / AERO Volatile");
  assert.equal(governanceRewardContextText({ kind: "reward", label: "Governance reward" }, epochText), null);
  assert.equal(governanceRewardContextText({ kind: "unknown", label: "Governance reward" }, epochText), null);
});
