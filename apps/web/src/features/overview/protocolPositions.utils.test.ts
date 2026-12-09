import assert from "node:assert/strict";
import test from "node:test";

import { splitLockRows } from "./protocolPositions.utils";

test("locks are kept apart from the positions", () => {
  const rows = [{ family: "manual_deposit", id: 1 }, { family: "governance_lock", id: 2 }, { family: "staked_lp", id: 3 }] as const;
  const { positions, locks } = splitLockRows([...rows]);

  assert.deepEqual(positions.map((row) => row.id), [1, 3]);
  assert.deepEqual(locks.map((row) => row.id), [2]);
});
