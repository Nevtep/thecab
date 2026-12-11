import { redirect } from "next/navigation";

import { decodeSegment, toSearchParams } from "@/features/positions/legacyRoutes";
import { legacyStrategyDetailTarget } from "@/features/positions/positions.navigation";

/** Spec 019 FR-023: a strategy detail is now the detail of its position. */
export default async function StrategyDetailPage(input: {
  params: Promise<{ strategyId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { strategyId } = await input.params;
  redirect(legacyStrategyDetailTarget(decodeSegment(strategyId), toSearchParams(await input.searchParams)));
}
