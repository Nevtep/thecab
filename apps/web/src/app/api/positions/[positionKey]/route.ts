import { handlePositionDetailRequest } from "@/server/positions/positions.route";

export async function GET(request: Request, ctx: { params: Promise<{ positionKey: string }> }) {
  const { positionKey } = await ctx.params;
  return handlePositionDetailRequest(request, positionKey);
}
