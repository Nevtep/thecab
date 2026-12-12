import { formatSignedPercent, formatSignedUsd, formatTokenAmount, formatTokenPriceUsd, formatUsd } from "@/i18n/formatters";
import type { PortfolioAeroBreakEvenView } from "@/server/deposits/aeroBreakEven";

export type PortfolioAeroBreakEvenViewModel = {
  title: string;
  statusLabel: string;
  statusTone: "success" | "warning" | "danger";
  /** Set when deposits were left out or AERO outflows could not be classified. */
  partialLabel: string | null;
  items: Array<{ key: string; label: string; value: string }>;
  reasons: string[];
  notes: string[];
};

const EMPTY = "—";

/** Wallet-wide AERO break-even on the Overview (spec 018 FR-011, FR-012, FR-013). */
export function mapPortfolioAeroBreakEvenToViewModel(input: {
  view: PortfolioAeroBreakEvenView | null | undefined;
  locale: string;
  translate: (key: string, options?: Record<string, unknown>) => string;
}): PortfolioAeroBreakEvenViewModel | null {
  const { view, locale, translate } = input;
  if (!view) return null;
  const key = (path: string) => `overview:aeroBreakEven.${path}`;
  const label = (path: string) => translate(key(`labels.${path}`));
  const usd = (value: number | null) => (value === null ? EMPTY : formatUsd(value, locale));
  const signed = (value: number | null) => (value === null ? EMPTY : formatSignedUsd(value, locale));
  const price = (value: number | null) => (value === null ? EMPTY : formatTokenPriceUsd(value, locale));
  const aero = (value: number | null | undefined) => (value === null || value === undefined ? EMPTY : formatTokenAmount(value, locale, { maximumFractionDigits: 2 }));
  const earned = view.earned;
  const optional = (itemKey: string, amount: number | undefined) => (amount ? [{ key: itemKey, label: label(itemKey), value: aero(amount) }] : []);

  const items = [
    {
      key: "breakEvenPrice",
      label: label("breakEvenPrice"),
      value: view.status === "covered_by_other_income" || (view.status === "covered" && view.breakEvenPriceUsd === null)
        ? translate(key("alreadyOffset"))
        : price(view.breakEvenPriceUsd),
    },
    { key: "currentAeroPrice", label: label("currentAeroPrice"), value: price(view.currentAeroPriceUsd) },
    { key: "margin", label: label("margin"), value: view.marginPct === null ? EMPTY : formatSignedPercent(view.marginPct, locale) },
    { key: "remainingToCover", label: label("remainingToCover"), value: usd(view.remainingToCoverUsd) },
    ...(view.uncoveredUsd === null ? [] : [{ key: "uncovered", label: label("uncovered"), value: usd(view.uncoveredUsd) }]),
    { key: "aeroEarned", label: label("aeroEarned"), value: aero(view.aeroEarnedTotal) },
    { key: "heldAero", label: label("heldAero"), value: aero(earned?.heldAero) },
    ...optional("pendingAero", view.pendingAero ?? undefined),
    {
      key: "soldAero",
      label: label("soldAero"),
      value: earned ? translate(key("soldFor"), { amount: aero(earned.soldAero), usd: usd(earned.soldProceedsUsd) }) : EMPTY,
    },
    ...optional("unpricedSoldAero", earned?.unpricedSoldAero),
    ...optional("lockedAero", earned?.lockedAero),
    ...optional("lockUnresolvedAero", earned?.lockUnresolvedAero),
    // A plain transfer out is a withdrawal of AERO from the wallet, counted as sold at the transfer-time price.
    ...(earned?.withdrawnAero
      ? [{ key: "withdrawnAero", label: label("withdrawnAero"), value: translate(key("soldFor"), { amount: aero(earned.withdrawnAero), usd: usd(earned.withdrawnProceedsUsd) }) }]
      : []),
    ...optional("unpricedWithdrawnAero", earned?.unpricedWithdrawnAero),
    ...optional("bridgedAero", earned?.bridgedAero),
    ...optional("unclassifiedAero", earned?.unclassifiedAero),
    { key: "averageBreakEvenPrice", label: label("averageBreakEvenPrice"), value: price(view.averageBreakEvenPriceUsd) },
    // Rewards always next to the impermanent loss and their sum (FR-013).
    { key: "rewards", label: label("rewards"), value: signed(view.rewardsUsd) },
    { key: "impermanentLoss", label: label("impermanentLoss"), value: signed(view.ilUsd) },
    { key: "differenceVsHolding", label: label("differenceVsHolding"), value: signed(view.differenceVsHoldingUsd) },
  ];

  return {
    title: translate(key("title")),
    statusLabel: translate(key(`status.${view.status}`)),
    statusTone: view.status === "unavailable" ? "warning" : view.status === "not_covered" || view.status === "no_aero" ? "danger" : "success",
    partialLabel: view.coverage === "partial" ? translate(key("partial"), { included: view.includedCount, excluded: view.excludedCount }) : null,
    items,
    reasons: view.reasonCodes.map((code) => translate(`coverage:reasons.${code}`)),
    notes: [translate(key("notes.formula")), translate(key("notes.notAdvice"))],
  };
}
