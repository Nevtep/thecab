import { resolveCabTokenIcon } from "@/design-system/tokens/tokenAssets";
import type { ActivityResponse } from "@/server/activity/activity.types";

export function mapActivityResponseToViewModel(response: ActivityResponse): ActivityResponse {
  return {
    ...response,
    walletAddress: response.walletAddress.toLowerCase(),
    events: response.events,
  };
}

/** Stored summaries read "action:asset"; the screen translates the action and names known tokens. */
export function describeActivitySummary(summary: string, token: { chainId: number; tokenAddress: string | null }) {
  const match = /^([a-z_]+):(.+)$/.exec(summary);
  if (!match) return null;
  const [, action, asset] = match;
  const symbol = asset.startsWith("0x") && token.tokenAddress
    ? resolveCabTokenIcon({ chainId: token.chainId, tokenAddress: token.tokenAddress }).matchedSymbol
    : null;
  return { action, asset: symbol ?? asset };
}

export type ActivityActionSegment = { id: string; value: number; colorIndex: number };

/**
 * Segments of the action donut, also used as its legend so both name the same slices.
 * With more actions than colors, the smallest are added into one "other" segment, so the
 * segments still add up to the event total shown in the center.
 */
export function activityActionSegments(
  breakdown: Array<{ id: string; value: number }>,
  colorCount: number,
): ActivityActionSegment[] {
  const fits = breakdown.length <= colorCount;
  const shown = fits ? breakdown : breakdown.slice(0, colorCount - 1);
  const segments = shown.map((entry, index) => ({ id: entry.id, value: entry.value, colorIndex: index }));
  if (fits) return segments;
  const rest = breakdown.slice(colorCount - 1).reduce((sum, entry) => sum + entry.value, 0);
  return [...segments, { id: "other", value: rest, colorIndex: colorCount - 1 }];
}
