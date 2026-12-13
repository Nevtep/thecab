"use client";

import { Fragment } from "react";
import { useTranslation } from "react-i18next";

import { CabBadge, CabCard, CabStack, CabText } from "@/design-system";
import { cabColors } from "@/design-system/tokens";
import type { BalanceCheckResponse } from "@/server/overview/balanceCheck";

import { formatBalanceCheckAmount } from "./balanceCheck.utils";

type OverviewBalanceCheckProps = {
  check: BalanceCheckResponse | null;
};

// One grid for the header and every row, sized to its content so exact amounts never
// overlap; a narrow card scrolls it sideways instead.
const GRID = "minmax(64px, 1fr) repeat(3, max-content)";
const TONE = { match: "success", differs: "warning", unavailable: "neutral" } as const;

/**
 * Rebuilt idle balances against the chain, as the last analysis compared them.
 * A difference is shown as it is; the panel never suggests its cause.
 */
export function OverviewBalanceCheck({ check }: OverviewBalanceCheckProps) {
  const { t, i18n } = useTranslation("overview");
  if (!check) return null;
  // Exact: rounding could show a real difference as two equal amounts and a zero.
  const amount = (decimal: string | null, raw: string | null) => formatBalanceCheckAmount({ decimal, raw }, i18n.language, {
    unavailable: t("balanceCheck.unavailableAmount"),
    rawUnits: (value) => t("balanceCheck.rawUnits", { amount: value }),
  });
  const columnLabel = { letterSpacing: "0.12em", textTransform: "uppercase" } as const;
  const cell = { padding: "8px 0", whiteSpace: "nowrap", borderBottom: `1px solid ${cabColors.surface.border}` } as const;

  return (
    <CabCard density="default">
      <CabStack gap="$3">
        <CabStack gap="$1">
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
            <CabText variant="label" color={cabColors.text.primary} fontSize={15}>
              {t("balanceCheck.title")}
            </CabText>
            <CabBadge tone={TONE[check.status]} size="sm">{t(`balanceCheck.status.${check.status}`)}</CabBadge>
          </div>
          <CabText variant="caption" fontSize={13} color={cabColors.text.secondary}>
            {check.status === "unavailable" && check.block === null
              ? t("balanceCheck.failedDescription")
              : t("balanceCheck.description", {
                block: check.block,
                matchCount: check.matchCount,
                differsCount: check.differsCount,
                unavailableCount: check.unavailableCount,
              })}
          </CabText>
          {check.missingFeeCount > 0 ? (
            <CabText variant="caption" fontSize={13} color={cabColors.semantic.warning}>
              {t("balanceCheck.missingFeeDescription", { count: check.missingFeeCount })}
            </CabText>
          ) : null}
          {check.unconfirmedReceiptCount > 0 ? (
            <CabText variant="caption" fontSize={13} color={cabColors.semantic.warning}>
              {t("balanceCheck.unconfirmedDescription", { count: check.unconfirmedReceiptCount })}
            </CabText>
          ) : null}
        </CabStack>

        {check.tokens.length > 0 ? (
          <div style={{ overflowX: "auto" }}>
            <div style={{ display: "grid", gridTemplateColumns: GRID, columnGap: 16, alignItems: "center", width: "max-content", minWidth: "100%" }}>
              {(["asset", "rebuilt", "onChain", "difference"] as const).map((column) => (
                <div key={column} style={{ ...cell, paddingTop: 0 }}>
                  <CabText variant="mono" fontSize={10} color={cabColors.text.muted} style={columnLabel}>
                    {t(`balanceCheck.columns.${column}`)}
                  </CabText>
                </div>
              ))}
              {check.tokens.map((token) => (
                <Fragment key={token.tokenAddress}>
                  <div style={cell}>
                    <CabText variant="label" color={cabColors.text.primary} fontSize={14}>{token.tokenSymbol}</CabText>
                  </div>
                  <div style={cell}>
                    <CabText variant="caption" color={cabColors.text.secondary} fontSize={13}>{amount(token.rebuiltDecimal, token.rebuiltRaw)}</CabText>
                  </div>
                  <div style={cell}>
                    <CabText variant="caption" color={cabColors.text.secondary} fontSize={13}>{amount(token.onChainDecimal, token.onChainRaw)}</CabText>
                  </div>
                  <div style={cell}>
                    <CabText variant="caption" color={token.status === "differs" ? cabColors.semantic.warning : cabColors.text.muted} fontSize={13}>
                      {token.status === "differs"
                        ? amount(token.differenceDecimal, token.differenceRaw)
                        : t(token.status === "rebuilt_incomplete" ? "balanceCheck.rebuiltIncomplete" : "balanceCheck.onChainUnavailable")}
                    </CabText>
                  </div>
                </Fragment>
              ))}
            </div>
          </div>
        ) : null}
      </CabStack>
    </CabCard>
  );
}
