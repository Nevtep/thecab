import { handleRebalanceDecisionBadgesRequest } from "@/server/rebalance/decision.route";

export async function GET(request: Request) {
  return handleRebalanceDecisionBadgesRequest(request);
}
