import assert from "node:assert/strict";
import test, { mock } from "node:test";
import { pathToFileURL } from "node:url";

type RegisteredTask = { id: string; run: (payload: unknown) => Promise<unknown> };

const registered: RegisteredTask[] = [];
const triggered: string[] = [];
const trigger = async (taskId: string) => {
  triggered.push(taskId);
  return { id: "handle", ok: true };
};

// The tasks load the CommonJS build of the SDK, so the mock must target that resolved file.
mock.module(pathToFileURL(require.resolve("@trigger.dev/sdk/v3")).href, {
  namedExports: {
    task: (config: RegisteredTask) => {
      registered.push(config);
      return config;
    },
    tasks: { trigger, triggerAndWait: trigger, onFailure: () => undefined },
    runs: {},
  },
});
mock.module("@/server/analysis/analysis-run.repository", {
  namedExports: {
    admitAnalysisRun: async (id: string) => ({ id, status: "cancelled" }),
    updateAnalysisRunProgress: async () => assert.fail("a cancelled run must not be updated"),
    finalizeAnalysisRun: async () => assert.fail("a cancelled run must not be finalized"),
    getAnalysisRunById: async () => assert.fail("a cancelled run must not be read again"),
  },
});

test("every engine v2 task stops without side effects when its run is cancelled", async () => {
  const { ENGINE_V2_TRIGGER_TASK_IDS } = await import("@/server/trigger/tasks/engine-v2-index.task");
  const engineTasks = registered.filter((item) => item.id.startsWith("engine-v2-"));

  assert.deepEqual(engineTasks.map((item) => item.id).sort(), [...ENGINE_V2_TRIGGER_TASK_IDS].sort());

  for (const engineTask of engineTasks) {
    const result = await engineTask.run({ analysisRunId: "00000000-0000-4000-8000-000000000009" });
    assert.deepEqual(result, { cancelled: true }, engineTask.id);
  }
  assert.deepEqual(triggered, []);
});
