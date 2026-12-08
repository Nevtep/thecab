"use client";

import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";

import { CabStack, CabText, cabColors } from "@/design-system";
import { firstReason } from "@/features/data-coverage/coverageStatement";

/** A table's coverage badge with its reason under it. */
export function CoverageCell({ reasonCodes, children }: { reasonCodes: string[] | undefined; children: ReactNode }) {
  const { t } = useTranslation(["coverage"]);
  const reasons = (reasonCodes ?? []).map((code) => t(`coverage:reasons.${code}`, { defaultValue: code }));
  const reason = firstReason(reasons);
  if (!reason) return <>{children}</>;
  return (
    <CabStack gap="$1" alignItems="flex-start">
      {children}
      <span title={reasons.join("; ")}>
        <CabText variant="caption" fontSize={11} color={cabColors.text.muted}>{reason}</CabText>
      </span>
    </CabStack>
  );
}
