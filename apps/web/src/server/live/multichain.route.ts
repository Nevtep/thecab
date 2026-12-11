import { NextResponse } from "next/server";
import { z } from "zod";

import { getWalletChainHoldings, type WalletChainHoldings } from "./multichain";

const querySchema = z.object({
  walletAddress: z.string().regex(/^0x[a-fA-F0-9]{40}$/).transform((value) => value.toLowerCase()),
});

type Deps = { getHoldings?: (input: { walletAddress: string }) => Promise<WalletChainHoldings> };

/** `GET /api/wallet/chains?walletAddress=`: positions and locks on every supported chain (F6-T4). */
export async function handleWalletChainsRequest(request: Request, deps: Deps = {}) {
  const parsed = querySchema.safeParse({ walletAddress: new URL(request.url).searchParams.get("walletAddress") });
  if (!parsed.success) {
    return NextResponse.json({ code: "VALIDATION_FAILED", details: parsed.error.issues }, { status: 400 });
  }
  try {
    return NextResponse.json(await (deps.getHoldings ?? getWalletChainHoldings)(parsed.data));
  } catch {
    return NextResponse.json({ code: "WALLET_CHAINS_FAILED" }, { status: 500 });
  }
}
