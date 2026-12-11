"use client";

import { useTranslation } from "react-i18next";

import { CabCard, CabCoverageBadge, CabSectionHeader, CabText } from "@/design-system";
import { cabColors } from "@/design-system/tokens";
import { formatRelativeTime, formatUsdValue } from "@/i18n/formatters";
import type { WalletChainHoldings } from "@/server/live/multichain";

import styles from "./WalletChainsSection.module.css";
import { toWalletChainRows } from "./walletChains.utils";

/** Positions and locks on every chain Aero supports; a chain that does not answer stays listed as unavailable. */
export function WalletChainsSection({ holdings }: { holdings: WalletChainHoldings | undefined }) {
  const { t, i18n } = useTranslation(["overview", "coverage"]);
  const locale = i18n.language;
  if (!holdings) return null;

  const unavailable = t("states.unavailableValue");
  const rows = toWalletChainRows(holdings.chains);

  return (
    <CabCard density="spacious">
      <div className={styles.root}>
        <div className={styles.header}>
          <CabSectionHeader title={t("walletChains.title")} subtitle={t("walletChains.subtitle")} />
          <div className={styles.total}>
            <CabText variant="caption" color={cabColors.text.secondary}>{t("walletChains.total")}</CabText>
            <CabText variant="label">{formatUsdValue(holdings.totals.valueUsd, locale, unavailable)}</CabText>
            {holdings.totals.coverage === "partial" ? (
              <CabText variant="caption" fontSize={11} color={cabColors.text.secondary}>{t("walletChains.partialTotal")}</CabText>
            ) : null}
          </div>
        </div>

        {rows.map((row) => {
          const statusLabel = row.status === "stale" && row.capturedAt
            ? t("walletChains.chainStatus.stale", { age: formatRelativeTime(row.capturedAt, locale) })
            : t(`walletChains.chainStatus.${row.status}`);
          return (
            <div key={row.chainId} className={styles.chain}>
              <div className={styles.chainHeader}>
                <div className={styles.chainTitle}>
                  <CabText variant="label">{row.chainName}</CabText>
                  <span title={row.reasonCodes.map((code) => t(`coverage:reasons.${code}`, { defaultValue: code })).join(" · ") || undefined}>
                    <CabCoverageBadge state={row.coverage} label={statusLabel} />
                  </span>
                </div>
                <CabText variant="label">{formatUsdValue(row.valueUsd, locale, unavailable)}</CabText>
              </div>
              {row.status !== "unavailable" && row.items.length === 0 && row.coverage === "full" ? (
                <CabText variant="caption" color={cabColors.text.secondary}>{t("walletChains.empty")}</CabText>
              ) : null}
              {row.status !== "unavailable" && row.coverage !== "full" ? (
                <CabText variant="caption" fontSize={11} color={cabColors.text.secondary}>
                  {[t("walletChains.incomplete"), ...row.reasonCodes.map((code) => t(`coverage:reasons.${code}`, { defaultValue: code }))].join(" · ")}
                </CabText>
              ) : null}
              {row.items.map((item) => (
                <div key={item.key} className={styles.item}>
                  <CabText variant="caption">
                    {[
                      t(`walletChains.kind.${item.kind}`),
                      item.tokenId ? t("walletChains.tokenId", { value: item.tokenId }) : null,
                      item.custody ? t(`walletChains.custody.${item.custody}`) : null,
                    ].filter(Boolean).join(" · ")}
                  </CabText>
                  <CabText variant="caption">{formatUsdValue(item.valueUsd, locale, unavailable)}</CabText>
                </div>
              ))}
            </div>
          );
        })}
      </div>
    </CabCard>
  );
}
