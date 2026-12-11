"use client";

import { useTranslation } from "react-i18next";

import { CabBadge, CabCard, CabKeyValueList, CabStack, CabText } from "@/design-system";
import { mapPortfolioAeroBreakEvenToViewModel } from "@/features/overview/aeroBreakEven.mappers";
import type { PortfolioAeroBreakEvenView } from "@/server/deposits/aeroBreakEven";

/** Wallet-wide AERO break-even (spec 018 FR-011, FR-012). Figures come from the server. */
export function PortfolioAeroBreakEven({ view }: { view: PortfolioAeroBreakEvenView | null }) {
  const { t, i18n } = useTranslation(["overview", "coverage"]);
  const viewModel = mapPortfolioAeroBreakEvenToViewModel({ view, locale: i18n.language, translate: (key, options) => t(key, options ?? {}) });
  if (!viewModel) return null;
  return (
    <CabCard density="default">
      <CabStack gap="$3">
        <CabStack row gap="$2" alignItems="center" flexWrap="wrap">
          <CabText variant="label">{viewModel.title}</CabText>
          <CabBadge tone={viewModel.statusTone}>{viewModel.statusLabel}</CabBadge>
          {viewModel.partialLabel ? <CabBadge tone="warning">{viewModel.partialLabel}</CabBadge> : null}
        </CabStack>
        <CabKeyValueList items={viewModel.items.map((item) => ({ ...item, valueVariant: "mono" as const }))} />
        {[...viewModel.reasons, ...viewModel.notes].map((line) => (
          <CabText key={line} variant="caption" color="$secondary">{line}</CabText>
        ))}
      </CabStack>
    </CabCard>
  );
}
