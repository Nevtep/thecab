import { handleRebalancePlanRequest } from "@/server/rebalance/plan.route";

export async function POST(request: Request) {
  return handleRebalancePlanRequest(request);
}
