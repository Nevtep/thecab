"use client";

import Link from "next/link";
import { useTranslation } from "react-i18next";

import { CabBadge, CabCard, CabKeyValueList, CabStack, CabText } from "@/design-system";
import type { WalletResultResponse } from "@/server/overview/wallet-result/wallet-result.service";

import { mapWalletResultCard } from "./walletResult.mappers";

/** Wallet result in underlying assets on the Overview (spec 022 FR-009). Figures come from the server. */
export function WalletResultCard({ response }: { response: WalletResultResponse | null }) {
  const { t, i18n } = useTranslation(["overview", "coverage"]);
  const viewModel = mapWalletResultCard({ response, locale: i18n.language, translate: (key, options) => t(key, options ?? {}) });
  if (!viewModel) return null;
  return (
    <CabCard density="default">
      <CabStack gap="$3">
        <CabStack row gap="$2" alignItems="center" flexWrap="wrap">
          <CabText variant="label">{viewModel.title}</CabText>
          <CabBadge tone="neutral">{viewModel.referenceLabel}</CabBadge>
          {viewModel.capitalWithdrawalLabel ? <CabBadge tone="warning">{viewModel.capitalWithdrawalLabel}</CabBadge> : null}
        </CabStack>
        <CabKeyValueList items={viewModel.items.map((item) => ({ ...item, valueVariant: "mono" as const }))} />
        {[...viewModel.notes, ...viewModel.reasons].map((line) => (
          <CabText key={line} variant="caption" color="$secondary">{line}</CabText>
        ))}
        <Link href={viewModel.detailHref}>
          <CabText variant="caption">{t("overview:walletResult.openDetail")}</CabText>
        </Link>
      </CabStack>
    </CabCard>
  );
}
