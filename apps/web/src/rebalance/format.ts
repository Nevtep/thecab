/** A number rounded to significant digits, without trimming zeros that carry value (100000, 1e-10). */
export function formatSignificant(value: number, digits = 6): string {
  if (!Number.isFinite(value)) return "—";
  return String(Number(value.toPrecision(digits)));
}
