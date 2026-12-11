import { NextResponse } from "next/server";
import { z } from "zod";

import { assertAuthenticatedWallet } from "@/server/auth/walletAuth";
import { getDepositDetail, getDepositsList } from "@/server/deposits/deposits.service";
import type { DepositSummaryView } from "@/server/deposits/deposits.types";
import { multicall, readLatestBlock } from "@/server/live/multicall";
import { getLiveSnapshot, type LiveSnapshotResult } from "@/server/live/snapshot";
import { readPrices } from "@/server/prices/price-store";

import { readDecision, type DecisionError, type DecisionView } from "./decision.service";
import { readRebalanceState } from "./state";

const querySchema = z.object({
  walletAddress: z.string().regex(/^0x[a-fA-F0-9]{40}$/).transform((value) => value.toLowerCase()),
  chainId: z.coerce.number().int().positive(),
  tokenId: z.string().regex(/^\d{1,78}$/).transform((value) => BigInt(value)),
  depositId: z.string().min(1).max(200),
  /** Distance of the widened option's near edge past the price, in percent (FR-006, user-chosen). */
  widenPct: z.coerce.number().min(0.1).max(50).default(2),
});

const UNAUTHORIZED = "REBALANCE_DECISION_REQUEST_FAILED:UNAUTHORIZED";
const QUOTE_REASONS = { unavailable: "quote_price_unavailable", stale: "quote_price_stale" } as const;

type Input = z.infer<typeof querySchema>;
type ServiceInput = Omit<Input, "widenPct"> & { widenDistancePct: number };
type Deps = { readDecision?: (input: ServiceInput) => Promise<DecisionView | DecisionError> };

/** A token's USD price from a fresh live read only; a stale copy or a missing price is never used. */
export function liveTokenUsd(result: LiveSnapshotResult | null, tokenAddress: string) {
  if (!result || result.status === "unavailable") return { usd: null, reasonCodes: [QUOTE_REASONS.unavailable] };
  if (result.status === "stale") return { usd: null, reasonCodes: [QUOTE_REASONS.stale] };
  const price = result.snapshot.tokenInfo?.[tokenAddress.toLowerCase()]?.price?.usd ?? null;
  return typeof price === "number" && Number.isFinite(price) && price > 0
    ? { usd: price, reasonCodes: [] }
    : { usd: null, reasonCodes: [QUOTE_REASONS.unavailable] };
}

async function closedPoolDeposits(input: { chainId: number; walletAddress: string; poolId: string }) {
  const rows: DepositSummaryView[] = [];
  for (let page = 1; ; page += 1) {
    const response = await getDepositsList({
      ...input,
      status: "closed",
      startDayUtc: null,
      endDayUtc: null,
      returnSign: "all",
      sort: "openedAt",
      direction: "desc",
      page,
      pageSize: 100,
    });
    rows.push(...response.items);
    if (!response.page.hasMore) return rows;
  }
}

function defaultReadDecision(input: ServiceInput) {
  return readDecision(input, {
    readState: async (stateInput) => {
      const { number: block } = await readLatestBlock(stateInput.chainId);
      return readRebalanceState({ ...stateInput, block }, {
        read: (calls) => multicall({ chainId: stateInput.chainId, calls, block, alone: true }),
      });
    },
    readDeposit: async (depositInput) => (await getDepositDetail(depositInput)).deposit,
    readClosedPoolDeposits: closedPoolDeposits,
    readPrices: ({ resolution, ...priceInput }) => readPrices({ ...priceInput, resolutions: [resolution] }),
    readTokenUsd: async ({ chainId, walletAddress, tokenAddress }) =>
      liveTokenUsd(await getLiveSnapshot({ chainId, walletAddress }).catch(() => null), tokenAddress),
    now: () => new Date(),
  });
}

/** `GET /api/rebalance/decision` (spec 020): the out-of-range decision panel of one open deposit. Read only. */
export async function handleRebalanceDecisionRequest(request: Request, deps: Deps = {}) {
  const parsed = querySchema.safeParse(Object.fromEntries(new URL(request.url).searchParams));
  if (!parsed.success) {
    return NextResponse.json({ code: "VALIDATION_FAILED", details: parsed.error.issues }, { status: 400 });
  }
  const { widenPct, ...rest } = parsed.data;
  try {
    await assertAuthenticatedWallet(rest.walletAddress, UNAUTHORIZED);
    const view = await (deps.readDecision ?? defaultReadDecision)({ ...rest, widenDistancePct: widenPct / 100 });
    if (view.status === "error") return NextResponse.json({ code: view.code }, { status: 422 });
    return NextResponse.json(view);
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    if (message === UNAUTHORIZED || message.startsWith("DEPOSITS_REQUEST_FAILED:UNAUTHORIZED")) {
      return NextResponse.json({ code: "UNAUTHORIZED" }, { status: 401 });
    }
    if (message.startsWith("DEPOSITS_REQUEST_FAILED:DEPOSIT_NOT_FOUND")) {
      return NextResponse.json({ code: "DEPOSIT_NOT_FOUND" }, { status: 404 });
    }
    if (message.startsWith("DEPOSITS_REQUEST_FAILED:ANALYSIS_REQUIRED")) {
      return NextResponse.json({ code: "ANALYSIS_REQUIRED" }, { status: 423 });
    }
    return NextResponse.json({ code: "REBALANCE_DECISION_FAILED" }, { status: 500 });
  }
}
