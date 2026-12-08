"use client";

import { CabBadge, CabStack, CabText, cabColors } from "@/design-system";
import { coverageStatement } from "@/features/data-coverage/coverageStatement";

type Props = {
  state: string;
  levelLabel: string;
  /** Translated reasons. */
  reasons: string[];
};

export function CoverageStatement({ state, levelLabel, reasons }: Props) {
  const { tone, text } = coverageStatement(state, levelLabel, reasons);
  return (
    <CabStack row alignItems="center" flexWrap="wrap" gap="$2" data-coverage-status={state}>
      <CabBadge tone={tone} size="sm">{levelLabel}</CabBadge>
      {text === levelLabel ? null : <CabText variant="caption" color={cabColors.text.secondary}>{text}</CabText>}
    </CabStack>
  );
}
