import { redirect } from "next/navigation";

import { toSearchParams } from "@/features/positions/legacyRoutes";
import { legacyDepositsListTarget } from "@/features/positions/positions.navigation";

/** Spec 019 FR-023: the Deposits screen is now the Positions view filtered to deposits. */
export default async function DepositsPage(input: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  redirect(legacyDepositsListTarget(toSearchParams(await input.searchParams)));
}
