"use client";

import { useEffect, useId, useRef, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent as ReactMouseEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";

import { arrowDirection, nextFocusIndex } from "@/design-system/feedback/detailSheet.logic";

import styles from "@/design-system/feedback/CabDetailSheet.module.css";

export type CabDetailSheetLabels = {
  close: string;
  previous: string;
  next: string;
  /** Spoken and shown as "3 / 25". */
  position?: (position: number, total: number) => string;
};

export type CabDetailSheetProps = {
  open: boolean;
  onClose: () => void;
  title: ReactNode;
  subtitle?: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
  labels: CabDetailSheetLabels;
  /** Omit a handler when there is no row on that side; the button is then disabled. */
  onPrevious?: () => void;
  onNext?: () => void;
  /** Show the prev/next controls (a sheet without a row list hides them). */
  showRowNavigation?: boolean;
  position?: { position: number; total: number } | null;
  /** `data-row-id` of the selected row; focus returns to it on close, falling back to the element focused on open. */
  rowId?: string | null;
};

const FOCUSABLE = [
  "a[href]",
  "button:not([disabled])",
  "input:not([disabled])",
  "select:not([disabled])",
  "textarea:not([disabled])",
  "[tabindex]:not([tabindex='-1'])",
].join(",");

function focusableWithin(root: HTMLElement) {
  return Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE)).filter((element) => element.offsetParent !== null || element === document.activeElement);
}

/**
 * A dialog opened from inside the sheet (for example the manual-signing rebalance panel, which renders where its
 * button is). While one is open the sheet must not close, switch rows or trap focus away from it.
 */
function findNestedDialog(panel: HTMLElement | null) {
  return panel?.querySelector<HTMLElement>("[role='dialog']") ?? null;
}

/**
 * Right-side sheet (full screen on phones) that shows the detail of one table row without moving the list:
 * a modal dialog with a focus trap, Esc / backdrop close, locked page scroll, and prev/next row controls
 * (also on the Left/Right arrow keys while the user is not typing).
 */
export function CabDetailSheet({
  open,
  onClose,
  title,
  subtitle,
  children,
  footer,
  labels,
  onPrevious,
  onNext,
  showRowNavigation = true,
  position = null,
  rowId = null,
}: CabDetailSheetProps) {
  const titleId = useId();
  const subtitleId = useId();
  const panelRef = useRef<HTMLDivElement | null>(null);
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const openerRef = useRef<HTMLElement | null>(null);
  const rowIdRef = useRef<string | null>(rowId);
  const onCloseRef = useRef(onClose);

  useEffect(() => {
    rowIdRef.current = rowId;
    onCloseRef.current = onClose;
  });

  // Open: remember the opener, lock the page scroll, move focus in. Close: unlock and return focus to the row.
  useEffect(() => {
    if (!open) return undefined;
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    openerRef.current = opener;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    panelRef.current?.focus();

    return () => {
      document.body.style.overflow = previousOverflow;
      const id = rowIdRef.current;
      const row = id ? document.querySelector<HTMLElement>(`[data-row-id="${CSS.escape(id)}"]`) : null;
      const target = row ?? (openerRef.current?.isConnected ? openerRef.current : null);
      target?.focus();
    };
  }, [open]);

  // A new row replaces the content: restart at the top and keep focus inside the dialog.
  useEffect(() => {
    if (!open) return;
    if (bodyRef.current) bodyRef.current.scrollTop = 0;
    const panel = panelRef.current;
    if (panel && !panel.contains(document.activeElement)) panel.focus();
  }, [open, rowId]);

  // Esc closes from anywhere while the sheet is open.
  useEffect(() => {
    if (!open) return undefined;
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      if (findNestedDialog(panelRef.current)) return;
      event.preventDefault();
      onCloseRef.current();
    }
    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, [open]);

  if (!open || typeof document === "undefined") return null;

  function handlePanelKeyDown(event: ReactKeyboardEvent<HTMLDivElement>) {
    if (event.key === "Tab") {
      const panel = panelRef.current;
      if (!panel) return;
      const trapRoot = findNestedDialog(panel) ?? panel;
      const items = focusableWithin(trapRoot);
      if (items.length === 0) {
        event.preventDefault();
        trapRoot.focus();
        return;
      }
      const activeIndex = items.indexOf(document.activeElement as HTMLElement);
      const targetIndex = nextFocusIndex(items.length, activeIndex, event.shiftKey);
      // Only intercept at the edges (or when focus is on the panel itself); the browser handles the middle.
      const atEdge = activeIndex < 0 || (event.shiftKey ? activeIndex === 0 : activeIndex === items.length - 1);
      if (atEdge) {
        event.preventDefault();
        items[targetIndex]?.focus();
      }
      return;
    }
    if (!showRowNavigation || findNestedDialog(panelRef.current)) return;
    const direction = arrowDirection(event.key, event.target as HTMLElement | null);
    if (!direction) return;
    const handler = direction === "previous" ? onPrevious : onNext;
    if (!handler) return;
    event.preventDefault();
    handler();
  }

  function handleBackdropClick(event: ReactMouseEvent<HTMLDivElement>) {
    if (event.target === event.currentTarget && !findNestedDialog(panelRef.current)) onClose();
  }

  const positionText = position ? (labels.position ? labels.position(position.position, position.total) : `${position.position} / ${position.total}`) : null;

  return createPortal(
    <div className={styles.backdrop} onMouseDown={handleBackdropClick} data-cab-detail-sheet-backdrop="">
      <div
        ref={panelRef}
        className={styles.panel}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={subtitle ? subtitleId : undefined}
        tabIndex={-1}
        onKeyDown={handlePanelKeyDown}
      >
        <header className={styles.header}>
          <div className={styles.heading}>
            <h2 id={titleId} className={styles.title}>{title}</h2>
            {subtitle ? <div id={subtitleId}>{subtitle}</div> : null}
          </div>
          <div className={styles.controls}>
            {showRowNavigation ? (
              <>
                <button type="button" className={styles.iconButton} onClick={onPrevious} disabled={!onPrevious} aria-label={labels.previous} title={labels.previous}>
                  <span aria-hidden="true">‹</span>
                </button>
                {positionText ? <span className={styles.position} aria-live="polite">{positionText}</span> : null}
                <button type="button" className={styles.iconButton} onClick={onNext} disabled={!onNext} aria-label={labels.next} title={labels.next}>
                  <span aria-hidden="true">›</span>
                </button>
              </>
            ) : null}
            <button type="button" className={styles.iconButton} onClick={onClose} aria-label={labels.close} title={labels.close}>
              <span aria-hidden="true">×</span>
            </button>
          </div>
        </header>
        <div ref={bodyRef} className={styles.body}>{children}</div>
        {footer ? <footer className={styles.footer}>{footer}</footer> : null}
      </div>
    </div>,
    document.body,
  );
}
