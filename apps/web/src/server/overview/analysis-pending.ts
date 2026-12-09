import type { OverviewCoverageReasonCode, OverviewResponse } from "./overview.types";

/** History is pending only until an analysis has finished once. */
export function pendingAnalysisReasons(
  analysis: Partial<Pick<NonNullable<OverviewResponse["analysis"]>, "lastSuccessfulRunAt">> | null | undefined,
): OverviewCoverageReasonCode[] {
  return analysis?.lastSuccessfulRunAt ? [] : ["analysisPending"];
}
