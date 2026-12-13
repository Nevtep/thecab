import type { GovernanceUrlState } from "@/features/governance/governance.types";

/**
 * The Governance detail sheet shows a reward, event, epoch or metric. A "lock" selection scopes the page instead
 * (it filters the rewards), so it never opens the sheet. The sheet id is "<kind>:<id>"; ids may hold colons, kinds never do.
 */
const SHEET_KINDS = new Set(["event", "reward", "epoch", "metric"]);

type Selection = Pick<GovernanceUrlState, "selectedKind" | "selectedGovernanceId">;

export function sheetSelectionId(state: Selection): string | null {
  if (!state.selectedGovernanceId || !state.selectedKind || !SHEET_KINDS.has(state.selectedKind)) return null;
  return `${state.selectedKind}:${state.selectedGovernanceId}`;
}

export function withSheetSelection<T extends Selection>(state: T, sheetId: string | null): T {
  if (!sheetId) return { ...state, selectedKind: null, selectedGovernanceId: null };
  const separator = sheetId.indexOf(":");
  const kind = sheetId.slice(0, separator);
  const id = sheetId.slice(separator + 1);
  if (separator <= 0 || !id || !SHEET_KINDS.has(kind)) return { ...state, selectedKind: null, selectedGovernanceId: null };
  return { ...state, selectedKind: kind as Selection["selectedKind"], selectedGovernanceId: id };
}
