import { redirect } from "next/navigation";

import { toSearchParams } from "@/features/positions/legacyRoutes";
import { legacyStrategiesListTarget } from "@/features/positions/positions.navigation";

/** Spec 019 FR-023: the Strategies screen is now the Positions view filtered to strategies. */
export default async function StrategiesPage(input: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  redirect(legacyStrategiesListTarget(toSearchParams(await input.searchParams)));
}
