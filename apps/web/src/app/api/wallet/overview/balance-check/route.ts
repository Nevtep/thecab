import { NextResponse } from "next/server";

import { getBalanceCheck } from "@/server/overview/balanceCheck";
import { getOverviewErrorResponse, parseOverviewRequest } from "@/server/overview/overview.route";

export async function GET(request: Request) {
  try {
    const payload = parseOverviewRequest(request);
    return NextResponse.json({ balanceCheck: await getBalanceCheck(payload) });
  } catch (error) {
    return getOverviewErrorResponse(error);
  }
}
