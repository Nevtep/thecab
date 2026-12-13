import { handleRebalanceContextRequest } from "@/server/rebalance/context.route";

export async function GET(request: Request) {
  return handleRebalanceContextRequest(request);
}
