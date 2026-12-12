"use client";

import type { KeyboardEvent, MouseEvent } from "react";
import { flexRender, type Row, type RowData } from "@tanstack/react-table";

import { DataTableCell, resolveDataTableAlignment } from "@/design-system/data-display/DataTableCell.component";

import styles from "@/design-system/data-display/DataTable.module.css";

const INTERACTIVE = "a, button, input, select, textarea, [role='button'], [role='link']";

/** A click or key on a link or button inside the row belongs to that control, not to the row. */
function startsOnInteractiveChild(event: { target: EventTarget; currentTarget: EventTarget }) {
  const target = event.target as HTMLElement | null;
  if (!target || target === event.currentTarget || typeof target.closest !== "function") return false;
  return Boolean(target.closest(INTERACTIVE));
}

export function DataTableRow<TData extends RowData>({
  row,
  selectable,
  selected,
  onSelect,
}: {
  row: Row<TData>;
  selectable: boolean;
  selected: boolean;
  onSelect?: (rowId: string) => void;
}) {
  function handleSelect() {
    if (!selectable || !onSelect) {
      return;
    }

    onSelect(row.id);
  }

  function handleClick(event: MouseEvent<HTMLTableRowElement>) {
    if (startsOnInteractiveChild(event)) return;
    handleSelect();
  }

  function handleKeyDown(event: KeyboardEvent<HTMLTableRowElement>) {
    if (!selectable || !onSelect || startsOnInteractiveChild(event)) {
      return;
    }

    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      handleSelect();
    }
  }

  const rowClassName = [
    styles.bodyRow,
    selectable ? styles.bodyRowSelectable : "",
    selected ? styles.bodyRowSelected : "",
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <tr
      className={rowClassName}
      onClick={selectable ? handleClick : undefined}
      onKeyDown={selectable ? handleKeyDown : undefined}
      tabIndex={selectable ? 0 : undefined}
      aria-selected={selected || undefined}
      aria-current={selected ? "true" : undefined}
      data-row-id={row.id}
    >
      {row.getVisibleCells().map((cell) => (
        <DataTableCell
          key={cell.id}
          align={resolveDataTableAlignment(cell.column.columnDef.meta)}
          className={cell.column.columnDef.meta?.cellClassName}
        >
          {flexRender(cell.column.columnDef.cell, cell.getContext())}
        </DataTableCell>
      ))}
    </tr>
  );
}