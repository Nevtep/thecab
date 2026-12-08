/** Observed weeks are stored as "observed:YYYY-MM-DD" ids and "Observed week YYYY-MM-DD" labels. */
export function observedWeekDate(value: string) {
  return /^(?:observed:|Observed week )(\d{4}-\d{2}-\d{2})$/.exec(value)?.[1] ?? null;
}
