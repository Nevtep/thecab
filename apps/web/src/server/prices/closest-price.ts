/**
 * The read rule of the price history: a moment is valued with the valid price
 * closest to it in time, whatever its resolution.
 */

type Timed = { pricedAt: Date };

export function closestPrice<T extends Timed>(rows: readonly T[], at: Date, maxDistanceMs = Number.POSITIVE_INFINITY) {
  let best: T | null = null;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (const row of rows) {
    const distance = Math.abs(row.pricedAt.getTime() - at.getTime());
    if (distance > maxDistanceMs || distance >= bestDistance) continue;
    best = row;
    bestDistance = distance;
  }
  return best;
}

/**
 * Same rule for readers that carry the last earlier price forward: a later price
 * wins only when it is nearer, and nothing is valued before the first price.
 * Rows are ordered by time.
 */
export function closestToLatestEarlier<T extends Timed>(rows: readonly T[], at: Date) {
  let low = 0;
  let high = rows.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (rows[middle]!.pricedAt.getTime() <= at.getTime()) low = middle + 1;
    else high = middle;
  }
  let index = low - 1;
  // Of several prices of one instant the first wins, as in `closestPrice`.
  while (index > 0 && rows[index - 1]!.pricedAt.getTime() === rows[index]!.pricedAt.getTime()) index -= 1;
  const earlier = rows[index];
  if (!earlier) return null;
  const later = rows[low];
  return later && later.pricedAt.getTime() - at.getTime() < at.getTime() - earlier.pricedAt.getTime() ? later : earlier;
}
