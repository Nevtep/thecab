import { NextResponse } from "next/server";

import { assertAuthenticatedWallet } from "@/server/auth/walletAuth";

import { getOverviewErrorResponse, parseOverviewRequest } from "./overview.route";

const UNAUTHORIZED = "WALLET_OVERVIEW_REQUEST_FAILED:UNAUTHORIZED";
const NO_STORE = { "Cache-Control": "no-store" };

type OverviewPayload = ReturnType<typeof parseOverviewRequest>;

/**
 * A wallet-scoped Overview read: only the session's wallet may be read, because it exposes the
 * wallet's stored accounting and spends the project's RPC quota (same rule as wallet-result).
 */
export async function handleWalletScopedOverviewRequest(request: Request, read: (payload: OverviewPayload) => Promise<unknown>) {
  try {
    const payload = parseOverviewRequest(request);
    await assertAuthenticatedWallet(payload.walletAddress, UNAUTHORIZED);
    return NextResponse.json(await read(payload), { headers: NO_STORE });
  } catch (error) {
    if (error instanceof Error && error.message === UNAUTHORIZED) return NextResponse.json({ code: "UNAUTHORIZED" }, { status: 401 });
    return getOverviewErrorResponse(error);
  }
}
