"use client";

import {
  getCoreRowModel,
  getSortedRowModel,
  type ColumnDef,
  type OnChangeFn,
  type RowData,
  type SortingState,
  useReactTable,
} from "@tanstack/react-table";
import { useState, type ReactNode } from "react";

import { DataTableEmptyState } from "@/design-system/data-display/DataTableEmptyState.component";
import { DataTableHeader } from "@/design-system/data-display/DataTableHeader.component";
import { DataTableLoadingState } from "@/design-system/data-display/DataTableLoadingState.component";
import { DataTableRow } from "@/design-system/data-display/DataTableRow.component";
import type { DataTableCellAlignment } from "@/design-system/data-display/DataTableCell.component";
import { CabCard } from "@/design-system/primitives/CabCard";

import styles from "@/design-system/data-display/DataTable.module.css";

declare module "@tanstack/react-table" {
  /* eslint-disable @typescript-eslint/no-unused-vars */
  interface ColumnMeta<TData extends RowData, TValue> {
    align?: DataTableCellAlignment;
    numeric?: boolean;
    headerClassName?: string;
    cellClassName?: string;
  }
  /* eslint-enable @typescript-eslint/no-unused-vars */
}

export type DataTableProps<TData extends RowData> = {
  columns: Array<ColumnDef<TData, unknown>>;
  data: TData[];
  rowKey: (row: TData) => string;
  surface?: "card" | "embedded";
  selectedRowId?: string | null;
  onRowSelect?: (rowId: string) => void;
  sorting?: SortingState;
  onSortingChange?: OnChangeFn<SortingState>;
  loading?: boolean;
  loadingState?: ReactNode;
  emptyState?: ReactNode;
  toolbar?: ReactNode;
  stickyHeader?: boolean;
  /**
   * Row activation contract: when rows are selectable the whole row is clickable and keyboard-activatable
   * (Enter / Space), shows a selected state, and carries `data-row-id` so a detail sheet can return focus to it.
   */
  getRowCanSelect?: (row: TData) => boolean;
  /** Rows arrive already sorted (server-side sorting): headers only report the requested sort. */
  manualSorting?: boolean;
  density?: "comfortable" | "compact";
};

export function DataTable<TData extends RowData>({
  columns,
  data,
  rowKey,
  surface = "card",
  selectedRowId,
  onRowSelect,
  sorting,
  onSortingChange,
  loading = false,
  loadingState,
  emptyState,
  toolbar,
  stickyHeader = true,
  getRowCanSelect,
  manualSorting = false,
  density = "comfortable",
}: DataTableProps<TData>) {
  const [internalSorting, setInternalSorting] = useState<SortingState>([]);
  const resolvedSorting = sorting ?? internalSorting;
  const handleSortingChange = onSortingChange ?? setInternalSorting;

  // eslint-disable-next-line react-hooks/incompatible-library
  const table = useReactTable({
    data,
    columns,
    getCoreRowModel: getCoreRowModel(),
    getSortedRowModel: getSortedRowModel(),
    getRowId: (row) => rowKey(row),
    state: {
      sorting: resolvedSorting,
    },
    onSortingChange: handleSortingChange,
    manualSorting,
    // A server-sorted table always has one sort: a header click toggles its direction, never clears it.
    enableSortingRemoval: !manualSorting,
  });

  const rows = table.getRowModel().rows;
  const isEmpty = rows.length === 0;
  const resolvedLoadingState = loadingState ?? <DataTableLoadingState />;
  const resolvedEmptyState = emptyState ?? <DataTableEmptyState />;

  const tableContent = (
    <>
      {toolbar}
      {loading && isEmpty ? (
        resolvedLoadingState
      ) : isEmpty ? (
        resolvedEmptyState
      ) : (
        <div className={styles.tableShell}>
          <div className={styles.scrollArea}>
            <table className={[styles.table, density === "compact" ? styles.compactTable : ""].filter(Boolean).join(" ")}>
              <DataTableHeader table={table} stickyHeader={stickyHeader} />
              <tbody>
                {rows.map((row) => (
                  <DataTableRow
                    key={row.id}
                    row={row}
                    selected={selectedRowId === row.id}
                    selectable={getRowCanSelect ? getRowCanSelect(row.original) : Boolean(onRowSelect)}
                    onSelect={onRowSelect}
                  />
                ))}
              </tbody>
            </table>
          </div>
          {loading ? <div className={styles.loadingOverlay}>{resolvedLoadingState}</div> : null}
        </div>
      )}
    </>
  );

  if (surface === "embedded") {
    return <div className={styles.embeddedSurface}>{tableContent}</div>;
  }

  return (
    <CabCard density="compact" padding={0} gap={0}>
      {tableContent}
    </CabCard>
  );
}
