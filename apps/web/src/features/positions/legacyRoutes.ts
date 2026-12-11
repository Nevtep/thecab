/** Turns the search params a Next.js page receives into URLSearchParams (repeated keys keep their first value). */
export function toSearchParams(input: Record<string, string | string[] | undefined>) {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(input)) {
    const first = Array.isArray(value) ? value[0] : value;
    if (first !== undefined) params.set(key, first);
  }
  return params;
}

/** A route segment, decoded once; a segment that is not valid percent-encoding is kept as it came. */
export function decodeSegment(value: string) {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}
