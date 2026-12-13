import assert from "node:assert/strict";
import test from "node:test";

import { sheetSelectionId, withSheetSelection } from "@/features/governance/governance.sheetSelection";

test("a reward, event, epoch or metric selection opens the sheet with a kind-prefixed id", () => {
  assert.equal(sheetSelectionId({ selectedKind: "reward", selectedGovernanceId: "r1" }), "reward:r1");
  assert.equal(sheetSelectionId({ selectedKind: "epoch", selectedGovernanceId: "2026-W10" }), "epoch:2026-W10");
});

test("a lock selection scopes the page and never opens the sheet", () => {
  assert.equal(sheetSelectionId({ selectedKind: "lock", selectedGovernanceId: "base:8453:7" }), null);
  assert.equal(sheetSelectionId({ selectedKind: null, selectedGovernanceId: "x" }), null);
  assert.equal(sheetSelectionId({ selectedKind: "reward", selectedGovernanceId: null }), null);
});

test("withSheetSelection splits at the first colon so ids may contain colons", () => {
  const next = withSheetSelection({ selectedKind: null, selectedGovernanceId: null, page: 2 }, "reward:base:8453:abc");
  assert.deepEqual(next, { selectedKind: "reward", selectedGovernanceId: "base:8453:abc", page: 2 });
});

test("withSheetSelection clears the selection for null or a malformed id and keeps other state", () => {
  const state = { selectedKind: "reward" as const, selectedGovernanceId: "r1", page: 3 };
  assert.deepEqual(withSheetSelection(state, null), { selectedKind: null, selectedGovernanceId: null, page: 3 });
  assert.deepEqual(withSheetSelection(state, "nokind"), { selectedKind: null, selectedGovernanceId: null, page: 3 });
  assert.deepEqual(withSheetSelection(state, "lock:abc"), { selectedKind: null, selectedGovernanceId: null, page: 3 });
});
