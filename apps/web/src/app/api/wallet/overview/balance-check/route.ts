import { getBalanceCheck } from "@/server/overview/balanceCheck";
import { handleWalletScopedOverviewRequest } from "@/server/overview/walletScoped.route";

export async function GET(request: Request) {
  return handleWalletScopedOverviewRequest(request, async (payload) => ({ balanceCheck: await getBalanceCheck(payload) }));
}
