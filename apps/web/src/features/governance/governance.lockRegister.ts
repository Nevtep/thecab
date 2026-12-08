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
