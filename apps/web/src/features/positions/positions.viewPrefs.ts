"use client";

import { useCallback, useEffect, useMemo, useState } from "react";

export type PositionsTableDensity = "comfortable" | "compact";

/** Spec 019 FR-008: one column catalog for both kinds, in this order. */
export const POSITIONS_COLUMN_KEYS = [
  "position",
  "type",
  "pool",
  "status",
  "opened",
  "closed",
  "netCapital",
  "value",
  "rangeShare",
  "statusBadge",
  "rewards",
  "impermanentLoss",
  "differenceVsHolding",
  "realizedPnl",
  "unrealizedPnl",
  "totalReturn",
  "estimatedApr",
  "aeroBreakEven",
  "coverage",
  "confidence",
] as const;

export type PositionsTableColumnKey = (typeof POSITIONS_COLUMN_KEYS)[number];

export const POSITIONS_DEFAULT_HIDDEN_COLUMNS: PositionsTableColumnKey[] = [
  "closed",
  "realizedPnl",
  "unrealizedPnl",
  "confidence",
];

export type PositionsViewPreferences = {
  density: PositionsTableDensity;
  hiddenColumns: PositionsTableColumnKey[];
};

/** A new key: the old deposits preferences are not migrated, because the catalog changed (FR-008). */
const STORAGE_KEY_PREFIX = "cab:positions:viewPrefs";

/** Columns the user can hide or show; the position label always stays, so every row keeps its identity. */
export const POSITIONS_TOGGLEABLE_COLUMN_KEYS = POSITIONS_COLUMN_KEYS.filter(
  (key): key is Exclude<PositionsTableColumnKey, "position"> => key !== "position",
);

export function withColumnHidden(prefs: PositionsViewPreferences, column: PositionsTableColumnKey, hidden: boolean): PositionsViewPreferences {
  if (column === "position") return prefs;
  const without = prefs.hiddenColumns.filter((c) => c !== column);
  return { ...prefs, hiddenColumns: hidden ? [...without, column] : without };
}

export function buildPositionsViewPrefsStorageKey(chainId: number, walletAddress: string) {
  return `${STORAGE_KEY_PREFIX}:${chainId}:${walletAddress.toLowerCase()}`;
}

export function createDefaultPositionsViewPreferences(): PositionsViewPreferences {
  return {
    density: "comfortable",
    hiddenColumns: [...POSITIONS_DEFAULT_HIDDEN_COLUMNS],
  };
}

const createDefaultPreferences = createDefaultPositionsViewPreferences;

function isValidColumn(value: string): value is PositionsTableColumnKey {
  return (POSITIONS_COLUMN_KEYS as readonly string[]).includes(value);
}

export function parsePositionsViewPreferences(raw: string | null): PositionsViewPreferences {
  if (!raw) return createDefaultPreferences();
  try {
    const parsed = JSON.parse(raw) as Partial<PositionsViewPreferences>;
    const density: PositionsTableDensity = parsed?.density === "compact" ? "compact" : "comfortable";
    const hiddenColumns = Array.isArray(parsed?.hiddenColumns)
      ? parsed.hiddenColumns.filter((value): value is PositionsTableColumnKey =>
          typeof value === "string" && isValidColumn(value),
        )
      : createDefaultPreferences().hiddenColumns;
    return { density, hiddenColumns };
  } catch {
    return createDefaultPreferences();
  }
}

export function usePositionsViewPreferences(input: { chainId: number; walletAddress: string | null }) {
  const storageKey = useMemo(() => {
    if (!input.walletAddress) return null;
    return buildPositionsViewPrefsStorageKey(input.chainId, input.walletAddress);
  }, [input.chainId, input.walletAddress]);

  const [preferences, setPreferences] = useState<PositionsViewPreferences>(createDefaultPreferences);

  useEffect(() => {
    if (!storageKey) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setPreferences(createDefaultPreferences());
      return;
    }
    if (typeof window === "undefined") return;
    setPreferences(parsePositionsViewPreferences(window.localStorage.getItem(storageKey)));
  }, [storageKey]);

  const persist = useCallback(
    (next: PositionsViewPreferences) => {
      if (typeof window === "undefined" || !storageKey) return;
      try {
        window.localStorage.setItem(storageKey, JSON.stringify(next));
      } catch {
        // Ignore quota/serialization errors — view prefs are non-essential.
      }
    },
    [storageKey],
  );

  const setDensity = useCallback(
    (density: PositionsTableDensity) => {
      setPreferences((prev) => {
        const next = { ...prev, density };
        persist(next);
        return next;
      });
    },
    [persist],
  );

  const toggleColumn = useCallback(
    (column: PositionsTableColumnKey, hidden: boolean) => {
      setPreferences((prev) => {
        const next = withColumnHidden(prev, column, hidden);
        persist(next);
        return next;
      });
    },
    [persist],
  );

  const resetPreferences = useCallback(() => {
    const defaults = createDefaultPreferences();
    setPreferences(defaults);
    persist(defaults);
  }, [persist]);

  return {
    preferences,
    setDensity,
    toggleColumn,
    resetPreferences,
  };
}
