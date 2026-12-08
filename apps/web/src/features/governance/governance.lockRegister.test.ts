import assert from "node:assert/strict";
import test from "node:test";

import { filterLockRegister, shownLockId } from "@/features/governance/governance.lockRegister";

const row = (id: string, status: string, lockKind: string, coverageState = "full") => ({ id, status, lockKind, coverageState, managedTokenId: null });
const rows = [
  row("a", "active", "direct"),
  row("b", "expired", "direct"),
  row("c", "withdrawn", "deposited_managed"),
  row("d", "unknown", "unknown", "partial"),
];

test("register filters pick locks by status, kind and coverage", () => {
  const ids = (filter: Parameters<typeof filterLockRegister>[1]) => filterLockRegister(rows, filter).map((item) => item.id);

  assert.deepEqual(ids("all"), ["a", "b", "c", "d"]);
  assert.deepEqual(ids("active"), ["a"]);
  assert.deepEqual(ids("expired"), ["b"]);
  assert.deepEqual(ids("withdrawn"), ["c"]);
  assert.deepEqual(ids("managed"), ["c"]);
  assert.deepEqual(ids("direct"), ["a", "b"]);
  assert.deepEqual(ids("partial"), ["d"]);
});

test("the lock filter keeps its lock on screen while a reward or epoch is selected", () => {
  assert.equal(shownLockId({ lock: "b", selectedKind: "reward", selectedGovernanceId: "r1" }, "a"), "b");
  assert.equal(shownLockId({ lock: null, selectedKind: "lock", selectedGovernanceId: "c" }, "a"), "c");
  assert.equal(shownLockId({ lock: null, selectedKind: "epoch", selectedGovernanceId: "170" }, "a"), "a");
});
