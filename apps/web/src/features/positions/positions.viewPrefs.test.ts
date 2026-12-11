import assert from "node:assert/strict";
import test from "node:test";

import {
  POSITIONS_COLUMN_KEYS,
  buildPositionsViewPrefsStorageKey,
  createDefaultPositionsViewPreferences,
  parsePositionsViewPreferences,
} from "@/features/positions/positions.viewPrefs";

test("view preferences are stored per chain and wallet under a new key, so old deposits preferences are not read", () => {
  assert.equal(buildPositionsViewPrefsStorageKey(8453, "0xABC"), "cab:positions:viewPrefs:8453:0xabc");
  assert.notEqual(buildPositionsViewPrefsStorageKey(10, "0xabc"), buildPositionsViewPrefsStorageKey(8453, "0xabc"));
});

test("the column catalog follows FR-008 and unknown stored columns are dropped", () => {
  assert.deepEqual(POSITIONS_COLUMN_KEYS.slice(0, 4), ["position", "type", "pool", "status"]);
  assert.equal(POSITIONS_COLUMN_KEYS.length, 20);
  assert.deepEqual(parsePositionsViewPreferences(JSON.stringify({ density: "compact", hiddenColumns: ["rangeShare", "openedValue"] })), {
    density: "compact",
    hiddenColumns: ["rangeShare"],
  });
  assert.deepEqual(parsePositionsViewPreferences("not json"), createDefaultPositionsViewPreferences());
  assert.deepEqual(parsePositionsViewPreferences(null), createDefaultPositionsViewPreferences());
});
