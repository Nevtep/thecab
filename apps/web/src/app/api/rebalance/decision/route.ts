import { handleRebalanceDecisionRequest } from "@/server/rebalance/decision.route";

export async function GET(request: Request) {
  return handleRebalanceDecisionRequest(request);
}
