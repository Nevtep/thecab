import { handleWalletChainsRequest } from "@/server/live/multichain.route";

export async function GET(request: Request) {
  return handleWalletChainsRequest(request);
}
