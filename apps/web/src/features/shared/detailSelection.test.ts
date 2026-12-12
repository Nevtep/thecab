import assert from "node:assert/strict";
import test from "node:test";

import { readDetailParam, resolveDetailHistoryAction, withDetailParam } from "@/features/shared/detailSelection";

test("opening from no selection pushes history", () => {
  assert.equal(resolveDetailHistoryAction({ previousId: null, nextId: "r1", openedByPush: false }), "push");
});

test("switching rows replaces history", () => {
  assert.equal(resolveDetailHistoryAction({ previousId: "r1", nextId: "r2", openedByPush: true }), "replace");
});

test("closing goes back only when the sheet was opened by a push", () => {
  assert.equal(resolveDetailHistoryAction({ previousId: "r1", nextId: null, openedByPush: true }), "back");
  assert.equal(resolveDetailHistoryAction({ previousId: "r1", nextId: null, openedByPush: false }), "replace-clear");
});

test("an unchanged selection does nothing", () => {
  assert.equal(resolveDetailHistoryAction({ previousId: "r1", nextId: "r1", openedByPush: true }), "none");
  assert.equal(resolveDetailHistoryAction({ previousId: null, nextId: null, openedByPush: false }), "none");
});

test("readDetailParam treats blank as no selection", () => {
  assert.equal(readDetailParam(new URLSearchParams("selected=abc"), "selected"), "abc");
  assert.equal(readDetailParam(new URLSearchParams("selected="), "selected"), null);
  assert.equal(readDetailParam(new URLSearchParams(""), "selected"), null);
});

test("withDetailParam keeps other parameters and does not mutate the input", () => {
  const original = new URLSearchParams("page=2&selected=a");
  assert.equal(withDetailParam(original, "selected", "b").toString(), "page=2&selected=b");
  assert.equal(withDetailParam(original, "selected", null).toString(), "page=2");
  assert.equal(original.toString(), "page=2&selected=a");
});
