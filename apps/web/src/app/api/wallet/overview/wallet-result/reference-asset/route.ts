import { handleReferenceAssetUpdate } from "@/server/overview/wallet-result/wallet-result.route";

export async function POST(request: Request) {
  return handleReferenceAssetUpdate(request);
}
