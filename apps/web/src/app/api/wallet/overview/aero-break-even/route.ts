import { getPortfolioAeroBreakEven } from "@/server/overview/aeroBreakEven";
import { handleWalletScopedOverviewRequest } from "@/server/overview/walletScoped.route";

export async function GET(request: Request) {
  return handleWalletScopedOverviewRequest(request, (payload) => getPortfolioAeroBreakEven(payload));
}
