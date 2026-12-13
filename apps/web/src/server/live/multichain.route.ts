import { NextResponse } from "next/server";
import { z } from "zod";

import { assertAuthenticatedWallet } from "@/server/auth/walletAuth";

import { getWalletChainHoldings, type WalletChainHoldings } from "./multichain";

const querySchema = z.object({
  walletAddress: z.string().regex(/^0x[a-fA-F0-9]{40}$/).transform((value) => value.toLowerCase()),
});

const UNAUTHORIZED = "WALLET_CHAINS_REQUEST_FAILED:UNAUTHORIZED";

type Deps = { getHoldings?: (input: { walletAddress: string }) => Promise<WalletChainHoldings> };

/** `GET /api/wallet/chains?walletAddress=`: positions and locks on every supported chain (F6-T4). */
export async function handleWalletChainsRequest(request: Request, deps: Deps = {}) {
  const parsed = querySchema.safeParse({ walletAddress: new URL(request.url).searchParams.get("walletAddress") });
  if (!parsed.success) {
    return NextResponse.json({ code: "VALIDATION_FAILED", details: parsed.error.issues }, { status: 400 });
  }
  // Only the wallet of the session may be read: live reads spend the project's RPC quota.
  try {
    await assertAuthenticatedWallet(parsed.data.walletAddress, UNAUTHORIZED);
    return NextResponse.json(await (deps.getHoldings ?? getWalletChainHoldings)(parsed.data));
  } catch (error) {
    if (error instanceof Error && error.message === UNAUTHORIZED) {
      return NextResponse.json({ code: "UNAUTHORIZED" }, { status: 401 });
    }
    return NextResponse.json({ code: "WALLET_CHAINS_FAILED" }, { status: 500 });
  }
}
