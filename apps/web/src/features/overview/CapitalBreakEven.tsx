"use client";

import { useTranslation } from "react-i18next";

import { CabBadge, CabCard, CabDataPanel, CabKeyValueList, CabStack, CabText } from "@/design-system";
import { mapCapitalBreakEvenToViewModel } from "@/features/overview/capitalBreakEven.mappers";
import type { CapitalBreakEvenView } from "@/server/overview/capitalBreakEven";

/** Capital break-even of the wallet, one block per volatile asset (spec 018 FR-016). Figures come from the server. */
export function CapitalBreakEven({ view }: { view: CapitalBreakEvenView | null | undefined }) {
  const { t, i18n } = useTranslation(["overview", "coverage"]);
  const viewModel = mapCapitalBreakEvenToViewModel({ view, locale: i18n.language, translate: (key, options) => t(key, options ?? {}) });
  if (!viewModel) return null;
  return (
    <CabCard density="default">
      <CabStack gap="$3">
        <CabStack row gap="$2" alignItems="center" flexWrap="wrap">
          <CabText variant="label">{viewModel.title}</CabText>
          <CabBadge tone={viewModel.statusTone}>{viewModel.statusLabel}</CabBadge>
          {viewModel.partialLabel ? <CabBadge tone="warning">{viewModel.partialLabel}</CabBadge> : null}
        </CabStack>
        <CabKeyValueList items={viewModel.summary.map((item) => ({ ...item, valueVariant: "mono" as const }))} />
        {viewModel.reasons.map((reason) => (
          <CabText key={reason} variant="caption" color="$secondary">{reason}</CabText>
        ))}
        {viewModel.assets.map((asset) => (
          <CabDataPanel key={asset.assetKey}>
            <CabStack row gap="$2" alignItems="center" flexWrap="wrap">
              <CabText variant="label">{asset.title}</CabText>
              <CabBadge tone={asset.statusTone}>{asset.statusLabel}</CabBadge>
              <CabText variant="caption" color="$secondary">{asset.basisLabel}</CabText>
            </CabStack>
            <CabKeyValueList items={asset.items.map((item) => ({ ...item, valueVariant: "mono" as const }))} />
            {[...asset.reasons, ...asset.notes].map((line) => (
              <CabText key={line} variant="caption" color="$secondary">{line}</CabText>
            ))}
          </CabDataPanel>
        ))}
        {viewModel.notes.map((note) => (
          <CabText key={note} variant="caption" color="$secondary">{note}</CabText>
        ))}
      </CabStack>
    </CabCard>
  );
}
