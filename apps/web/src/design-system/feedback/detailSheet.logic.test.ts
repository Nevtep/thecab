import assert from "node:assert/strict";
import test from "node:test";

import { arrowDirection, getAdjacentId, getRowPosition, nextFocusIndex } from "@/design-system/feedback/detailSheet.logic";

const ids = ["a", "b", "c"];

test("getAdjacentId walks the list and stops at both ends", () => {
  assert.equal(getAdjacentId(ids, "b", "previous"), "a");
  assert.equal(getAdjacentId(ids, "b", "next"), "c");
  assert.equal(getAdjacentId(ids, "a", "previous"), null);
  assert.equal(getAdjacentId(ids, "c", "next"), null);
});

test("getAdjacentId returns null for a missing or unlisted row", () => {
  assert.equal(getAdjacentId(ids, null, "next"), null);
  assert.equal(getAdjacentId(ids, "zzz", "next"), null);
  assert.equal(getAdjacentId([], "a", "next"), null);
});

test("getRowPosition is 1-based and null when unlisted", () => {
  assert.deepEqual(getRowPosition(ids, "c"), { position: 3, total: 3 });
  assert.equal(getRowPosition(ids, "x"), null);
  assert.equal(getRowPosition(ids, null), null);
});

test("nextFocusIndex wraps at both ends and enters at the edge from outside", () => {
  assert.equal(nextFocusIndex(3, 2, false), 0);
  assert.equal(nextFocusIndex(3, 0, true), 2);
  assert.equal(nextFocusIndex(3, 1, false), 2);
  assert.equal(nextFocusIndex(3, 1, true), 0);
  assert.equal(nextFocusIndex(3, -1, false), 0);
  assert.equal(nextFocusIndex(3, -1, true), 2);
  assert.equal(nextFocusIndex(0, -1, false), -1);
});

test("arrowDirection maps Left/Right and ignores editable targets and other keys", () => {
  assert.equal(arrowDirection("ArrowLeft", { tagName: "DIV" }), "previous");
  assert.equal(arrowDirection("ArrowRight", { tagName: "BUTTON" }), "next");
  assert.equal(arrowDirection("ArrowRight", { tagName: "input" }), null);
  assert.equal(arrowDirection("ArrowLeft", { tagName: "DIV", isContentEditable: true }), null);
  assert.equal(arrowDirection("ArrowUp", { tagName: "DIV" }), null);
  assert.equal(arrowDirection("Enter", null), null);
});
