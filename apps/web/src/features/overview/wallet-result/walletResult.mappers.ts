import { formatDateTime, formatSignedUsd, formatTokenAmount, formatTokenPriceUsd, formatUsd } from "@/i18n/formatters";
import type { WalletResultResponse } from "@/server/overview/wallet-result/wallet-result.service";

type Translate = (key: string, options?: Record<string, unknown>) => string;
type Item = { key: string; label: string; value: string };

const EMPTY = "—";
const key = (path: string) => `overview:walletResult.${path}`;
const reasonsOf = (codes: string[], translate: Translate) =>
  [...new Set(codes)].sort().map((code) => translate(`coverage:reasons.${code}`));

/** Amounts in the reference asset: money for USD, a token amount with its label otherwise. */
function unitFormatter(response: WalletResultResponse, locale: string) {
  const isUsd = response.reference.key === "USD";
  const plain = (value: number | null) => {
    if (value === null) return EMPTY;
    return isUsd ? formatUsd(value, locale) : `${formatTokenAmount(value, locale)} ${response.reference.label}`;
  };
  const signed = (value: number | null) => {
    if (value === null) return EMPTY;
    if (isUsd) return formatSignedUsd(value, locale);
    return `${value > 0 ? "+" : ""}${plain(value)}`;
  };
  return { plain, signed };
}

const usd = (value: number | null, locale: string) => (value === null ? EMPTY : formatUsd(value, locale));
const signedUsd = (value: number | null, locale: string) => (value === null ? EMPTY : formatSignedUsd(value, locale));
const price = (value: number | null, locale: string) => (value === null ? EMPTY : formatTokenPriceUsd(value, locale));

export type WalletResultCardViewModel = {
  title: string;
  referenceLabel: string;
  items: Item[];
  aeroSellPriceLabel: string;
  /** "retiro de capital" when any month of the range withdrew more than it earned (FR-003). */
  capitalWithdrawalLabel: string | null;
  notes: string[];
  reasons: string[];
  detailHref: string;
};

/** Overview card (spec 022 FR-009): FR-002 today, FR-004 result, FR-006 AERO price, FR-003 mark. */
export function mapWalletResultCard(input: { response: WalletResultResponse | null | undefined; locale: string; translate: Translate }): WalletResultCardViewModel | null {
  const { response, locale, translate } = input;
  if (!response) return null;
  const units = unitFormatter(response, locale);
  const label = (path: string) => translate(key(`labels.${path}`));
  const today = response.holdings.today;
  return {
    title: translate(key("title")),
    referenceLabel: translate(key("referenceAsset"), { asset: response.reference.label }),
    items: [
      { key: "today", label: label("today"), value: units.plain(today?.units ?? null) },
      { key: "strategyResult", label: label("strategyResult"), value: units.signed(response.strategyResult.resultUnits) },
      { key: "aeroSellPrice", label: label("aeroSellPrice"), value: price(response.aeroSellPrice.breakEvenPriceUsd, locale) },
      { key: "currentAeroPrice", label: label("currentAeroPrice"), value: price(response.aeroSellPrice.currentAeroPriceUsd, locale) },
    ],
    aeroSellPriceLabel: label("aeroSellPrice"),
    capitalWithdrawalLabel: response.monthly.capitalWithdrawalInRange ? translate(key("capitalWithdrawal")) : null,
    notes: response.reference.assumptionCodes.map((code) => translate(key(`assumptions.${code}`))),
    reasons: reasonsOf([
      ...response.reference.reasonCodes,
      ...(today?.units == null ? response.holdings.coverage.reasonCodes : []),
      ...response.strategyResult.coverage.reasonCodes,
      ...response.monthly.coverage.reasonCodes,
      ...response.aeroSellPrice.coverage.reasonCodes,
    ], translate),
    detailHref: `/overview/wallet-result?range=${response.range}`,
  };
}

export type WalletResultDetailViewModel = {
  referenceOptions: Array<{ key: string; label: string }>;
  selectedReference: string;
  referenceNotes: string[];
  referenceReasons: string[];
  quantities: {
    /** When the quantities were read; an earlier read's time when balances were carried over. */
    asOf: string | null;
    rows: Array<{
      key: string; label: string; quantity: string; valueUsd: string; change: string; note: string | null;
      /** Quantity at the start and at the end of the stored daily series (FR-001). */
      start: string; end: string;
      /** Daily quantity of the range; empty when no history is stored for the asset. */
      series: Array<{ day: string; quantity: number }>;
      reasons: string[];
    }>;
    /** Last day the stored history stands for. */
    historyAsOf: string | null;
    reasons: string[];
  };
  series: { points: Array<{ day: string; units: number | null }>; reasons: string[] };
  monthly: {
    rows: Array<{ month: string; rewardsUsd: string; rewardsUnits: string; withdrawalsUsd: string; withdrawalsUnits: string; mark: string | null; notes: string[]; reasons: string[] }>;
  };
  breakdown: { items: Item[]; reasons: string[] };
  shadow: { items: Item[]; reasons: string[] };
};

/** Detail screen (spec 022 FR-009): FR-001 to FR-005 and the reference asset selector. */
export function mapWalletResultDetail(input: { response: WalletResultResponse; locale: string; translate: Translate }): WalletResultDetailViewModel {
  const { response, locale, translate } = input;
  const units = unitFormatter(response, locale);
  const label = (path: string) => translate(key(`labels.${path}`));
  const assumption = (codes: string[]) => (codes.length > 0 ? codes.map((code) => translate(key(`assumptions.${code}`))).join(" ") : null);
  const result = response.strategyResult;
  const shadow = response.shadow;
  return {
    referenceOptions: response.reference.options.map((option) => ({ key: option.key, label: option.label })),
    selectedReference: response.reference.key,
    referenceNotes: response.reference.assumptionCodes.map((code) => translate(key(`assumptions.${code}`))),
    referenceReasons: reasonsOf(response.reference.reasonCodes, translate),
    quantities: {
      asOf: response.quantities.asOf ? translate(key("asOf"), { date: formatDateTime(response.quantities.asOf, locale) }) : null,
      rows: response.quantities.assets.map((asset) => ({
        key: asset.assetKey,
        label: asset.label,
        quantity: asset.quantity === null ? EMPTY : formatTokenAmount(asset.quantity, locale),
        valueUsd: usd(asset.valueUsd, locale),
        change: asset.change === null ? EMPTY : translate(key(`change.${asset.change}`)),
        note: assumption(asset.assumptionCodes),
        start: asset.history?.startQuantity == null ? EMPTY : formatTokenAmount(asset.history.startQuantity, locale),
        end: asset.history?.endQuantity == null ? EMPTY : formatTokenAmount(asset.history.endQuantity, locale),
        series: asset.history?.points ?? [],
        reasons: reasonsOf(asset.history?.coverage.reasonCodes ?? [], translate),
      })),
      historyAsOf: response.quantities.historyAsOfDay ? translate(key("historyAsOf"), { date: response.quantities.historyAsOfDay }) : null,
      reasons: reasonsOf([...response.quantities.coverage.reasonCodes, ...response.quantities.history.coverage.reasonCodes], translate),
    },
    series: {
      points: response.holdings.points.map((point) => ({ day: point.day, units: point.units })),
      reasons: reasonsOf(response.holdings.coverage.reasonCodes, translate),
    },
    monthly: {
      rows: response.monthly.rows.map((row) => ({
        month: row.month,
        rewardsUsd: usd(row.rewardsUsd, locale),
        rewardsUnits: units.plain(row.rewardsUnits),
        withdrawalsUsd: usd(row.withdrawalsUsd, locale),
        withdrawalsUnits: units.plain(row.withdrawalsUnits),
        mark: row.capitalWithdrawal ? translate(key("capitalWithdrawal")) : null,
        notes: [
          ...(row.excludedRewardsUsd ? [translate(key("excludedRewards"), { usd: usd(row.excludedRewardsUsd, locale) })] : []),
          ...(row.unresolvedRewardsUsd ? [translate(key("unresolvedRewards"), { usd: usd(row.unresolvedRewardsUsd, locale) })] : []),
        ],
        reasons: reasonsOf(row.coverage.reasonCodes, translate),
      })),
    },
    breakdown: {
      items: [
        { key: "start", label: label("start"), value: units.plain(result.startUnits) },
        { key: "end", label: label("end"), value: units.plain(result.endUnits) },
        { key: "contributed", label: label("contributed"), value: units.plain(result.contributedUnits) },
        { key: "unsignedContributed", label: label("unsignedContributed"), value: units.plain(result.unsignedContributedUnits) },
        { key: "withdrawn", label: label("withdrawn"), value: units.plain(result.withdrawnUnits) },
        { key: "result", label: label("strategyResult"), value: units.signed(result.resultUnits) },
      ],
      reasons: reasonsOf(result.coverage.reasonCodes, translate),
    },
    shadow: {
      items: [
        { key: "walletValue", label: label("walletValue"), value: units.plain(shadow.walletUnits) },
        { key: "shadowValue", label: label("shadowValue"), value: units.plain(shadow.shadowUnits) },
        { key: "difference", label: label("difference"), value: units.signed(shadow.differenceUnits) },
        { key: "walletValueUsd", label: label("walletValueUsd"), value: usd(shadow.walletValueUsd, locale) },
        { key: "shadowValueUsd", label: label("shadowValueUsd"), value: usd(shadow.shadowValueUsd, locale) },
        { key: "differenceUsd", label: label("differenceUsd"), value: signedUsd(shadow.differenceUsd, locale) },
      ],
      reasons: reasonsOf(shadow.coverage.reasonCodes, translate),
    },
  };
}
