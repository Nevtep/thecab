import { redirect } from "next/navigation";

import { decodeSegment, toSearchParams } from "@/features/positions/legacyRoutes";
import { legacyDepositDetailTarget } from "@/features/positions/positions.navigation";

/** Spec 019 FR-023: a deposit detail is now the detail of its position. */
export default async function DepositDetailPage(input: {
  params: Promise<{ depositId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { depositId } = await input.params;
  redirect(legacyDepositDetailTarget(decodeSegment(depositId), toSearchParams(await input.searchParams)));
}
