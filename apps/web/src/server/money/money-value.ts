import { formatRawTokenAmount } from "@/server/tokens/token-amounts";

/**
 * The one shape of a token amount in a DataView response. `amount` is already
 * scaled by the token decimals; raw units are never an amount.
 */
export type MoneyValue = {
  amountRaw: string | null;
  decimals: number | null;
  amount: string | null;
  usd: string | null;
  usdStatus: "priced" | "unavailable";
  coverage: "full" | "partial" | "unavailable";
  reasonCodes: string[];
};

export type MoneyInput = {
  amountRaw?: string | null;
  decimals?: number | null;
  /** A scaled amount already stored with the row. */
  amount?: string | number | null;
  usd?: string | number | null;
  assetType?: string | null;
};

const text = (value: string | number | null | undefined) => (
  value === null || value === undefined || value === "" || !Number.isFinite(Number(value)) ? null : String(value)
);

export function toMoneyValue(input: MoneyInput): MoneyValue {
  const amountRaw = input.amountRaw ?? null;
  const decimals = input.decimals ?? null;
  const amount = text(input.amount) ?? formatRawTokenAmount({ amountRaw, tokenDecimals: decimals, assetType: input.assetType });
  const usd = text(input.usd);
  return {
    amountRaw,
    decimals,
    amount,
    usd,
    usdStatus: usd === null ? "unavailable" : "priced",
    coverage: amount !== null && usd !== null ? "full" : amount === null && usd === null ? "unavailable" : "partial",
    reasonCodes: [...(amount === null ? ["unknownTokenDecimals"] : []), ...(usd === null ? ["missingTokenPrice"] : [])],
  };
}

/** A lifecycle token movement with its money shape. */
export function withDeltaMoney<Delta extends { amountRaw: string; amountFormatted: string | null; usdValue: number | null }>(delta: Delta) {
  return { ...delta, money: toMoneyValue({ amountRaw: delta.amountRaw, amount: delta.amountFormatted, usd: delta.usdValue }) };
}
