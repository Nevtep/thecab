"use client";

import { useMemo, useState } from "react";
import type { ColumnDef } from "@tanstack/react-table";

import { platformName } from "@/server/protocols/platform";

import {
  CabBadge,
  CabButton,
  CabCard,
  CabKeyValueList,
  CabStack,
  CabText,
  DataTable,
  DataTableEmptyState,
  DataTableStackedCell,
  DataTableStatusCell,
  DataTableValueCell,
  cabColors,
} from "@/design-system";
import { filterLockRegister, LOCK_REGISTER_FILTERS, type LockRegisterFilter } from "@/features/governance/governance.lockRegister";
import type { GovernanceViewModel } from "@/features/governance/governance.types";

import styles from "@/features/governance/GovernanceWorkspace.module.css";

type Props = {
  locks: GovernanceViewModel["locks"];
  selectedLockId: string | null;
  labels: {
    title: string;
    empty: string;
    primary: string;
    kind: string;
    status: string;
    lockId: string;
    platform: string;
    managedTokenId: string;
    delegated: string;
    perpetual: string;
    createdAt: string;
    expiresAt: string;
    lockedAero: string;
    veAero: string;
    coverage: string;
    confidence: string;
    lifecycle: string;
    noLifecycle: string;
    getKind: (value: string) => string;
    getStatus: (value: string) => string;
    getCoverage: (value: string) => string;
    getConfidence: (value: string) => string;
    getEvent: (value: string) => string;
    amountDelta: (value: string) => string;
    durationDelta: (days: number) => string;
    unavailable: string;
    formatDateTime: (value: string | null) => string;
    formatAmount: (value: string | null) => string;
    formatUsd: (value: string | null) => string;
    relay: string;
    inRelay: string;
    lastActivity: string;
    rewardsClaimed: string;
    claims: (count: number) => string;
    remaining: (days: number) => string;
    selected: string;
    noMatches: string;
    getFilter: (value: LockRegisterFilter) => string;
  };
  onSelectLock: (lockId: string) => void;
};

function toneForCoverage(coverage: string) {
  if (coverage === "full") return "success" as const;
  if (coverage === "partial") return "warning" as const;
  if (coverage === "excluded" || coverage === "unsupported") return "danger" as const;
  return "neutral" as const;
}

function lockIdentity(lockPanel: GovernanceViewModel["locks"]["rows"][number]) {
  return lockPanel.lockExposureId ?? lockPanel.lockId ?? null;
}

/** History of the selected lock, apart from the register. */
export function GovernanceLockLifecycle({ locks, selectedLockId, labels }: Omit<Props, "onSelectLock">) {
  const lockPanel = locks.rows.find((row) => lockIdentity(row) === selectedLockId);
  if (!lockPanel) return null;
  return (
    <CabCard density="compact">
      <CabStack gap="$2">
        <CabText variant="label">{labels.lifecycle} · {lockPanel.lockId ?? labels.unavailable}</CabText>
        {lockPanel.lifecycle.length === 0 ? (
          <CabText variant="caption" color={cabColors.text.muted}>{labels.noLifecycle}</CabText>
        ) : (
          <CabStack className={styles.lockLifecycle}>
            {lockPanel.lifecycle.map((item) => (
              <CabStack key={item.eventId} row alignItems="center" justifyContent="space-between" gap="$3">
                <CabStack gap="$1" minWidth={0}>
                  <CabText variant="label" fontSize={12}>{labels.getEvent(item.eventType)}</CabText>
                  <CabText variant="caption" fontSize={11} color={cabColors.text.secondary}>
                    {[
                      labels.formatDateTime(item.occurredAt),
                      item.amountDelta && Number(item.amountDelta) !== 0 ? labels.amountDelta(labels.formatAmount(item.amountDelta)) : null,
                      item.durationDeltaDays && /created|extended|relocked/.test(item.eventType) ? labels.durationDelta(item.durationDeltaDays) : null,
                    ].filter(Boolean).join(" · ")}
                  </CabText>
                  {item.txHash ? (
                    <CabText variant="mono" fontSize={11} color={cabColors.text.muted}>
                      {item.txHash.slice(0, 10)}…{item.txHash.slice(-6)}
                    </CabText>
                  ) : null}
                </CabStack>
                <CabBadge tone={toneForCoverage(item.coverageState)} size="sm">
                  {labels.getCoverage(item.coverageState)}
                </CabBadge>
              </CabStack>
            ))}
          </CabStack>
        )}
      </CabStack>
    </CabCard>
  );
}

type LockRow = Props["locks"]["rows"][number];

const veAeroOf = (lock: LockRow, labels: Props["labels"]) => lock.delegated ? labels.delegated : labels.formatAmount(lock.veAeroExposure);

const expiryOf = (lock: LockRow, labels: Props["labels"]) => lock.permanent ? labels.perpetual : labels.formatDateTime(lock.expiresAt);

function relayState(lock: LockRow, labels: Props["labels"]) {
  if (lock.managedTokenId) return `#${lock.managedTokenId}`;
  return lock.relayAddresses?.length ? labels.inRelay : "—";
}

function rewardsOf(lock: LockRow, labels: Props["labels"]) {
  return lock.rewardsClaimedCount ? labels.formatUsd(lock.rewardsClaimedUsd ?? null) : "—";
}

export function GovernanceLockPanel({ locks, selectedLockId, labels, onSelectLock }: Props) {
  const [filter, setFilter] = useState<LockRegisterFilter>("all");
  const rows = filterLockRegister(locks.rows, filter);
  const columns = useMemo<Array<ColumnDef<LockRow, unknown>>>(() => [
    {
      id: "lockId",
      header: labels.lockId,
      cell: ({ row }) => (
        <DataTableStackedCell
          title={row.original.lockId ?? labels.unavailable}
          subtitle={[
            platformName(row.original.lockExposureId),
            lockIdentity(row.original) === locks.primaryLockId ? labels.primary : null,
          ].filter(Boolean).join(" · ")}
        />
      ),
    },
    { id: "kind", header: labels.kind, cell: ({ row }) => <CabText variant="caption">{labels.getKind(row.original.lockKind)}</CabText> },
    { id: "status", header: labels.status, cell: ({ row }) => <CabText variant="caption">{labels.getStatus(row.original.status)}</CabText> },
    { id: "relay", header: labels.relay, cell: ({ row }) => <CabText variant="mono" fontSize={11}>{relayState(row.original, labels)}</CabText> },
    {
      id: "lockedAero",
      header: labels.lockedAero,
      meta: { numeric: true },
      cell: ({ row }) => (
        <DataTableValueCell
          primary={labels.formatAmount(row.original.lockedAeroAmount)}
          secondary={labels.formatUsd(row.original.lockedAeroValueUsd)}
        />
      ),
    },
    { id: "veAero", header: labels.veAero, meta: { numeric: true }, cell: ({ row }) => <DataTableValueCell primary={veAeroOf(row.original, labels)} /> },
    { id: "expiresAt", header: labels.expiresAt, cell: ({ row }) => <CabText variant="caption">{expiryOf(row.original, labels)}</CabText> },
    { id: "lastActivity", header: labels.lastActivity, cell: ({ row }) => <CabText variant="caption">{labels.formatDateTime(row.original.lastActivityAt ?? null)}</CabText> },
    {
      id: "rewards",
      header: labels.rewardsClaimed,
      meta: { numeric: true },
      cell: ({ row }) => (
        <DataTableValueCell primary={rewardsOf(row.original, labels)} secondary={labels.claims(row.original.rewardsClaimedCount ?? 0)} />
      ),
    },
    {
      id: "coverage",
      header: labels.coverage,
      cell: ({ row }) => (
        <DataTableStatusCell label={labels.getCoverage(row.original.coverageState)} tone={toneForCoverage(row.original.coverageState)} />
      ),
    },
  ], [labels, locks.primaryLockId]);

  return (
    <DataTable
      columns={columns}
      data={rows}
      rowKey={(row) => lockIdentity(row) ?? `unidentified:${locks.rows.indexOf(row)}`}
      selectedRowId={selectedLockId}
      onRowSelect={(rowId) => {
        if (!rowId.startsWith("unidentified:")) onSelectLock(rowId);
      }}
      emptyState={<DataTableEmptyState title={labels.title} description={locks.rows.length === 0 ? labels.empty : labels.noMatches} />}
      toolbar={
        <CabStack row alignItems="center" justifyContent="space-between" flexWrap="wrap" gap="$2" padding="$3">
          <CabText variant="label">{labels.title}</CabText>
          <CabStack row flexWrap="wrap" gap="$1">
            {LOCK_REGISTER_FILTERS.map((value) => (
              <CabButton key={value} tone={value === filter ? "technical" : "ghost"} controlSize="sm" onPress={() => setFilter(value)}>
                <CabText variant="caption">{labels.getFilter(value)}</CabText>
              </CabButton>
            ))}
          </CabStack>
        </CabStack>
      }
    />
  );
}

/** The lock the page is about: identity chips and its own figures. */
export function GovernanceSelectedLockHeader({ locks, selectedLockId, labels }: Omit<Props, "onSelectLock">) {
  const lock = locks.rows.find((row) => lockIdentity(row) === selectedLockId);
  if (!lock) return null;
  const days = lock.remainingDays;
  const items = [
    { key: "lockedAero", label: labels.lockedAero, value: `${labels.formatAmount(lock.lockedAeroAmount)} (${labels.formatUsd(lock.lockedAeroValueUsd)})`, valueVariant: "mono" as const },
    { key: "veAero", label: labels.veAero, value: veAeroOf(lock, labels), valueVariant: "mono" as const },
    {
      key: "expiresAt",
      label: labels.expiresAt,
      value: [expiryOf(lock, labels), typeof days === "number" ? labels.remaining(days) : null].filter(Boolean).join(" · "),
      valueVariant: "mono" as const,
    },
    { key: "rewards", label: labels.rewardsClaimed, value: `${rewardsOf(lock, labels)} · ${labels.claims(lock.rewardsClaimedCount ?? 0)}`, valueVariant: "mono" as const },
    { key: "lastActivity", label: labels.lastActivity, value: labels.formatDateTime(lock.lastActivityAt ?? null), valueVariant: "mono" as const },
    { key: "createdAt", label: labels.createdAt, value: labels.formatDateTime(lock.createdAt), valueVariant: "mono" as const },
  ];
  return (
    <CabCard density="compact">
      <CabStack gap="$3">
        <CabStack row alignItems="center" flexWrap="wrap" gap="$2">
          <CabText variant="label">{labels.selected} · {lock.lockId ?? labels.unavailable}</CabText>
          <CabBadge tone="info" size="sm">{labels.getStatus(lock.status)}</CabBadge>
          <CabBadge tone="neutral" size="sm">{labels.getKind(lock.lockKind)}</CabBadge>
          {lock.managedTokenId ? <CabBadge tone="neutral" size="sm">{labels.managedTokenId} #{lock.managedTokenId}</CabBadge> : null}
          <CabBadge tone={toneForCoverage(lock.coverageState)} size="sm">{labels.coverage}: {labels.getCoverage(lock.coverageState)}</CabBadge>
          <CabBadge tone="neutral" size="sm">{labels.confidence}: {labels.getConfidence(lock.confidence)}</CabBadge>
        </CabStack>
        <CabKeyValueList items={items} />
      </CabStack>
    </CabCard>
  );
}
