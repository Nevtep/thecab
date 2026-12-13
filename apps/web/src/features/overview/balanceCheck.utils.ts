import { formatExactDecimalAmount } from "@/i18n/formatters";

type BalanceCheckAmountLabels = {
  unavailable: string;
  /** Labels an amount shown in the token's smallest unit. */
  rawUnits: (amount: string) => string;
};

/**
 * One balance check amount, exact. Without token decimals the raw amount is still
 * shown, labelled as raw units: missing metadata is not an unreadable balance.
 */
export function formatBalanceCheckAmount(
  amount: { decimal: string | null; raw: string | null },
  locale: string,
  labels: BalanceCheckAmountLabels,
) {
  if (amount.decimal !== null) return formatExactDecimalAmount(amount.decimal, locale, labels.unavailable);
  if (amount.raw === null) return labels.unavailable;
  const raw = formatExactDecimalAmount(amount.raw, locale, "");
  return raw ? labels.rawUnits(raw) : labels.unavailable;
}
