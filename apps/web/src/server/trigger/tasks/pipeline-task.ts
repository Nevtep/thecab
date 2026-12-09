import { tasks } from "@trigger.dev/sdk/v3";

import { admitAnalysisRun, finalizeAnalysisRun, getAnalysisRunById } from "@/server/analysis/analysis-run.repository";
import { taskWarn, withTaskLogging } from "@/server/trigger/tasks/task-logging";

function readAnalysisRunId(payload: unknown) {
  const analysisRunId = (payload as { analysisRunId?: unknown } | null)?.analysisRunId;
  return typeof analysisRunId === "string" ? analysisRunId : null;
}

// Runs after the last retry. Nothing else would end the run, and an active run blocks a new one.
tasks.onFailure("fail-analysis-run", async ({ payload, error, task }) => {
  const runId = readAnalysisRunId(payload);
  if (!runId) return;

  const run = await getAnalysisRunById(runId);
  if (run?.status !== "queued" && run?.status !== "running") return;

  await finalizeAnalysisRun({
    runId,
    status: "failed",
    coverage: "partial",
    coverageReasonsJson: ["engineV2TaskFailed", task],
    lastError: error instanceof Error ? error.message : `${task} failed`,
  });
});

// Pipeline stages are triggered independently, so cancelling a Trigger.dev run does not stop later ones.
export async function withPipelineTask<T>(taskName: string, payload: unknown, run: () => Promise<T>) {
  return withTaskLogging(taskName, payload, async () => {
    const analysisRunId = readAnalysisRunId(payload);
    if (analysisRunId) {
      const analysisRun = await admitAnalysisRun(analysisRunId);
      if (analysisRun?.status === "cancelled") {
        taskWarn(taskName, "analysis run is cancelled; skipping stage", { analysisRunId });
        return { cancelled: true as const };
      }
    }

    return run();
  });
}
