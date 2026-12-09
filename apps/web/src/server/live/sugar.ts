/**
 * Which pools hold a position of a wallet, asked to the protocol's own LpSugar
 * read contract. Sugar walks the pools inside one `eth_call`, so a handful of
 * requests replaces asking every pool and gauge from here. It only says where to
 * look: amounts and custody are still read from the pools and gauges themselves.
 */
import { parseAbi, type Address } from "viem";

import { listProtocolContracts, type ProtocolVersion } from "@/server/protocols/registry";

import { multicall as defaultMulticall } from "./multicall";

const COMMON = "uint256 id; address lp; uint256 liquidity; uint256 staked; uint256 amount0; uint256 amount1; uint256 staked0; uint256 staked1; uint256 unstakedEarned0; uint256 unstakedEarned1; uint256 emissionsEarned; int24 tickLower; int24 tickUpper; uint160 sqrtRatioLower; uint160 sqrtRatioUpper;";
const POSITIONS = "function positions(uint256,uint256,address) view returns (Position[])";
const COUNT = "function count() view returns (uint256)";
const ABIS: Record<ProtocolVersion, ReturnType<typeof parseAbi>> = {
  aero: parseAbi([`struct Position { ${COMMON} }`, POSITIONS, COUNT]),
  // The Aerodrome deployment returns three more fields per position.
  aerodrome: parseAbi([`struct Position { ${COMMON} address locker; uint32 unlocksAt; address alm; }`, POSITIONS, COUNT]),
};

/** Pools per request. Base answered 8000 in one call on 2026-12-09; larger failures are split. */
const PAGE = 8_000;
/** A page that still fails below this size is reported as unread. */
const SMALLEST_PAGE = 250;
/** A request that has not answered by then is given up, so it cannot keep its slot. */
const PAGE_TIMEOUT_MS = 15_000;
/** Node errors that mean this request was too big. Any other failure would repeat in smaller pages. */
const TOO_LARGE = /out of gas|gas required exceeds|response size|too large/i;
/** Sugar stops adding positions at this number, without saying so. */
const POSITION_CAP = 200;

export type SugarPools = { pools: Array<{ pool: Address; concentrated: boolean }>; complete: boolean };

type Query = { chainId: number; walletAddress: string; block: bigint; version: ProtocolVersion; multicall?: typeof defaultMulticall; pageTimeoutMs?: number };
type Row = { id: bigint; lp: Address };

const inFlight = new Map<string, Promise<SugarPools | null>>();

/** Page requests at once, shared by every page, split and protocol version. */
const PAGE_REQUESTS = 4;
let activePages = 0;
const waitingPages: Array<() => void> = [];

function withTimeout<T>(request: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  const expired = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("SUGAR_PAGE_TIMEOUT")), ms); });
  return Promise.race([request, expired]).finally(() => clearTimeout(timer));
}

/** Holds a slot for one request only, so a split page never waits on itself. */
async function withPageSlot<T>(request: () => Promise<T>): Promise<T> {
  if (activePages < PAGE_REQUESTS) activePages += 1;
  else await new Promise<void>((resolve) => waitingPages.push(resolve));
  try {
    return await request();
  } finally {
    // The slot passes straight to the next in line, if any.
    const next = waitingPages.shift();
    if (next) next();
    else activePages -= 1;
  }
}

async function readPools(query: Query): Promise<SugarPools | null> {
  const sugar = listProtocolContracts({ chainId: query.chainId, role: "lp_sugar" })
    .find((entry) => entry.protocolVersion === query.version)?.address as Address | undefined;
  if (!sugar) return null;

  const abi = ABIS[query.version];
  const mc = query.multicall ?? defaultMulticall;
  // One call per request: pages together would not fit in a single eth_call.
  const call = async (functionName: string, args?: readonly unknown[]) => {
    const [result] = await mc({ chainId: query.chainId, block: query.block, calls: [{ target: sugar, abi, functionName, args }], alone: functionName === "positions" });
    return result;
  };

  const counted = await call("count").catch(() => null);
  const total = counted?.status === "success" ? counted.value as bigint : null;
  if (total === null) return null;

  // "too_large" is worth asking again in halves; "unread" is not.
  const askPage = (offset: number, limit: number): Promise<Row[] | "too_large" | "unread"> => withPageSlot(async () => {
    try {
      const result = await withTimeout(call("positions", [BigInt(limit), BigInt(offset), query.walletAddress.toLowerCase()]), query.pageTimeoutMs ?? PAGE_TIMEOUT_MS);
      return result.status === "success" ? result.value as Row[] : "too_large";
    } catch (error) {
      return TOO_LARGE.test(error instanceof Error ? error.message : "") ? "too_large" : "unread";
    }
  });

  let complete = true;
  const readPage = async (offset: number, limit: number): Promise<Row[]> => {
    const rows = await askPage(offset, limit);
    if (typeof rows !== "string") {
      if (rows.length >= POSITION_CAP) complete = false;
      return rows;
    }
    if (rows === "unread" || limit <= SMALLEST_PAGE) {
      complete = false;
      return [];
    }
    const half = Math.ceil(limit / 2);
    return (await Promise.all([readPage(offset, half), readPage(offset + half, limit - half)])).flat();
  };

  const count = Number(total);
  const rows = (await Promise.all(Array.from({ length: Math.ceil(count / PAGE) }, (_, i) =>
    readPage(i * PAGE, Math.min(PAGE, count - i * PAGE))))).flat();

  const pools = new Map(rows.map((row) => [`${row.lp}:${row.id > 0n}`, { pool: row.lp, concentrated: row.id > 0n }]));
  return { pools: [...pools.values()], complete };
}

/** Readers of the same snapshot share one request. */
export function readSugarPools(query: Query): Promise<SugarPools | null> {
  const key = `${query.chainId}:${query.version}:${query.walletAddress.toLowerCase()}:${query.block}`;
  if (query.multicall && query.multicall !== defaultMulticall) return readPools(query);
  const running = inFlight.get(key) ?? readPools(query).finally(() => inFlight.delete(key));
  inFlight.set(key, running);
  return running;
}
