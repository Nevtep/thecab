export const LOCK_REGISTER_FILTERS = ["all", "active", "expired", "withdrawn", "managed", "direct", "partial"] as const;

export type LockRegisterFilter = (typeof LOCK_REGISTER_FILTERS)[number];

type FilterableLock = { status: string; lockKind: string; coverageState: string; managedTokenId: string | null };

const MATCHES: Record<LockRegisterFilter, (lock: FilterableLock) => boolean> = {
  all: () => true,
  active: (lock) => lock.status === "active",
  expired: (lock) => lock.status === "expired",
  withdrawn: (lock) => lock.status === "withdrawn",
  managed: (lock) => lock.managedTokenId !== null || lock.lockKind === "deposited_managed" || lock.lockKind === "managed_or_relay",
  direct: (lock) => lock.lockKind === "direct",
  partial: (lock) => lock.coverageState !== "full" || lock.status === "partial" || lock.status === "unknown",
};

export function filterLockRegister<T extends FilterableLock>(locks: T[], filter: LockRegisterFilter): T[] {
  return locks.filter(MATCHES[filter]);
}

/** The lock the page is about: the one that filters it, else a selected lock, else the primary. */
export function shownLockId(
  state: { lock?: string | null; selectedKind?: string | null; selectedGovernanceId?: string | null },
  primaryLockId: string | null,
) {
  if (state.lock) return state.lock;
  return state.selectedKind === "lock" ? state.selectedGovernanceId ?? null : primaryLockId;
}
