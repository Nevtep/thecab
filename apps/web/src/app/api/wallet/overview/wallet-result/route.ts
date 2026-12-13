import { handleWalletResultRequest } from "@/server/overview/wallet-result/wallet-result.route";

export async function GET(request: Request) {
  return handleWalletResultRequest(request);
}
