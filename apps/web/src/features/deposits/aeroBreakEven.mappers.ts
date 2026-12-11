import { formatSignedPercent, formatSignedUsd, formatTokenAmount, formatTokenPriceUsd, formatUsd } from "@/i18n/formatters";
import type { AeroBreakEvenView, PoolAeroBreakEvenView } from "@/server/deposits/aeroBreakEven";

export type AeroBreakEvenTone = "success" | "warning" | "danger" | "neutral" | "info";

export type AeroBreakEvenViewModel = {
  title: string;
  basisLabel: string;
  statusLabel: string;
  statusTone: AeroBreakEvenTone;
  items: Array<{ key: string; label: string; value: string }>;
  notes: string[];
  reasons: string[];
};

const TONES: Record<AeroBreakEvenView["status"], AeroBreakEvenTone> = {
  covered_by_other_income: "success",
  covered: "success",
  not_covered: "danger",
  no_aero: "danger",
  unavailable: "warning",
};

const EMPTY = "—";

/**
 * AERO break-even of a deposit or a pool (spec 018 FR-008, FR-009, FR-013). The same keys live in
 * the `deposits` and `pools` namespaces; the server already computed every figure.
 */
export function mapAeroBreakEvenToViewModel(input: {
  block: AeroBreakEvenView | PoolAeroBreakEvenView | null | undefined;
  ns: "deposits" | "pools";
  locale: string;
  translate: (key: string, options?: Record<string, unknown>) => string;
}): AeroBreakEvenViewModel | null {
  const { block, locale, translate } = input;
  if (!block) return null;
  const key = (path: string) => `${input.ns}:aeroBreakEven.${path}`;
  const label = (path: string) => translate(key(`labels.${path}`));
  const usd = (value: number | null) => (value === null ? EMPTY : formatUsd(value, locale));
  const signed = (value: number | null) => (value === null ? EMPTY : formatSignedUsd(value, locale));
  const price = (value: number | null) => (value === null ? EMPTY : formatTokenPriceUsd(value, locale));
  const aero = (value: number | null) => (value === null ? EMPTY : formatTokenAmount(value, locale, { maximumFractionDigits: 2 }));

  const { aeroEarned } = block;
  const earned = aeroEarned.total !== null
    ? aero(aeroEarned.total)
    : aeroEarned.claimedIsLowerBound ? translate(key("lowerBound"), { amount: aero(aeroEarned.claimed) }) : EMPTY;

  const items = [
    {
      key: "breakEvenPrice",
      label: label("breakEvenPrice"),
      value: block.status === "covered_by_other_income" ? translate(key("anyPrice")) : price(block.breakEvenPriceUsd),
    },
    { key: "currentAeroPrice", label: label("currentAeroPrice"), value: price(block.currentAeroPriceUsd) },
    { key: "margin", label: label("margin"), value: block.marginPct === null ? EMPTY : formatSignedPercent(block.marginPct, locale) },
    { key: "aeroEarned", label: label("aeroEarned"), value: earned },
    ...(aeroEarned.pending !== null ? [
      { key: "aeroClaimed", label: label("aeroClaimed"), value: aero(aeroEarned.claimed) },
      { key: "aeroPending", label: label("aeroPending"), value: aero(aeroEarned.pending) },
    ] : []),
    { key: "otherIncome", label: label("otherIncome"), value: usd(block.otherIncomeUsd) },
    // Rewards always next to the impermanent loss and their sum (FR-013).
    { key: "rewards", label: label("rewards"), value: signed(block.rewardsUsd) },
    { key: "impermanentLoss", label: label("impermanentLoss"), value: signed(block.ilUsd) },
    { key: "differenceVsHolding", label: label("differenceVsHolding"), value: signed(block.differenceVsHoldingUsd) },
    ...("includedCount" in block ? [{
      key: "deposits",
      label: label("deposits"),
      value: translate(key("depositCounts"), { included: block.includedCount, excluded: block.excludedCount }),
    }] : []),
  ];

  return {
    title: translate(key("title")),
    basisLabel: translate(key(`basis.${block.basis}`)),
    statusLabel: translate(key(`status.${block.status}`)),
    statusTone: TONES[block.status],
    items,
    notes: [
      translate(key("notes.formula")),
      ...(block.basis === "current" ? [] : [translate(key("notes.realizedReference"))]),
      translate(key("notes.allAeroAtCurrentPrice")),
    ],
    reasons: block.reasonCodes.map((code) => translate(`coverage:reasons.${code}`)),
  };
}
