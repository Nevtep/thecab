export type CoverageTone = "neutral" | "info" | "success" | "warning" | "danger";

const TONES: Record<string, CoverageTone> = {
  full: "success",
  share_level: "info",
  partial: "warning",
  unresolved: "danger",
  unavailable: "danger",
  unsupported: "danger",
  excluded: "danger",
};

/** "Partial: reason; reason" — the one way a screen states a limited figure. Labels arrive translated. */
export function coverageStatement(state: string, levelLabel: string, reasons: string[]) {
  const unique = [...new Set(reasons.filter(Boolean))];
  return {
    tone: TONES[state] ?? "neutral",
    text: unique.length > 0 ? `${levelLabel}: ${unique.join("; ")}` : levelLabel,
  };
}

/** What fits in a table cell; the full statement stays one hover away. */
export function firstReason(reasons: string[]) {
  const [first, ...rest] = [...new Set(reasons.filter(Boolean))];
  if (!first) return null;
  return rest.length > 0 ? `${first} (+${rest.length})` : first;
}
