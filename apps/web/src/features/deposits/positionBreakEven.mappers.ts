import { formatSignedPercent, formatSignedUsd, formatTokenPriceUsd, formatUsd } from "@/i18n/formatters";
import type { AeroBreakEvenViewModel } from "@/features/deposits/aeroBreakEven.mappers";
import type { AssetBreakEvenView, CapitalBreakEvenView } from "@/server/deposits/positionBreakEven";

const EMPTY = "—";
type Translate = (key: string, options?: Record<string, unknown>) => string;
type Ns = "deposits" | "overview";

const ASSET_TONES: Record<AssetBreakEvenView["status"], AeroBreakEvenViewModel["statusTone"]> = {
  ahead: "success", behind: "danger", not_price_dependent: "neutral", unreachable: "warning", unavailable: "warning",
};
const CAPITAL_TONES: Record<CapitalBreakEvenView["status"], AeroBreakEvenViewModel["statusTone"]> = {
  covered: "success", not_covered: "danger", covered_at_any_price: "success", not_price_dependent: "neutral", unreachable: "warning", unavailable: "warning",
};

function helpers(ns: Ns, locale: string, translate: Translate) {
  return {
    key: (path: string) => `${ns}:positionBreakEven.${path}`,
    usd: (value: number | null) => (value === null ? EMPTY : formatUsd(value, locale)),
    signed: (value: number | null) => (value === null ? EMPTY : formatSignedUsd(value, locale)),
    price: (value: number | null) => (value === null ? EMPTY : formatTokenPriceUsd(value, locale)),
    percent: (value: number | null) => (value === null ? EMPTY : formatSignedPercent(value, locale)),
    reasons: (codes: string[]) => codes.map((code) => translate(`coverage:reasons.${code}`)),
  };
}

/** Asset break-even of a closed deposit, or of a volatile asset in the portfolio (spec 018 FR-014). */
export function mapAssetBreakEvenToViewModel(input: {
  block: AssetBreakEvenView | null | undefined;
  ns: Ns;
  locale: string;
  translate: Translate;
  /** Portfolio groups: deposits included and left out. */
  counts?: { included: number; excluded: number };
}): AeroBreakEvenViewModel | null {
  const { block, translate } = input;
  if (!block) return null;
  const h = helpers(input.ns, input.locale, translate);
  const symbol = block.volatileSymbol ?? translate(h.key("asset.volatileAsset"));
  return {
    title: translate(h.key("asset.title"), { symbol }),
    basisLabel: translate(h.key("asset.basis")),
    statusLabel: translate(h.key(`asset.status.${block.status}`)),
    statusTone: ASSET_TONES[block.status],
    items: [
      { key: "breakEvenPrice", label: translate(h.key("asset.labels.breakEvenPrice"), { symbol }), value: h.price(block.breakEvenPriceUsd) },
      { key: "currentPrice", label: translate(h.key("labels.currentPrice"), { symbol }), value: h.price(block.currentPriceUsd) },
      { key: "margin", label: translate(h.key("labels.margin")), value: h.percent(block.marginPct) },
      { key: "differenceAtCurrent", label: translate(h.key("asset.labels.differenceAtCurrent")), value: h.signed(block.differenceAtCurrentUsd) },
      ...(block.direction ? [{ key: "direction", label: translate(h.key("asset.labels.direction")), value: translate(h.key(`asset.direction.${block.direction}`)) }] : []),
      ...(input.counts ? [{ key: "deposits", label: translate(h.key("labels.deposits")), value: translate(h.key("depositCounts"), input.counts) }] : []),
    ],
    notes: [translate(h.key("asset.notes.formula")), translate(h.key("asset.notes.forward"))],
    reasons: h.reasons(block.reasonCodes),
  };
}

/** Capital break-even of a deposit (spec 018 FR-015). */
export function mapCapitalBreakEvenToViewModel(input: {
  block: CapitalBreakEvenView | null | undefined;
  ns: Ns;
  locale: string;
  translate: Translate;
}): AeroBreakEvenViewModel | null {
  const { block, translate } = input;
  if (!block) return null;
  const h = helpers(input.ns, input.locale, translate);
  const symbol = block.volatileSymbol ?? translate(h.key("asset.volatileAsset"));
  return {
    title: translate(h.key("capital.title"), { symbol }),
    basisLabel: translate(h.key(`capital.basis.${block.basis}`)),
    statusLabel: translate(h.key(`capital.status.${block.status}`)),
    statusTone: CAPITAL_TONES[block.status],
    items: [
      {
        key: "breakEvenPrice",
        label: translate(h.key("capital.labels.breakEvenPrice"), { symbol }),
        value: block.status === "covered_at_any_price" ? translate(h.key("anyPrice")) : h.price(block.breakEvenPriceUsd),
      },
      { key: "currentPrice", label: translate(h.key("labels.currentPrice"), { symbol }), value: h.price(block.currentPriceUsd) },
      { key: "moveNeeded", label: translate(h.key("capital.labels.moveNeeded")), value: h.percent(block.moveNeededPct) },
      { key: "entry", label: translate(h.key("capital.labels.entry")), value: h.usd(block.entryUsd) },
      { key: "rewards", label: translate(h.key("capital.labels.rewards")), value: h.usd(block.rewardsUsd) },
      { key: "result", label: translate(h.key("capital.labels.result")), value: h.signed(block.resultUsd) },
    ],
    notes: [translate(h.key("capital.notes.formula")), translate(h.key("capital.notes.rewards"))],
    reasons: h.reasons(block.reasonCodes),
  };
}
