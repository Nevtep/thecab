export const ANALYSIS_RUN_ABANDONED_AFTER_MS = 2 * 60 * 60 * 1000;

export function isAbandonedAnalysisRun(run: { status: string; updatedAt: Date }, now: Date) {
  return (run.status === "queued" || run.status === "running")
    && now.getTime() - run.updatedAt.getTime() > ANALYSIS_RUN_ABANDONED_AFTER_MS;
}

export function shouldEnforceCompletedRunDailyGate(nodeEnv: string | undefined = process.env.NODE_ENV ?? "development") {
  return nodeEnv === "production";
}

export function shouldReuseCompletedSameDayRun(input: {
  sameDayRunStatus: string | null | undefined;
  requestedMode?: "full_history" | "incremental";
  nodeEnv?: string;
}) {
  return input.requestedMode !== "incremental"
    && input.sameDayRunStatus === "complete"
    && shouldEnforceCompletedRunDailyGate(input.nodeEnv);
}

export function shouldSupersedeCompletedSameDayRunForDevelopment(input: {
  sameDayRunStatus: string | null | undefined;
  requestedMode?: "full_history" | "incremental";
  nodeEnv?: string;
}) {
  return input.requestedMode !== "incremental"
    && input.sameDayRunStatus === "complete"
    && !shouldEnforceCompletedRunDailyGate(input.nodeEnv);
}