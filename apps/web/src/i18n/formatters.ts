import type { MoneyValue } from "@/server/money/money-value";

export type TokenFormatOptions = {
  minimumFractionDigits?: number;
  maximumFractionDigits?: number;
};

export function formatUsd(value: number, locale: string): string {
  return new Intl.NumberFormat(locale, {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(value);
}

/** A unit price, with the precision a sub-dollar token price needs. */
export function formatTokenPriceUsd(value: number, locale: string): string {
  return new Intl.NumberFormat(locale, {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: 4,
    maximumFractionDigits: 4,
  }).format(value);
}

export function formatCompactUsd(value: number, locale: string): string {
  return new Intl.NumberFormat(locale, {
    style: "currency",
    currency: "USD",
    notation: "compact",
    maximumFractionDigits: 1,
  }).format(value);
}

export function formatSignedUsd(value: number, locale: string): string {
  return new Intl.NumberFormat(locale, {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
    signDisplay: "exceptZero",
  }).format(value);
}

export function formatTokenAmount(
  value: number,
  locale: string,
  options: TokenFormatOptions = {},
): string {
  return new Intl.NumberFormat(locale, {
    minimumFractionDigits: options.minimumFractionDigits ?? 0,
    maximumFractionDigits: options.maximumFractionDigits ?? 6,
  }).format(value);
}

export function formatNumber(
  value: number,
  locale: string,
  options: Intl.NumberFormatOptions = {},
): string {
  return new Intl.NumberFormat(locale, options).format(value);
}

export function formatUnit(
  value: number,
  locale: string,
  unit: Intl.NumberFormatOptions["unit"],
  options: Omit<Intl.NumberFormatOptions, "style" | "unit"> = {},
): string {
  return new Intl.NumberFormat(locale, {
    style: "unit",
    unit,
    ...options,
  }).format(value);
}

export function formatPercent(value: number, locale: string): string {
  return new Intl.NumberFormat(locale, {
    style: "percent",
    maximumFractionDigits: 2,
  }).format(value);
}

export function formatPercentPoints(value: number, locale: string): string {
  return `${new Intl.NumberFormat(locale, {
    maximumFractionDigits: 2,
  }).format(value)}%`;
}

export function formatSignedPercent(value: number, locale: string): string {
  return new Intl.NumberFormat(locale, {
    style: "percent",
    maximumFractionDigits: 2,
    signDisplay: "exceptZero",
  }).format(value);
}

export function formatDateTime(value: Date | string, locale: string): string {
  return new Intl.DateTimeFormat(locale, {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(new Date(value));
}

export function formatDate(value: Date | string, locale: string): string {
  return new Intl.DateTimeFormat(locale, {
    dateStyle: "medium",
  }).format(new Date(value));
}

export function formatDateParts(
  value: Date | string,
  locale: string,
  options: Intl.DateTimeFormatOptions,
): string {
  return new Intl.DateTimeFormat(locale, options).format(new Date(value));
}

export function formatDayRange(startDayUtc: string | null, endDayUtc: string | null, locale: string): string | null {
  if (!startDayUtc || !endDayUtc) {
    return null;
  }

  const start = formatDate(`${startDayUtc}T00:00:00.000Z`, locale);
  const end = formatDate(`${endDayUtc}T00:00:00.000Z`, locale);

  return `${start} - ${end}`;
}

export function formatRelativeTime(value: Date | string, locale: string): string {
  const now = Date.now();
  const then = new Date(value).getTime();
  const diffSeconds = Math.round((then - now) / 1000);

  const rtf = new Intl.RelativeTimeFormat(locale, { numeric: "auto" });

  if (Math.abs(diffSeconds) < 60) return rtf.format(diffSeconds, "second");

  const diffMinutes = Math.round(diffSeconds / 60);
  if (Math.abs(diffMinutes) < 60) return rtf.format(diffMinutes, "minute");

  const diffHours = Math.round(diffMinutes / 60);
  if (Math.abs(diffHours) < 24) return rtf.format(diffHours, "hour");

  const diffDays = Math.round(diffHours / 24);
  return rtf.format(diffDays, "day");
}

export function formatCompactNumber(value: number, locale: string): string {
  return new Intl.NumberFormat(locale, {
    notation: "compact",
    maximumFractionDigits: 2,
  }).format(value);
}

export function formatCompactAxisNumber(value: number, locale: string): string {
  const absValue = Math.abs(value);

  if (absValue >= 1_000_000) {
    return `${new Intl.NumberFormat(locale, {
      maximumFractionDigits: absValue >= 10_000_000 ? 0 : 1,
    }).format(value / 1_000_000)}M`;
  }

  if (absValue >= 1_000) {
    return `${new Intl.NumberFormat(locale, {
      maximumFractionDigits: absValue >= 100_000 ? 0 : 1,
    }).format(value / 1_000)}k`;
  }

  return new Intl.NumberFormat(locale, {
    maximumFractionDigits: 0,
  }).format(value);
}

function finiteNumber(value: string | number | null | undefined) {
  if (value === null || value === undefined || value === "") return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

/** Display form of a USD value as stored or computed; an unknown one is never shown as zero. */
export function formatUsdValue(value: string | number | null | undefined, locale: string, fallback: string): string {
  const parsed = finiteNumber(value);
  return parsed === null ? fallback : formatUsd(parsed, locale);
}

/** Display form of a token quantity already scaled by its decimals. */
export function formatDecimalAmount(
  value: string | number | null | undefined,
  locale: string,
  fallback: string,
  options: TokenFormatOptions = {},
): string {
  const parsed = finiteNumber(value);
  return parsed === null ? fallback : formatTokenAmount(parsed, locale, options);
}

/**
 * A stored decimal with every significant digit, for comparisons where rounding
 * would hide a difference. Grouping and separators follow the locale.
 */
export function formatExactDecimalAmount(value: string | null | undefined, locale: string, fallback: string): string {
  const match = value ? /^(-)?(\d+)(?:\.(\d+))?$/.exec(value.trim()) : null;
  if (!match) return fallback;
  const [, minus, integer, fraction = ""] = match;
  const format = new Intl.NumberFormat(locale, { maximumFractionDigits: 0 });
  const separator = new Intl.NumberFormat(locale).formatToParts(1.5).find((part) => part.type === "decimal")?.value ?? ".";
  const digits = fraction.replace(/0+$/, "");
  const zero = BigInt(integer) === 0n && digits.length === 0;
  return `${minus && !zero ? "-" : ""}${format.format(BigInt(integer))}${digits ? `${separator}${digits}` : ""}`;
}

/** The one display form of a token amount and its value. */
export function formatMoney(money: MoneyValue | undefined, locale: string, fallback: string, options: TokenFormatOptions = {}) {
  const smallest = 10 ** -(options.maximumFractionDigits ?? 6);
  const parsed = Number(money?.amount);
  return {
    amount: parsed > 0 && parsed < smallest
      ? `<${formatTokenAmount(smallest, locale, { maximumFractionDigits: options.maximumFractionDigits ?? 6 })}`
      : formatDecimalAmount(money?.amount, locale, fallback, options),
    usd: formatUsdValue(money?.usd, locale, fallback),
  };
}
