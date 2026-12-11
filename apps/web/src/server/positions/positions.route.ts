import { z } from "zod";

import { normalizeOpaqueEntityId } from "@/analysis/opaqueEntityId";
import { readAuthenticatedWalletAddress } from "@/server/auth/walletAuth";
import { assertSupportedChain, SUPPORTED_CHAIN_ID } from "@/server/chains";
import {
  POSITIONS_COVERAGE_FILTER_VALUES,
  POSITIONS_DEFAULTS,
  POSITIONS_KIND_FILTER_VALUES,
  POSITIONS_PAGE_SIZE_VALUES,
  POSITIONS_PROTOCOL_FILTER_VALUES,
  POSITIONS_RETURN_SIGN_FILTER_VALUES,
  POSITIONS_SORT_VALUES,
  POSITIONS_STATUS_FILTER_VALUES,
  isOneOf,
  parsePositionKey,
} from "@/server/positions/positions.contract";
import type { PositionDetailRequest, PositionsListRequest } from "@/server/positions/positions.types";

const INVALID = "POSITIONS_REQUEST_FAILED:INVALID_PAYLOAD";
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "INVALID_DAY_FORMAT");

const listSchema = z.object({
  chainId: z.coerce.number().int().positive().default(SUPPORTED_CHAIN_ID),
  kind: z.enum(POSITIONS_KIND_FILTER_VALUES).default(POSITIONS_DEFAULTS.kind),
  status: z.enum(POSITIONS_STATUS_FILTER_VALUES).default(POSITIONS_DEFAULTS.status),
  protocol: z.enum(POSITIONS_PROTOCOL_FILTER_VALUES).default(POSITIONS_DEFAULTS.protocol),
  pool: z.string().trim().optional(),
  from: day.optional(),
  to: day.optional(),
  returnSign: z.enum(POSITIONS_RETURN_SIGN_FILTER_VALUES).default(POSITIONS_DEFAULTS.returnSign),
  coverage: z.enum(POSITIONS_COVERAGE_FILTER_VALUES).default(POSITIONS_DEFAULTS.coverage),
  search: z.string().max(120).default(""),
  sort: z.enum(POSITIONS_SORT_VALUES).default(POSITIONS_DEFAULTS.sort),
  page: z.coerce.number().int().min(1).max(10000).default(POSITIONS_DEFAULTS.page),
  pageSize: z.coerce.number().int().default(POSITIONS_DEFAULTS.pageSize),
});

export function normalizePositionsListQueryParams(searchParams: URLSearchParams): Omit<PositionsListRequest, "walletAddress"> {
  const read = (key: string) => searchParams.get(key) ?? undefined;
  const parsed = listSchema.parse({
    chainId: read("chainId"),
    kind: read("kind"),
    status: read("status"),
    protocol: read("protocol"),
    pool: read("pool"),
    from: read("from"),
    to: read("to"),
    returnSign: read("returnSign"),
    coverage: read("coverage"),
    search: read("search"),
    sort: read("sort"),
    page: read("page"),
    pageSize: read("pageSize"),
  });
  assertSupportedChain(parsed.chainId);
  if (!isOneOf(parsed.pageSize, POSITIONS_PAGE_SIZE_VALUES)) throw new Error(INVALID);
  if (parsed.from && parsed.to && parsed.to < parsed.from) throw new Error(INVALID);
  return {
    chainId: parsed.chainId,
    kind: parsed.kind,
    status: parsed.status,
    protocol: parsed.protocol,
    poolId: normalizeOpaqueEntityId(parsed.pool ?? null),
    from: parsed.from ?? null,
    to: parsed.to ?? null,
    returnSign: parsed.returnSign,
    coverage: parsed.coverage,
    search: parsed.search.trim(),
    sort: parsed.sort,
    page: parsed.page,
    pageSize: parsed.pageSize,
  };
}

export async function parsePositionsListRequest(request: Request): Promise<PositionsListRequest> {
  const normalized = normalizePositionsListQueryParams(new URL(request.url).searchParams);
  return { walletAddress: await readAuthenticatedWalletAddress({ unauthorizedMessage: "POSITIONS_REQUEST_FAILED:UNAUTHORIZED" }), ...normalized };
}

export function normalizePositionDetailQueryParams(searchParams: URLSearchParams, positionKey: string): Omit<PositionDetailRequest, "walletAddress"> {
  const chainId = z.coerce.number().int().positive().default(SUPPORTED_CHAIN_ID).parse(searchParams.get("chainId") ?? undefined);
  assertSupportedChain(chainId);
  if (!parsePositionKey(positionKey)) throw new Error(INVALID);
  return { chainId, positionKey };
}

export async function parsePositionDetailRequest(request: Request, positionKey: string): Promise<PositionDetailRequest> {
  const normalized = normalizePositionDetailQueryParams(new URL(request.url).searchParams, positionKey);
  return { walletAddress: await readAuthenticatedWalletAddress({ unauthorizedMessage: "POSITIONS_REQUEST_FAILED:UNAUTHORIZED" }), ...normalized };
}

export function getPositionsErrorStatus(error: unknown) {
  if (error instanceof z.ZodError) return { code: "invalid_payload" as const, status: 400 };
  const message = error instanceof Error ? error.message : "";
  if (message.startsWith("UNSUPPORTED_CHAIN")) return { code: "unsupported_chain" as const, status: 400 };
  if (message.startsWith("POSITIONS_REQUEST_FAILED:UNAUTHORIZED")) return { code: "unauthorized" as const, status: 401 };
  if (message.startsWith("POSITIONS_REQUEST_FAILED:ANALYSIS_REQUIRED")) return { code: "analysis_required" as const, status: 423 };
  if (message.startsWith("POSITIONS_REQUEST_FAILED:POSITION_NOT_FOUND")) return { code: "position_not_found" as const, status: 404 };
  if (message.startsWith("POSITIONS_REQUEST_FAILED:INVALID_PAYLOAD")) return { code: "invalid_payload" as const, status: 400 };
  return { code: "internal_error" as const, status: 500 };
}

export function positionsErrorResponseBody(error: unknown) {
  const failure = getPositionsErrorStatus(error);
  return { body: { error: { code: failure.code } }, status: failure.status };
}

const RESPONSE_HEADERS = { "Cache-Control": "no-store" };

type PositionsRouteDeps = {
  getList: (input: PositionsListRequest) => Promise<unknown>;
  getDetail: (input: PositionDetailRequest) => Promise<unknown>;
};

async function defaultDeps(): Promise<PositionsRouteDeps> {
  const service = await import("@/server/positions/positions.service");
  return { getList: service.getPositionsList, getDetail: service.getPositionDetail };
}

async function respond(run: () => Promise<unknown>) {
  try {
    return Response.json(await run(), { headers: RESPONSE_HEADERS });
  } catch (error) {
    const { body, status } = positionsErrorResponseBody(error);
    return Response.json(body, { status, headers: RESPONSE_HEADERS });
  }
}

export async function handlePositionsListRequest(request: Request, deps?: Pick<PositionsRouteDeps, "getList">) {
  return respond(async () => (deps ?? await defaultDeps()).getList(await parsePositionsListRequest(request)));
}

export async function handlePositionDetailRequest(request: Request, positionKey: string, deps?: Pick<PositionsRouteDeps, "getDetail">) {
  return respond(async () => (deps ?? await defaultDeps()).getDetail(await parsePositionDetailRequest(request, positionKey)));
}
