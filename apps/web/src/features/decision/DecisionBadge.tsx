"use client";

import Link from "next/link";
import { useTranslation } from "react-i18next";

import { CabBadge } from "@/design-system";
import { buildPositionCockpitHref } from "@/features/positions/positions.navigation";
import { useCabWallet } from "@/wallet/useCabWallet";

import { mapStatusBadge } from "./decision.mappers";
import { badgeFor, decisionRefForDeposit, useDecisionBadgesQuery } from "./decision.queries";

/**
 * Quick status badge of an open position (spec 020 FR-012); it links to the matching section of the cockpit. All
 * badges of a wallet and chain share one badges request; charts and history load only when the cockpit opens.
 */
export function DecisionBadge({ depositId }: { depositId: string }) {
  const { t, i18n } = useTranslation(["rebalance", "coverage"]);
  const { address } = useCabWallet();
  const ref = address ? decisionRefForDeposit({ depositId, walletAddress: address, widenPct: 2 }) : null;
  const query = useDecisionBadgesQuery(ref ? { chainId: ref.chainId, walletAddress: ref.walletAddress } : null);
  if (!ref) return null;
  if (!query.data) {
    return <CabBadge tone="neutral" size="sm">{t(query.isError ? "decision.badge.error" : "decision.badge.loading")}</CabBadge>;
  }
  const row = badgeFor(query.data, depositId);
  const badge = row?.badge
    ? mapStatusBadge(row.badge, i18n.language, (key, options) => t(key, options ?? {}))
    : { label: t("decision.badge.error"), tone: "neutral" as const, section: "status" as const, note: null };
  return (
    <Link href={buildPositionCockpitHref({ depositId, section: badge.section })} title={badge.note ?? undefined} onClick={(event) => event.stopPropagation()}>
      <CabBadge tone={badge.tone} size="sm">{badge.label}</CabBadge>
    </Link>
  );
}
