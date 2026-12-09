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
