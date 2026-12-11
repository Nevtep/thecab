import { NextResponse } from "next/server";
import { z } from "zod";

import { assertAuthenticatedWallet } from "@/server/auth/walletAuth";
import { multicall, readLatestBlock } from "@/server/live/multicall";
import { readPrices } from "@/server/prices/price-store";

import { rebalancePoolAbi } from "./abis";
import { readRebalanceContext, type RebalanceContext } from "./context.service";
import { serializeBigints } from "./serialize";
import { readRebalanceState, type RebalanceStateError } from "./state";

const querySchema = z.object({
  walletAddress: z.string().regex(/^0x[a-fA-F0-9]{40}$/).transform((value) => value.toLowerCase()),
  chainId: z.coerce.number().int().positive(),
  tokenId: z.string().regex(/^\d{1,78}$/).transform((value) => BigInt(value)),
});

const UNAUTHORIZED = "REBALANCE_CONTEXT_REQUEST_FAILED:UNAUTHORIZED";

type Input = z.infer<typeof querySchema>;
type Deps = { readContext?: (input: Input) => Promise<RebalanceContext | RebalanceStateError> };

function defaultReadContext(input: Input) {
  return readRebalanceContext(input, {
    readState: async (stateInput) => {
      const { number: block } = await readLatestBlock(stateInput.chainId);
      return readRebalanceState({ ...stateInput, block }, {
        read: (calls) => multicall({ chainId: stateInput.chainId, calls, block, alone: true }),
      });
    },
    readTicks: async ({ chainId, pool, block, ticks }) => {
      const results = await multicall({
        chainId,
        block,
        calls: ticks.map((tick) => ({ target: pool as `0x${string}`, abi: rebalancePoolAbi, functionName: "ticks", args: [tick] })),
      });
      const nets = new Map<number, bigint>();
      for (const [index, result] of results.entries()) {
        if (result.status !== "success" || !Array.isArray(result.value)) return null;
        nets.set(ticks[index], result.value[1] as bigint);
      }
      return nets;
    },
    readPrices: (priceInput) => readPrices({ ...priceInput, resolutions: ["daily"] }),
    now: () => new Date(),
  });
}

/** `GET /api/rebalance/context` (fase 8, F8-T5): what the rebalance panel opens with. Read only. */
export async function handleRebalanceContextRequest(request: Request, deps: Deps = {}) {
  const parsed = querySchema.safeParse(Object.fromEntries(new URL(request.url).searchParams));
  if (!parsed.success) {
    return NextResponse.json({ code: "VALIDATION_FAILED", details: parsed.error.issues }, { status: 400 });
  }
  try {
    await assertAuthenticatedWallet(parsed.data.walletAddress, UNAUTHORIZED);
    const context = await (deps.readContext ?? defaultReadContext)(parsed.data);
    if (context.status === "error") return NextResponse.json({ code: context.code }, { status: 422 });
    return NextResponse.json(serializeBigints(context));
  } catch (error) {
    if (error instanceof Error && error.message === UNAUTHORIZED) {
      return NextResponse.json({ code: "UNAUTHORIZED" }, { status: 401 });
    }
    return NextResponse.json({ code: "REBALANCE_CONTEXT_FAILED" }, { status: 500 });
  }
}
