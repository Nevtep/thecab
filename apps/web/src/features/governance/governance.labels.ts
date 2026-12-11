/**
 * Observed weeks are stored as "observed:YYYY-MM-DD" ids and "Observed week YYYY-MM-DD" labels;
 * a reward's context may also name it "Epoch observed:YYYY-MM-DD".
 */
export function observedWeekDate(value: string) {
  return /^(?:Epoch )?(?:observed:|Observed week )(\d{4}-\d{2}-\d{2})$/.exec(value)?.[1] ?? null;
}

/**
 * Text shown under a governance reward's date. The stored context label is English server text:
 * an epoch goes through the translated week label, a pool keeps its name, anything else shows nothing.
 */
export function governanceRewardContextText(
  context: { kind: string; label: string },
  epochText: (value: string) => string,
): string | null {
  if (context.kind === "epoch") return epochText(context.label);
  if (context.kind === "pool") return context.label;
  return null;
}
