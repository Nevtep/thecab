import { getRecentOverviewProtocolPositions } from "@/server/overview/getRecentOverview";
import { assertNoProviderLeakage, sanitizeOverviewResponse } from "@/server/overview/overview.route";
import { handleWalletScopedOverviewRequest } from "@/server/overview/walletScoped.route";

export async function GET(request: Request) {
  return handleWalletScopedOverviewRequest(request, async (payload) =>
    assertNoProviderLeakage(sanitizeOverviewResponse(await getRecentOverviewProtocolPositions(payload))),
  );
}
