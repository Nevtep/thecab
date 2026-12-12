import { redirect } from "next/navigation";

import { decodeSegment, toSearchParams } from "@/features/positions/legacyRoutes";
import { legacyChainId, legacyStrategyDetailTarget } from "@/features/positions/positions.navigation";
import { readLegacyStrategyExposures } from "@/server/positions/legacyStrategyExposures";

/** Spec 019 FR-023: a strategy detail is now the detail of its position, resolved against the wallet's exposures. */
export default async function StrategyDetailPage(input: {
  params: Promise<{ strategyId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { strategyId } = await input.params;
  const old = toSearchParams(await input.searchParams);
  const exposures = await readLegacyStrategyExposures({ chainId: legacyChainId(old) });
  redirect(legacyStrategyDetailTarget(decodeSegment(strategyId), old, exposures));
}
