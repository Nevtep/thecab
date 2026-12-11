import { handlePositionsListRequest } from "@/server/positions/positions.route";

export async function GET(request: Request) {
  return handlePositionsListRequest(request);
}
