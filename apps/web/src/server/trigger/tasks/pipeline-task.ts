import { getAnalysisRunById } from "@/server/analysis/analysis-run.repository";
import { taskWarn, withTaskLogging } from "@/server/trigger/tasks/task-logging";

// Pipeline stages are triggered independently, so cancelling a Trigger.dev run does not stop later ones.
export async function withPipelineTask<T>(taskName: string, payload: unknown, run: () => Promise<T>) {
  return withTaskLogging(taskName, payload, async () => {
    const analysisRunId = (payload as { analysisRunId?: unknown } | null)?.analysisRunId;
    if (typeof analysisRunId === "string") {
      const analysisRun = await getAnalysisRunById(analysisRunId);
      if (analysisRun?.status === "cancelled") {
        taskWarn(taskName, "analysis run is cancelled; skipping stage", { analysisRunId });
        return { cancelled: true as const };
      }
    }

    return run();
  });
}
