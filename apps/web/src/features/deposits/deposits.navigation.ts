import { SUPPORTED_CHAIN_ID } from "@/wallet/supportedChains";

export function getStrategiesListHref(chainId = SUPPORTED_CHAIN_ID): string {
  return `/strategies?chainId=${chainId}`;
}

export function getStrategyDetailHref(strategyId: string, chainId = SUPPORTED_CHAIN_ID): string {
  return `/strategies/${encodeURIComponent(strategyId)}?chainId=${chainId}`;
}

export function buildDepositsPoolHref(input: { chainId: number; poolId: string }) {
  const params = new URLSearchParams({
    chainId: String(input.chainId),
    pool: input.poolId,
  });
  return `/deposits?${params.toString()}`;
}

/** The position cockpit (spec 020 FR-011) of a deposit, at one of its sections. */
export function buildPositionCockpitHref(input: { depositId: string; section: "status" | "market" | "options" }) {
  return `/deposits/${encodeURIComponent(input.depositId)}#decision-${input.section}`;
}

/** The cockpit section element id a `#decision-*` fragment points to, or null for any other fragment. */
export function cockpitSectionFromHash(hash: string) {
  const match = /^#(decision-(?:status|market|options))$/.exec(hash);
  return match ? match[1]! : null;
}
