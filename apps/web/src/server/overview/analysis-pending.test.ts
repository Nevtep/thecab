import assert from "node:assert/strict";
import test from "node:test";

import { pendingAnalysisReasons } from "./analysis-pending";

test("history is announced as pending only while no analysis has finished", () => {
  assert.deepEqual(pendingAnalysisReasons({ lastSuccessfulRunAt: null }), ["analysisPending"]);
  assert.deepEqual(pendingAnalysisReasons(undefined), ["analysisPending"]);
  assert.deepEqual(pendingAnalysisReasons({ lastSuccessfulRunAt: "2026-12-08T00:00:00.000Z" }), []);
});
