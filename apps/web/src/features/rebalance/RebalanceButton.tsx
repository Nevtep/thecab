"use client";

import { useState } from "react";
import { useTranslation } from "react-i18next";

import { CabButton } from "@/design-system/primitives/CabButton";
import type { TickRange } from "@/rebalance/tickMath";

import { RebalancePanelContainer } from "./RebalancePanel.container";
import type { RebalancePositionRef } from "./rebalance.queries";

/**
 * "Rebalance" entry of a position card; opens the side panel (fase 8, F8-T6). The decision panel (spec 020) opens
 * it with an option's range and its own label.
 */
export function RebalanceButton({ position, initialRange = null, label, disabled = false }: {
  position: RebalancePositionRef;
  initialRange?: TickRange | null;
  label?: string;
  disabled?: boolean;
}) {
  const { t } = useTranslation("rebalance");
  const [open, setOpen] = useState(false);
  return (
    <>
      <CabButton tone="technical" controlSize="sm" disabled={disabled} onPress={() => setOpen(true)}>
        {label ?? t("open")}
      </CabButton>
      {open ? <RebalancePanelContainer position={position} initialRange={initialRange} onClose={() => setOpen(false)} /> : null}
    </>
  );
}
