"use client";

import { useTranslation } from "react-i18next";

import { CabDataPanel, CabKeyValueList, CabText } from "@/design-system";
import type { PendingRewards } from "@/server/live/pending";

type Props = { pending: PendingRewards | null | undefined; locale: string };

/** Amounts still to be claimed, read from the chain. They are not part of any claimed total. */
export function PendingRewardsPanel({ pending, locale }: Props) {
  const { t } = useTranslation(["rewards"]);
  // Absent means the response has no live read to show (closed position or locked screen).
  if (pending === undefined) return null;

  const amount = new Intl.NumberFormat(locale, { maximumSignificantDigits: 8 });
  const note = (key: string) => <CabText variant="caption" color="$secondary">{t(`rewards:pending.${key}`)}</CabText>;

  return (
    <CabDataPanel>
      <CabText variant="label">{t("rewards:pending.title")}</CabText>
      {pending === null ? note("unavailable") : (
        <>
          {pending.items.length === 0 ? (pending.complete ? note("none") : null) : (
            <CabKeyValueList
              items={pending.items.map((item) => ({
                key: `${item.kind}:${item.tokenAddress}:${item.shared}`,
                label: t(`rewards:pending.kind.${item.kind}`) + (item.shared ? ` (${t("rewards:pending.shared")})` : ""),
                value: `${item.amount === null ? "—" : amount.format(item.amount)} ${item.tokenSymbol ?? `${item.tokenAddress.slice(0, 6)}…${item.tokenAddress.slice(-4)}`}`,
                valueVariant: "mono" as const,
              }))}
            />
          )}
          {pending.complete ? null : note("incomplete")}
          <CabText variant="caption" color="$secondary">
            {t(pending.stale ? "rewards:pending.stale" : "rewards:pending.asOf", {
              time: new Intl.DateTimeFormat(locale, { dateStyle: "short", timeStyle: "short" }).format(new Date(pending.asOf)),
            })}
          </CabText>
        </>
      )}
    </CabDataPanel>
  );
}
