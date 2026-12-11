"use client";

import Link from "next/link";
import { useTranslation } from "react-i18next";

import { CabBadge } from "@/design-system";
import { buildPositionCockpitHref } from "@/features/deposits/deposits.navigation";
import { useCabWallet } from "@/wallet/useCabWallet";

import { mapStatusBadge } from "./decision.mappers";
import { decisionRefForDeposit, useDecisionQuery } from "./decision.queries";

/** Quick status badge of an open position (spec 020 FR-012); it links to the matching section of the cockpit. */
export function DecisionBadge({ depositId }: { depositId: string }) {
  const { t, i18n } = useTranslation(["rebalance", "coverage"]);
  const { address } = useCabWallet();
  const ref = address ? decisionRefForDeposit({ depositId, walletAddress: address.toLowerCase(), widenPct: 2 }) : null;
  const query = useDecisionQuery(ref);
  if (!ref) return null;
  if (!query.data) {
    return <CabBadge tone="neutral" size="sm">{t(query.isError ? "decision.badge.error" : "decision.badge.loading")}</CabBadge>;
  }
  const badge = mapStatusBadge(query.data.badge, i18n.language, (key, options) => t(key, options ?? {}));
  return (
    <Link href={buildPositionCockpitHref({ depositId, section: badge.section })} onClick={(event) => event.stopPropagation()}>
      <CabBadge tone={badge.tone} size="sm">{badge.label}</CabBadge>
    </Link>
  );
}
