import { NextResponse } from "next/server";
import { z } from "zod";

import { assertAuthenticatedWallet } from "@/server/auth/walletAuth";
import { getOverviewErrorResponse, parseOverviewRequest } from "@/server/overview/overview.route";
import { assertSupportedChain } from "@/server/chains";

import { referencePriceToken, USD_REFERENCE } from "./underlying-assets";
import { writeReferenceKey } from "./wallet-result.repository";
import { getWalletResult, type WalletResultResponse } from "./wallet-result.service";

const UNAUTHORIZED = "WALLET_RESULT_REQUEST_FAILED:UNAUTHORIZED";
const NO_STORE = { "Cache-Control": "no-store" };

const unauthorized = (error: unknown) => error instanceof Error && error.message === UNAUTHORIZED;

type GetDeps = { getResult?: (input: { walletAddress: string; chainId: number; range: WalletResultResponse["range"] }) => Promise<WalletResultResponse> };

/**
 * `GET /api/wallet/overview/wallet-result?walletAddress=&chainId=&range=` (spec 022). Only the
 * session's wallet may be read: the current quantities spend the project's RPC quota.
 */
export async function handleWalletResultRequest(request: Request, deps: GetDeps = {}) {
  try {
    const payload = parseOverviewRequest(request);
    await assertAuthenticatedWallet(payload.walletAddress, UNAUTHORIZED);
    return NextResponse.json(await (deps.getResult ?? getWalletResult)(payload), { headers: NO_STORE });
  } catch (error) {
    if (unauthorized(error)) return NextResponse.json({ code: "UNAUTHORIZED" }, { status: 401 });
    return getOverviewErrorResponse(error);
  }
}

const updateSchema = z.object({
  walletAddress: z.string().regex(/^0x[a-fA-F0-9]{40}$/).transform((value) => value.toLowerCase()),
  chainId: z.number().int().positive(),
  assetKey: z.string().min(1).max(64),
}).strict();

type PostDeps = { write?: (input: { walletAddress: string; chainId: number; assetKey: string }) => Promise<void> };

/**
 * `POST /api/wallet/overview/wallet-result/reference-asset`: stores the reference asset choice per
 * wallet and chain. It must be USD or an asset whose stored price the chain can read.
 */
export async function handleReferenceAssetUpdate(request: Request, deps: PostDeps = {}) {
  const parsed = updateSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ code: "VALIDATION_FAILED", details: parsed.error.issues }, { status: 400 });
  const { walletAddress, chainId, assetKey } = parsed.data;
  try {
    await assertAuthenticatedWallet(walletAddress, UNAUTHORIZED);
    assertSupportedChain(chainId);
    if (assetKey !== USD_REFERENCE && referencePriceToken(chainId, assetKey) === null) {
      return NextResponse.json({ code: "VALIDATION_FAILED", details: [{ path: ["assetKey"], message: "UNPRICEABLE_REFERENCE_ASSET" }] }, { status: 400 });
    }
    await (deps.write ?? writeReferenceKey)({ walletAddress, chainId, assetKey });
    return NextResponse.json({ assetKey }, { headers: NO_STORE });
  } catch (error) {
    if (unauthorized(error)) return NextResponse.json({ code: "UNAUTHORIZED" }, { status: 401 });
    return getOverviewErrorResponse(error);
  }
}
