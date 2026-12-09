"use client";

import { useTranslation } from "react-i18next";

import {
  CabCard,
  CabCoverageBadge,
  CabEyebrow,
  CabSectionHeader,
  CabText,
  CabTokenIcon,
  CabValueWithStatus,
} from "@/design-system";
import { cabColors } from "@/design-system/tokens";
import type { OverviewViewModel } from "@/features/overview/overview.types";
import { splitLockRows } from "@/features/overview/protocolPositions.utils";
import { formatDateTime, formatNumber, formatUsdValue } from "@/i18n/formatters";

import styles from "./LockedAeroSection.module.css";

export function LockedAeroSection({ protocolPositions }: { protocolPositions: OverviewViewModel["protocolPositions"] }) {
  const { t, i18n } = useTranslation(["overview", "coverage"]);
  const locale = i18n.language;
  const { locks } = splitLockRows(protocolPositions.rows);

  if (locks.length === 0) return null;

  const unavailable = t("states.unavailableValue");
  // A total that leaves a lock out would understate it.
  const totalUsd = locks.every((row) => row.valueUsd !== null) ? locks.reduce((sum, row) => sum + (row.valueUsd ?? 0), 0) : null;

  return (
    <CabCard density="spacious">
      <div className={styles.root}>
        <div className={styles.header}>
          <CabSectionHeader title={t("lockedAero.title")} subtitle={t("lockedAero.subtitle")} />
          <CabText variant="label">{formatUsdValue(totalUsd, locale, unavailable)}</CabText>
        </div>

        {locks.map((row) => {
          const terms = [
            row.metadata.lockDelegated ? t("lockedAero.delegated") : null,
            row.metadata.lockPermanent ? t("lockedAero.perpetual") : null,
            !row.metadata.lockPermanent && row.metadata.lockEndAt
              ? t("protocolPositions.lockEndAt", { value: formatDateTime(row.metadata.lockEndAt, locale) })
              : null,
          ].filter(Boolean).join(" · ");

          return (
            <div key={row.positionKey} className={styles.row}>
              <div className={styles.cell}>
                <CabText variant="label">{row.governanceLabel ?? row.label}</CabText>
                <CabText variant="caption" fontSize={11} color={cabColors.text.secondary}>
                  {row.tokenId ? t("protocolPositions.accordionTokenId", { value: row.tokenId }) : null}
                </CabText>
              </div>
              <div className={styles.cell}>
                <CabEyebrow>{t("lockedAero.amount")}</CabEyebrow>
                <div className={styles.amount}>
                  <CabTokenIcon chainId={row.chainId} tokenAddress={row.primaryTokenAddress} symbol="AERO" size="sm" decorative />
                  <CabText variant="label">
                    {row.primaryTokenAmount === null ? unavailable : formatNumber(row.primaryTokenAmount, locale, { maximumFractionDigits: 2 })}
                  </CabText>
                </div>
              </div>
              <div className={styles.cell}>
                <CabEyebrow>{t("lockedAero.terms")}</CabEyebrow>
                <CabText variant="label">{terms || unavailable}</CabText>
              </div>
              <div className={styles.cell}>
                <CabEyebrow>{t("protocolPositions.columns.value")}</CabEyebrow>
                <CabValueWithStatus
                  value={row.valueUsd}
                  locale={locale}
                  statusLabel={t(`protocolPositions.valueStatus.${row.valueStatus}`)}
                  tone={row.valueUsd === null ? "unavailable" : row.valueStatus === "estimated" ? "estimated" : row.coverageStatus === "partial" ? "partial" : "current"}
                  fallbackLabel={unavailable}
                />
              </div>
              <div
                className={styles.cell}
                title={row.coverageReasonCodes.map((code) => t(`coverage:reasons.${code}`)).join(" · ") || undefined}
              >
                <CabCoverageBadge state={row.coverageStatus} label={t(`protocolPositions.coverageStatus.${row.coverageStatus}`)} />
                <CabText variant="caption" fontSize={11} color={cabColors.text.secondary}>
                  {`${t("protocolPositions.columns.updated")}: ${row.valueUpdatedAt ? formatDateTime(row.valueUpdatedAt, locale) : unavailable}`}
                </CabText>
              </div>
            </div>
          );
        })}
      </div>
    </CabCard>
  );
}
