import { formatSignedPercent, formatSignedUsd, formatTokenAmount, formatTokenPriceUsd, formatUsd } from "@/i18n/formatters";
import type { CapitalBreakEvenAssetRow, CapitalBreakEvenStatus, CapitalBreakEvenView } from "@/server/overview/capitalBreakEven";

type Tone = "success" | "warning" | "danger" | "neutral";
type Translate = (key: string, options?: Record<string, unknown>) => string;

export type CapitalBreakEvenAssetViewModel = {
  assetKey: string;
  title: string;
  basisLabel: string;
  statusLabel: string;
  statusTone: Tone;
  items: Array<{ key: string; label: string; value: string }>;
  notes: string[];
  reasons: string[];
};

export type CapitalBreakEvenViewModel = {
  title: string;
  statusLabel: string;
  statusTone: Tone;
  /** Set when the figure is partial: the net capital or the wallet value is not fully covered. */
  partialLabel: string | null;
  summary: Array<{ key: string; label: string; value: string }>;
  assets: CapitalBreakEvenAssetViewModel[];
  reasons: string[];
  notes: string[];
};

const EMPTY = "—";

const ROW_TONES: Record<CapitalBreakEvenStatus, Tone> = {
  covered: "success", covered_at_any_price: "success", not_covered: "danger", unreachable: "warning", unavailable: "warning",
};

/** Capital break-even of the Overview (spec 018 FR-016). Every figure comes formatted from here. */
export function mapCapitalBreakEvenToViewModel(input: {
  view: CapitalBreakEvenView | null | undefined;
  locale: string;
  translate: Translate;
}): CapitalBreakEvenViewModel | null {
  const { view, locale, translate } = input;
  if (!view) return null;
  const key = (path: string) => `overview:capitalBreakEven.${path}`;
  const usd = (value: number | null) => (value === null ? EMPTY : formatUsd(value, locale));
  const price = (value: number | null) => (value === null ? EMPTY : formatTokenPriceUsd(value, locale));
  const reasons = (codes: string[]) => codes.map((code) => translate(`coverage:reasons.${code}`));
  const amount = (value: number | null) => (value === null ? EMPTY : formatTokenAmount(value, locale, { maximumFractionDigits: 6 }));

  const withoutPendingRow = (row: CapitalBreakEvenAssetRow) => view.withoutPending?.rows.find((item) => item.assetKey === row.assetKey);
  const asset = (row: CapitalBreakEvenAssetRow): CapitalBreakEvenAssetViewModel => ({
    assetKey: row.assetKey,
    title: translate(key("asset.title"), { symbol: row.label }),
    basisLabel: translate(key("asset.basis")),
    statusLabel: translate(key(`status.${row.status}`)),
    statusTone: ROW_TONES[row.status],
    items: [
      {
        key: "breakEvenPrice",
        label: translate(key("labels.breakEvenPrice"), { symbol: row.label }),
        value: row.status === "covered_at_any_price" ? translate(key("anyPrice")) : price(row.breakEvenPriceUsd),
      },
      ...(view.withoutPending
        ? [{
          key: "breakEvenPriceWithoutPending",
          label: translate(key("labels.breakEvenPriceWithoutPending"), { symbol: row.label }),
          // No such row: without the unclaimed rewards the wallet holds none of this asset.
          value: withoutPendingRow(row)?.status === "covered_at_any_price" ? translate(key("anyPrice")) : price(withoutPendingRow(row)?.breakEvenPriceUsd ?? null),
        }]
        : []),
      { key: "currentPrice", label: translate(key("labels.currentPrice"), { symbol: row.label }), value: price(row.currentPriceUsd) },
      { key: "moveNeeded", label: translate(key("labels.moveNeeded")), value: row.moveNeededPct === null ? EMPTY : formatSignedPercent(row.moveNeededPct, locale) },
      { key: "quantity", label: translate(key("labels.quantity")), value: amount(row.quantity) },
      { key: "valueInWallet", label: translate(key("labels.valueInWallet")), value: usd(row.valueUsd) },
      ...(row.lockedAero
        ? [{ key: "lockedAero", label: translate(key("labels.lockedAero")), value: translate(key("lockedFor"), { amount: amount(row.lockedAero.quantity), usd: usd(row.lockedAero.usd) }) }]
        : []),
    ],
    notes: [translate(key("asset.note"))],
    reasons: reasons(row.reasonCodes),
  });

  const state = view.coverage.state;
  return {
    title: translate(key("title")),
    statusLabel: translate(key(`coverage.${state}`)),
    statusTone: state === "full" ? "success" : "warning",
    partialLabel: state === "partial" ? translate(key("partial")) : null,
    summary: [
      { key: "netCapital", label: translate(key("labels.netCapital")), value: usd(view.netCapitalUsd) },
      { key: "walletValue", label: translate(key("labels.walletValue")), value: usd(view.walletValueUsd) },
      ...(view.withoutPending && view.pendingUsd !== null
        ? [{ key: "pending", label: translate(key("labels.pending")), value: usd(view.pendingUsd) }]
        : []),
      { key: "result", label: translate(key("labels.result")), value: view.resultUsd === null ? EMPTY : formatSignedUsd(view.resultUsd, locale) },
      ...(view.withoutPending
        ? [{ key: "resultWithoutPending", label: translate(key("labels.resultWithoutPending")), value: view.withoutPending.resultUsd === null ? EMPTY : formatSignedUsd(view.withoutPending.resultUsd, locale) }]
        : []),
    ],
    assets: view.rows.map(asset),
    reasons: reasons(view.coverage.reasonCodes),
    notes: [translate(key("notes.formula")), translate(key("notes.notAdvice"))],
  };
}
