"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef } from "react";
import { useTranslation } from "react-i18next";

import type { CabDetailSheetLabels } from "@/design-system/feedback/CabDetailSheet";
import { getAdjacentId, getRowPosition } from "@/design-system/feedback/detailSheet.logic";
import { resolveDetailHistoryAction } from "@/features/shared/detailSelection";

/** Translated chrome labels of the detail sheet, shared by every screen. */
export function useDetailSheetLabels(): CabDetailSheetLabels {
  const { t } = useTranslation("common");
  return useMemo(
    () => ({
      close: t("detailSheet.close"),
      previous: t("detailSheet.previous"),
      next: t("detailSheet.next"),
      position: (position: number, total: number) => t("detailSheet.position", { position, total }),
    }),
    [t],
  );
}

/**
 * Navigation of a detail sheet over the rows of a table: previous/next ids and position, plus URL navigation that
 * pushes history when the sheet opens (so Back closes it) and replaces it when switching rows.
 *
 * `selectedId` is the screen's selection read from the URL; `buildHref` builds the screen's URL for a selection.
 */
export function useDetailSheet(input: {
  rowIds: readonly string[];
  selectedId: string | null;
  buildHref: (id: string | null) => string;
}) {
  const router = useRouter();
  const { rowIds, selectedId, buildHref } = input;
  const openedByPush = useRef(false);

  // The sheet closed by itself (Back button, filter change): the next open starts a fresh history entry.
  useEffect(() => {
    if (selectedId === null) openedByPush.current = false;
  }, [selectedId]);

  const go = useCallback((nextId: string | null) => {
    const action = resolveDetailHistoryAction({ previousId: selectedId, nextId, openedByPush: openedByPush.current });
    const href = buildHref(nextId);
    if (action === "push") {
      openedByPush.current = true;
      router.push(href, { scroll: false });
    } else if (action === "replace" || action === "replace-clear") {
      router.replace(href, { scroll: false });
    } else if (action === "back") {
      openedByPush.current = false;
      router.back();
    }
  }, [buildHref, router, selectedId]);

  const previousId = getAdjacentId(rowIds, selectedId, "previous");
  const nextId = getAdjacentId(rowIds, selectedId, "next");

  return {
    open: go,
    close: useCallback(() => go(null), [go]),
    onPrevious: previousId ? () => go(previousId) : undefined,
    onNext: nextId ? () => go(nextId) : undefined,
    position: getRowPosition(rowIds, selectedId),
  };
}

/** What a screen needs from {@link useDetailSheet}: passed to its component. */
export type DetailSheetController = ReturnType<typeof useDetailSheet>;
