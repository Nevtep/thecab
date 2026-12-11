"use client";

import { useState } from "react";
import { useTranslation } from "react-i18next";

import { CabButton } from "@/design-system/primitives/CabButton";

import { RebalancePanelContainer } from "./RebalancePanel.container";
import type { RebalancePositionRef } from "./rebalance.queries";

/** "Rebalance" entry of a position card; opens the side panel (fase 8, F8-T6). */
export function RebalanceButton({ position }: { position: RebalancePositionRef }) {
  const { t } = useTranslation("rebalance");
  const [open, setOpen] = useState(false);
  return (
    <>
      <CabButton tone="technical" controlSize="sm" onPress={() => setOpen(true)}>
        {t("open")}
      </CabButton>
      {open ? <RebalancePanelContainer position={position} onClose={() => setOpen(false)} /> : null}
    </>
  );
}
