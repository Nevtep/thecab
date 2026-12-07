import type { AnalysisStatus } from "./analysisStatus";

/** Default threshold: refresh on login when the last complete analysis is older than this. */
export const LOGIN_REFRESH_THRESHOLD_HOURS = 24;

/**
 * Decides whether a login should start an incremental analysis.
 * - never while a run is queued/running (idempotent, no duplicate runs);
 * - never for a wallet that has no completed analysis (a full analysis is a deliberate user action);
 * - only when the last complete analysis is older than the threshold.
 */
export function shouldStartLoginRefresh(input: {
  status: AnalysisStatus | null | undefined;
  lastSuccessfulRunAt: string | null | undefined;
  now?: Date;
  thresholdHours?: number;
}) {
  if (!input.status || input.status === "queued" || input.status === "running" || input.status === "not_analyzed") {
    return false;
  }
  if (!input.lastSuccessfulRunAt) return false;
  const completedAt = new Date(input.lastSuccessfulRunAt).getTime();
  if (Number.isNaN(completedAt)) return false;
  const thresholdMs = (input.thresholdHours ?? LOGIN_REFRESH_THRESHOLD_HOURS) * 60 * 60 * 1000;
  return (input.now ?? new Date()).getTime() - completedAt > thresholdMs;
}
