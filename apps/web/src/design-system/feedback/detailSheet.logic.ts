/** Pure rules of the detail sheet, kept apart from the component so they are unit-tested. */

export type DetailSheetDirection = "previous" | "next";

/** The id next to `currentId` in `ids`, or null at either end (or when the current row is not in the list). */
export function getAdjacentId(ids: readonly string[], currentId: string | null, direction: DetailSheetDirection): string | null {
  if (currentId === null) return null;
  const index = ids.indexOf(currentId);
  if (index === -1) return null;
  const target = direction === "previous" ? index - 1 : index + 1;
  return ids[target] ?? null;
}

/** 1-based position of the row in the list, or null when it is not listed. */
export function getRowPosition(ids: readonly string[], currentId: string | null) {
  if (currentId === null) return null;
  const index = ids.indexOf(currentId);
  return index === -1 ? null : { position: index + 1, total: ids.length };
}

/**
 * Focus trap: where Tab goes next among `count` focusable elements, wrapping at both ends.
 * `activeIndex` is -1 when focus is outside the sheet's focusable elements; Tab then enters at the edge.
 */
export function nextFocusIndex(count: number, activeIndex: number, backwards: boolean): number {
  if (count <= 0) return -1;
  if (activeIndex < 0) return backwards ? count - 1 : 0;
  if (backwards) return activeIndex === 0 ? count - 1 : activeIndex - 1;
  return activeIndex === count - 1 ? 0 : activeIndex + 1;
}

const EDITABLE_TAGS = new Set(["INPUT", "TEXTAREA", "SELECT"]);

/** Arrow keys move between rows, except while the user edits text. */
export function isEditableTarget(target: { tagName?: string; isContentEditable?: boolean } | null) {
  if (!target) return false;
  return Boolean(target.isContentEditable) || EDITABLE_TAGS.has((target.tagName ?? "").toUpperCase());
}

/** The row direction an arrow key asks for, or null for any other key or an editable target. */
export function arrowDirection(key: string, target: { tagName?: string; isContentEditable?: boolean } | null): DetailSheetDirection | null {
  if (isEditableTarget(target)) return null;
  if (key === "ArrowLeft") return "previous";
  if (key === "ArrowRight") return "next";
  return null;
}
