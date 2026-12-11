"use client";

import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";

import {
  CabButton,
  CabCard,
  CabDataPanel,
  CabEmptyState,
  CabErrorPanel,
  CabKeyValueList,
  CabLoadingPanel,
  CabStack,
  CabText,
} from "@/design-system";
import { mapAeroBreakEvenToViewModel } from "@/features/deposits/aeroBreakEven.mappers";
import { AeroBreakEvenPanel } from "@/features/deposits/components/AeroBreakEvenPanel";
import { mapPositionDetail } from "@/features/positions/positions.mappers";
import type { PositionSummaryView } from "@/server/positions/positions.types";

type PositionDetailComponentProps = {
  screenState: "loading" | "error" | "not_found" | "ready";
  position: PositionSummaryView | null;
  locale: string;
  onRetry: () => void;
  onClose?: () => void;
  closeLabel?: string;
  fullScreenHref?: string | null;
  onOpenFullScreen?: () => void;
  /** Kind-specific sections, unchanged from the deposit and strategy details (FR-015 item 3). */
  kindSection?: ReactNode;
};

/** Detail of one position (spec 019 FR-015): shared header, shared results block, then the kind's own sections. */
export function PositionDetailComponent(input: PositionDetailComponentProps) {
  const { t } = useTranslation(["positions", "deposits", "coverage"]);

  if (input.screenState === "loading") return <CabLoadingPanel label={t("positions:detail.loading")} />;
  // The close or back action stays in every state, so the panel can close and the page can follow `returnTo`.
  const closeAction = input.onClose ? (
    <CabStack row justifyContent="center">
      <CabButton tone="secondary" density="compact" onPress={input.onClose}>{input.closeLabel ?? t("positions:detail.close")}</CabButton>
    </CabStack>
  ) : null;
  if (input.screenState === "error") {
    return (
      <CabStack gap="$3">
        <CabErrorPanel
          title={t("positions:detail.error.title")}
          description={t("positions:detail.error.description")}
          retryLabel={t("positions:detail.error.action")}
          onRetry={input.onRetry}
        />
        {closeAction}
      </CabStack>
    );
  }
  if (input.screenState === "not_found" || !input.position) {
    return (
      <CabStack gap="$3">
        <CabEmptyState title={t("positions:notFound.title")} description={t("positions:notFound.description")} />
        {closeAction}
      </CabStack>
    );
  }

  const translate = (key: string, options?: Record<string, unknown>) => t(key, options ?? {});
  const detail = mapPositionDetail(input.position, input.locale, translate);

  return (
    <CabStack gap="$4">
      <CabCard density="compact">
        <CabStack gap="$2">
          <CabStack row gap="$2" alignItems="center" justifyContent="space-between" flexWrap="wrap">
            <CabText variant="heading">{detail.title}</CabText>
            <CabStack row gap="$2" flexWrap="wrap">
              {input.onOpenFullScreen ? (
                <CabButton tone="secondary" density="compact" onPress={input.onOpenFullScreen}>{t("positions:detail.openFullScreen")}</CabButton>
              ) : null}
              {input.onClose ? (
                <CabButton tone="secondary" density="compact" onPress={input.onClose}>{input.closeLabel ?? t("positions:detail.close")}</CabButton>
              ) : null}
            </CabStack>
          </CabStack>
          <CabKeyValueList items={detail.header} />
        </CabStack>
      </CabCard>

      <CabDataPanel>
        <CabText variant="label">{t("positions:detail.results.title")}</CabText>
        <CabKeyValueList items={detail.results.map((item) => ({ ...item, valueVariant: "mono" as const }))} />
        {detail.strategyResultNote ? <CabText variant="caption">{detail.strategyResultNote}</CabText> : null}
      </CabDataPanel>

      <AeroBreakEvenPanel
        viewModel={mapAeroBreakEvenToViewModel({ block: detail.aeroBreakEven, ns: "deposits", locale: input.locale, translate })}
      />

      {input.kindSection ? (
        <CabStack gap="$3">
          <CabText variant="label">{t(`positions:detail.kindSection.${input.position.kind}`)}</CabText>
          {input.kindSection}
        </CabStack>
      ) : null}
    </CabStack>
  );
}
