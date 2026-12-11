import { NextResponse } from "next/server";
import { z } from "zod";

import { assertAuthenticatedWallet } from "@/server/auth/walletAuth";
import { multicall, readLatestBlock } from "@/server/live/multicall";

import { quoteExactInputSingle, simulateTransaction } from "./chainCalls";
import { buildRebalancePlan, type PlanError, type PlanRequest, type RebalancePlan } from "./plan.service";
import { readRebalanceState } from "./state";

const address = z.string().regex(/^0x[a-fA-F0-9]{40}$/).transform((value) => value.toLowerCase());
const unsigned = z.string().regex(/^\d{1,78}$/).transform((value) => BigInt(value));

const bodySchema = z.object({
  walletAddress: address,
  chainId: z.number().int().positive(),
  tokenId: unsigned,
  tickLower: z.number().int(),
  tickUpper: z.number().int(),
  slippageBps: z.number().int().min(1).max(500),
  maxImpactBps: z.number().int().min(1).max(1000),
  funds: z.array(z.object({ token: address, amount: unsigned })).max(2).default([]),
  stakeNewPosition: z.boolean().optional(),
  expectedSqrtPriceX96: unsigned.optional(),
});

const UNAUTHORIZED = "REBALANCE_PLAN_REQUEST_FAILED:UNAUTHORIZED";

type Deps = { buildPlan?: (request: PlanRequest) => Promise<RebalancePlan | PlanError> };

/** Big numbers travel as decimal strings. */
function serialize(value: unknown): unknown {
  if (typeof value === "bigint") return value.toString();
  if (Array.isArray(value)) return value.map(serialize);
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, serialize(entry)]));
  return value;
}

function defaultBuildPlan(request: PlanRequest) {
  return buildRebalancePlan(request, {
    readState: async (input) => {
      const { number: block } = await readLatestBlock(input.chainId);
      return readRebalanceState({ ...input, block }, {
        read: (calls) => multicall({ chainId: input.chainId, calls, block, alone: true }),
      });
    },
    quote: quoteExactInputSingle,
    simulate: simulateTransaction,
    now: () => new Date(),
  });
}

/**
 * `POST /api/rebalance/plan` (fase 8, F8-T4): the rebalance plan of one position of the session wallet, with its
 * calldata, missing permissions and simulation. Read only: it never signs or sends.
 */
export async function handleRebalancePlanRequest(request: Request, deps: Deps = {}) {
  let json: unknown;
  try {
    json = await request.json();
  } catch {
    return NextResponse.json({ code: "VALIDATION_FAILED" }, { status: 400 });
  }
  const parsed = bodySchema.safeParse(json);
  if (!parsed.success) {
    return NextResponse.json({ code: "VALIDATION_FAILED", details: parsed.error.issues }, { status: 400 });
  }
  try {
    // The simulation runs from this wallet and the reads spend the project's RPC quota: session wallet only.
    await assertAuthenticatedWallet(parsed.data.walletAddress, UNAUTHORIZED);
    const plan = await (deps.buildPlan ?? defaultBuildPlan)(parsed.data);
    if (plan.status === "error") return NextResponse.json({ code: plan.code }, { status: 422 });
    return NextResponse.json(serialize(plan));
  } catch (error) {
    if (error instanceof Error && error.message === UNAUTHORIZED) {
      return NextResponse.json({ code: "UNAUTHORIZED" }, { status: 401 });
    }
    return NextResponse.json({ code: "REBALANCE_PLAN_FAILED" }, { status: 500 });
  }
}
