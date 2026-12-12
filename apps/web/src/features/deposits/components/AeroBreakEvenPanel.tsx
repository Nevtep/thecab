"use client";

import { CabBadge, CabDataPanel, CabKeyValueList, CabStack, CabText } from "@/design-system";
import type { AeroBreakEvenViewModel } from "@/features/deposits/aeroBreakEven.mappers";

/** AERO break-even of a deposit or a pool (spec 018). Every figure comes formatted from the mapper. */
export function AeroBreakEvenPanel({ viewModel }: { viewModel: AeroBreakEvenViewModel | null }) {
  if (!viewModel) return null;
  return (
    <CabDataPanel>
      <CabStack row gap="$2" alignItems="center" flexWrap="wrap">
        <CabText variant="label">{viewModel.title}</CabText>
        <CabBadge tone={viewModel.statusTone}>{viewModel.statusLabel}</CabBadge>
        <CabText variant="caption" color="$secondary">{viewModel.basisLabel}</CabText>
      </CabStack>
      <CabKeyValueList items={viewModel.items.map((item) => ({ ...item, valueVariant: "mono" as const }))} />
      {viewModel.reasons.map((reason) => (
        <CabText key={reason} variant="caption" color="$secondary">{reason}</CabText>
      ))}
      {viewModel.notes.map((note) => (
        <CabText key={note} variant="caption" color="$secondary">{note}</CabText>
      ))}
    </CabDataPanel>
  );
}
