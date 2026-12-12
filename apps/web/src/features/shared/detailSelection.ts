/**
 * How opening, switching and closing a row detail touch the browser history, so the Back button closes the sheet.
 * The selection itself stays in each screen's own URL parameter (validated by that screen's parser).
 */

export type DetailHistoryAction = "none" | "push" | "replace" | "back" | "replace-clear";

/**
 * - open from nothing: push (Back returns to the list without a selection)
 * - switch between rows: replace (prev/next never piles up history)
 * - close: go back when this sheet was opened by a push of ours, otherwise replace with the selection cleared
 */
export function resolveDetailHistoryAction(input: {
  previousId: string | null;
  nextId: string | null;
  openedByPush: boolean;
}): DetailHistoryAction {
  const { previousId, nextId, openedByPush } = input;
  if (previousId === nextId) return "none";
  if (previousId === null && nextId !== null) return "push";
  if (nextId === null) return openedByPush ? "back" : "replace-clear";
  return "replace";
}

/** Reads one selection parameter; blank means no selection. */
export function readDetailParam(params: URLSearchParams, key: string): string | null {
  const value = params.get(key);
  return value && value.trim() ? value : null;
}

/** Sets or removes one selection parameter and keeps every other parameter. */
export function withDetailParam(params: URLSearchParams, key: string, value: string | null): URLSearchParams {
  const next = new URLSearchParams(params.toString());
  if (value) next.set(key, value);
  else next.delete(key);
  return next;
}
