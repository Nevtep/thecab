import assert from "node:assert/strict";
import test, { mock } from "node:test";
import { pathToFileURL } from "node:url";

type FailureHook = (input: { payload: unknown; error: unknown; task: string }) => Promise<void>;

const hooks: FailureHook[] = [];
const finalized: Array<Record<string, unknown>> = [];
const statuses = new Map([["running", "running"], ["queued", "queued"], ["done", "complete"], ["stopped", "cancelled"]]);

// The tasks load the CommonJS build of the SDK, so the mock must target that resolved file.
mock.module(pathToFileURL(require.resolve("@trigger.dev/sdk/v3")).href, {
  namedExports: {
    tasks: { onFailure: (_name: string, hook: FailureHook) => hooks.push(hook) },
  },
});
mock.module("@/server/analysis/analysis-run.repository", {
  namedExports: {
    admitAnalysisRun: async () => null,
    getAnalysisRunById: async (id: string) => (statuses.has(id) ? { id, status: statuses.get(id) } : null),
    finalizeAnalysisRun: async (input: Record<string, unknown>) => finalized.push(input),
  },
});

test("a stage that fails for good marks its active analysis run as failed", async () => {
  await import("@/server/trigger/tasks/pipeline-task");
  assert.equal(hooks.length, 1);
  const fail = (payload: unknown) =>
    hooks[0]!({ payload, error: new TypeError("fetch failed"), task: "engine-v2-collect-decoded-history-page" });

  for (const analysisRunId of ["running", "queued", "done", "stopped", "missing"]) {
    await fail({ analysisRunId });
  }
  await fail(null);

  assert.deepEqual(finalized, ["running", "queued"].map((runId) => ({
    runId,
    status: "failed",
    coverage: "partial",
    coverageReasonsJson: ["engineV2TaskFailed", "engine-v2-collect-decoded-history-page"],
    lastError: "fetch failed",
  })));
});
