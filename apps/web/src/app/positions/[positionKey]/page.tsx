import { decodeSegment } from "@/features/positions/legacyRoutes";
import { safeReturnTo } from "@/features/positions/positions.navigation";
import { PositionDetailContainer } from "@/features/positions/PositionDetail.container";

/** Full-screen detail of one position (spec 019 FR-024), with the same content as the panel. */
export default async function PositionDetailPage(input: {
  params: Promise<{ positionKey: string }>;
  searchParams?: Promise<{ returnTo?: string | string[] }>;
}) {
  const { positionKey } = await input.params;
  const searchParams = input.searchParams ? await input.searchParams : {};
  return (
    <div id="position-detail-content">
      <PositionDetailContainer positionKey={decodeSegment(positionKey)} backHref={safeReturnTo(searchParams.returnTo) ?? "/positions"} />
    </div>
  );
}
