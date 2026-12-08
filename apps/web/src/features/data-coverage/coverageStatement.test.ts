import assert from "node:assert/strict";
import test from "node:test";

import { coverageStatement } from "@/features/data-coverage/coverageStatement";

test("a limited figure states its level and why", () => {
  assert.deepEqual(coverageStatement("partial", "Partial", ["Migration link unresolved", "Missing price", "Missing price"]), {
    tone: "warning",
    text: "Partial: Migration link unresolved; Missing price",
  });
  assert.deepEqual(coverageStatement("unavailable", "Unavailable", ["No stored price"]), { tone: "danger", text: "Unavailable: No stored price" });
});

test("a level without reasons stands alone", () => {
  assert.deepEqual(coverageStatement("full", "Full", []), { tone: "success", text: "Full" });
  assert.deepEqual(coverageStatement("share_level", "Share level", []), { tone: "info", text: "Share level" });
  assert.deepEqual(coverageStatement("unknown", "Unknown", []), { tone: "neutral", text: "Unknown" });
});
