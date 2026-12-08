/** Exact decimal sums over the strings the accounting stores; no binary floating point. */
const DECIMAL = /^(-?)(\d*)(?:\.(\d*))?(?:e([+-]?\d+))?$/i;

type Decimal = { units: bigint; scale: number };

function parse(value: string): Decimal | null {
  const match = DECIMAL.exec(value.trim());
  if (!match || (!match[2] && !match[3])) return null;
  const [, sign, whole = "", fraction = "", exponent = "0"] = match;
  const scale = fraction.length - Number(exponent);
  const units = BigInt(`${whole}${fraction}` || "0") * (scale < 0 ? 10n ** BigInt(-scale) : 1n);
  return { units: sign ? -units : units, scale: Math.max(scale, 0) };
}

function format({ units, scale }: Decimal) {
  const digits = (units < 0n ? -units : units).toString().padStart(scale + 1, "0");
  const whole = digits.slice(0, digits.length - scale);
  const fraction = digits.slice(digits.length - scale).replace(/0+$/, "");
  return `${units < 0n ? "-" : ""}${whole}${fraction ? `.${fraction}` : ""}`;
}

function combine(left: string, right: string | null, sign: 1n | -1n) {
  const a = parse(left);
  const b = right ? parse(right) : null;
  if (!a || !b) return left;
  const scale = Math.max(a.scale, b.scale);
  const lift = (value: Decimal) => value.units * 10n ** BigInt(scale - value.scale);
  return format({ units: lift(a) + sign * lift(b), scale });
}

export const addDecimal = (left: string, right: string | null) => combine(left, right, 1n);
export const subtractDecimal = (left: string, right: string | null) => combine(left, right, -1n);

/** Exact sum; a missing or non-numeric value adds nothing, as the stored columns allow. */
export const sumDecimals = (values: Iterable<string | number | null | undefined>) => {
  let total = "0";
  for (const value of values) {
    if (value !== null && value !== undefined && value !== "") total = addDecimal(total, String(value));
  }
  return total;
};

/** Total of USD numbers without accumulated binary drift. */
export const sumUsd = (values: number[]) => Number(sumDecimals(values));
