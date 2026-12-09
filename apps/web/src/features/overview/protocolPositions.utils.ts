/** Locked AERO is not a position in a pool, so Overview shows it in its own section. */
export function splitLockRows<T extends { family: string }>(rows: T[]) {
  return {
    positions: rows.filter((row) => row.family !== "governance_lock"),
    locks: rows.filter((row) => row.family === "governance_lock"),
  };
}
