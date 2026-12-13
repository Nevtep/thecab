import { NextResponse } from "next/server";
import { z } from "zod";

import { assertAuthenticatedWallet } from "@/server/auth/walletAuth";
import { getDepositDetail, getDepositsList } from "@/server/deposits/deposits.service";
import type { DepositSummaryView } from "@/server/deposits/deposits.types";
import { getLiveSnapshot } from "@/server/live/snapshot";
import { readPrices } from "@/server/prices/price-store";

import { liveTokenUsd } from "./decision.live";
import { readDecision, readDecisionBadges, type DecisionBadgeRow, type DecisionError, type DecisionView } from "./decision.service";

export { liveTokenUsd };

const walletSchema = z.object({
  walletAddress: z.string().regex(/^0x[a-fA-F0-9]{40}$/).transform((value) => value.toLowerCase()),
  chainId: z.coerce.number().int().positive(),
  /** Distance of the widened option's near edge past the price, in percent (FR-006, user-chosen). */
  widenPct: z.coerce.number().min(0.1).max(50).default(2),
});
/** The deposit identity `chainId:positionManager:tokenId` carries the position; no separate token ID is trusted. */
const querySchema = walletSchema.extend({ depositId: z.string().regex(/^\d+:0x[a-fA-F0-9]{40}:\d{1,78}$/) });

const UNAUTHORIZED = "REBALANCE_DECISION_REQUEST_FAILED:UNAUTHORIZED";
type Input = z.infer<typeof querySchema>;
type ServiceInput = Omit<Input, "widenPct"> & { widenDistancePct: number };
type BadgesInput = Omit<z.infer<typeof walletSchema>, "widenPct"> & { widenDistancePct: number };
type Deps = {
  readDecision?: (input: ServiceInput) => Promise<DecisionView | DecisionError>;
  readBadges?: (input: BadgesInput) => Promise<DecisionBadgeRow[]>;
};

async function listDeposits(input: { chainId: number; walletAddress: string; poolId: string | null; status: "all" | "closed" }) {
  const rows: DepositSummaryView[] = [];
  for (let page = 1; ; page += 1) {
    const response = await getDepositsList({
      ...input,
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

const readHourlyOrDaily = ({ resolution, ...priceInput }: { chainId: number; tokenAddresses: string[]; startAt: Date; endAt: Date; resolution: "hourly" | "daily" }) =>
  readPrices({ ...priceInput, resolutions: [resolution] });
// Shared cached reader: 45 s cache and last-good fallback; a throw is a read that has nothing to show.
const readLive = (input: { chainId: number; walletAddress: string }) =>
  getLiveSnapshot(input).catch((error: unknown) => ({ status: "unavailable" as const, error: error instanceof Error ? error.message : "live read failed" }));

function defaultReadDecision(input: ServiceInput) {
  return readDecision(input, {
    readLive,
    readDeposit: async (depositInput) => (await getDepositDetail(depositInput)).deposit,
    readClosedPoolDeposits: (poolInput) => listDeposits({ ...poolInput, status: "closed" }),
    readPrices: readHourlyOrDaily,
    now: () => new Date(),
  });
}

function defaultReadBadges(input: BadgesInput) {
  return readDecisionBadges(input, {
    readLive,
    readOpenDeposits: async (walletInput) => (await listDeposits({ ...walletInput, poolId: null, status: "all" })).filter((row) => row.status !== "closed"),
    readPrices: readHourlyOrDaily,
    now: () => new Date(),
  });
}

const ERROR_STATUS: Record<string, number> = { DEPOSIT_MISMATCH: 422, POSITION_UNAVAILABLE: 422, LIVE_STATE_UNAVAILABLE: 503 };

function failure(error: unknown) {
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
    if (view.status === "error") return NextResponse.json({ code: view.code }, { status: ERROR_STATUS[view.code] ?? 422 });
    return NextResponse.json(view);
  } catch (error) {
    return failure(error);
  }
}

/**
 * `GET /api/rebalance/decision/badges` (spec 020 FR-012): the status badge of every open concentrated deposit of the
 * wallet on a chain, in one read. Read only.
 */
export async function handleRebalanceDecisionBadgesRequest(request: Request, deps: Deps = {}) {
  const parsed = walletSchema.safeParse(Object.fromEntries(new URL(request.url).searchParams));
  if (!parsed.success) {
    return NextResponse.json({ code: "VALIDATION_FAILED", details: parsed.error.issues }, { status: 400 });
  }
  const { widenPct, ...rest } = parsed.data;
  try {
    await assertAuthenticatedWallet(rest.walletAddress, UNAUTHORIZED);
    const badges = await (deps.readBadges ?? defaultReadBadges)({ ...rest, widenDistancePct: widenPct / 100 });
    return NextResponse.json({ badges });
  } catch (error) {
    return failure(error);
  }
}
