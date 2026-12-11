import { NextResponse } from "next/server";

import { getPortfolioAeroBreakEven } from "@/server/overview/aeroBreakEven";
import { getOverviewErrorResponse, parseOverviewRequest } from "@/server/overview/overview.route";

export async function GET(request: Request) {
  try {
    const payload = parseOverviewRequest(request);
    return NextResponse.json(await getPortfolioAeroBreakEven(payload));
  } catch (error) {
    return getOverviewErrorResponse(error);
  }
}
