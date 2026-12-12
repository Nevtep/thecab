/**
 * Links into the Positions view and the mapping of the old `/deposits` and `/strategies` URLs (spec 019 FR-023
 * to FR-026). Old routes keep their meaning; an id that has no position key never selects another position.
 */
import { depositIdChainId, depositPositionKey, strategyPositionKey } from "@/server/positions/positions.contract";
import { SUPPORTED_CHAIN_ID } from "@/wallet/supportedChains";

export function buildPositionDetailHref(input: { positionKey: string; returnTo?: string | null }) {
  const path = `/positions/${encodeURIComponent(input.positionKey)}`;
  return input.returnTo ? `${path}?${new URLSearchParams({ returnTo: input.returnTo })}` : path;
}

/** The Pools "open deposits" link: both kinds in the pool (FR-026). */
export function buildPositionsPoolHref(input: { chainId: number; poolId: string }) {
  return `/positions?${new URLSearchParams({ chainId: String(input.chainId), pool: input.poolId })}`;
}

/** A strategy row in the same view, whatever its status (FR-026). */
export function buildStrategyPositionHref(input: { chainId: number; strategyExposureId: string }) {
  return `/positions?${new URLSearchParams({ status: "all", selected: strategyPositionKey(input.chainId, input.strategyExposureId) })}`;
}

/**
 * The deposit-to-strategy cross-link (FR-026). It carries a strategy id (`strategies.id`), not an exposure id, so
 * the server resolves it against the wallet's exposures on this chain and selects only one unambiguous row.
 */
export function buildStrategyCrossLinkHref(input: { chainId: number; strategyId: string }) {
  return `/strategies/${encodeURIComponent(input.strategyId)}?${new URLSearchParams({ chainId: String(input.chainId), view: "row" })}`;
}

/** The position cockpit (spec 020 FR-011) of a deposit, at one of its sections. */
export function buildPositionCockpitHref(input: { depositId: string; section: "status" | "market" | "options" }) {
  return `${buildPositionDetailHref({ positionKey: depositPositionKey(input.depositId) })}#decision-${input.section}`;
}

/** The cockpit section element id a `#decision-*` fragment points to, or null for any other fragment. */
export function cockpitSectionFromHash(hash: string) {
  const match = /^#(decision-(?:status|market|options))$/.exec(hash);
  return match ? match[1]! : null;
}

const RETURN_TO_BASE = "http://cab.invalid";

/**
 * Only a same-origin, app-relative path is followed back; anything else falls back to the list. The check runs on
 * the URL as a browser normalizes it (control characters dropped, backslashes read as slashes), and the normalized
 * path is what is returned, so `/\n/host` or `/\\host` can never become `//host`.
 */
export function safeReturnTo(value: unknown) {
  // Repeated parameters arrive as arrays: anything but one string falls back.
  if (typeof value !== "string" || !value.startsWith("/")) return null;
  let url: URL;
  try {
    url = new URL(value, RETURN_TO_BASE);
  } catch {
    return null;
  }
  if (url.origin !== RETURN_TO_BASE) return null;
  const path = `${url.pathname}${url.search}${url.hash}`;
  return path.startsWith("/") && !path.startsWith("//") && !path.startsWith("/\\") ? path : null;
}

/** The chain an old URL names, or the supported chain when it names none. */
export function legacyChainId(params: URLSearchParams) {
  const value = Number(params.get("chainId"));
  return Number.isInteger(value) && value > 0 ? value : SUPPORTED_CHAIN_ID;
}

const DEPOSIT_SORT_FIELDS: Record<string, string> = {
  openedAt: "opened",
  currentValue: "value",
  totalReturn: "return",
  returnPct: "returnpct",
};

function positionsPath(params: URLSearchParams) {
  const query = params.toString();
  return query ? `/positions?${query}` : "/positions";
}

export function legacyDepositsListTarget(old: URLSearchParams) {
  const next = new URLSearchParams();
  for (const [key, value] of old) {
    if (key === "selectedDepositId" || key === "direction" || key === "poolId" || key === "startDayUtc" || key === "endDayUtc") continue;
    next.set(key, value);
  }
  next.set("kind", "deposit");
  if (!next.has("pool") && old.get("poolId")) next.set("pool", old.get("poolId")!);
  if (!next.has("from") && old.get("startDayUtc")) next.set("from", old.get("startDayUtc")!);
  if (!next.has("to") && old.get("endDayUtc")) next.set("to", old.get("endDayUtc")!);
  if (old.get("status") === "open_active") next.set("status", "open_in_range");
  if (old.get("returnSign") === "any") next.set("returnSign", "all");
  const field = DEPOSIT_SORT_FIELDS[old.get("sort") ?? ""];
  if (field) next.set("sort", `${field}_${old.get("direction") === "asc" ? "asc" : "desc"}`);
  const selected = old.get("selectedDepositId");
  if (selected) {
    if (depositIdChainId(selected) === null) next.set("notFound", "1");
    else next.set("selected", depositPositionKey(selected));
  }
  return positionsPath(order(next, ["chainId", "kind"]));
}

const STRATEGY_SORTS: Record<string, string> = { current_value_desc: "value_desc", current_value_asc: "value_asc" };
const STRATEGY_STATUSES: Record<string, string> = { active: "open" };

export function legacyStrategiesListTarget(old: URLSearchParams) {
  const next = new URLSearchParams();
  for (const [key, value] of old) {
    if (key === "selectedStrategyId" || key === "poolId") continue;
    next.set(key, value);
  }
  next.set("kind", "strategy");
  if (!next.has("pool") && old.get("poolId")) next.set("pool", old.get("poolId")!);
  const status = old.get("status");
  if (status && STRATEGY_STATUSES[status]) next.set("status", STRATEGY_STATUSES[status]!);
  if (old.get("returnSign") === "any") next.set("returnSign", "all");
  const sort = old.get("sort");
  if (sort && STRATEGY_SORTS[sort]) next.set("sort", STRATEGY_SORTS[sort]!);
  const selected = old.get("selectedStrategyId");
  if (selected) next.set("selected", strategyPositionKey(legacyChainId(old), selected));
  return positionsPath(order(next, ["chainId", "kind"]));
}

function detailTarget(positionKey: string, old: URLSearchParams) {
  return buildPositionDetailHref({ positionKey, returnTo: safeReturnTo(old.get("returnTo")) });
}

export function legacyDepositDetailTarget(depositId: string, old: URLSearchParams) {
  if (depositIdChainId(depositId) === null) return positionsPath(new URLSearchParams({ kind: "deposit", notFound: "1" }));
  return detailTarget(depositPositionKey(depositId), old);
}

export type LegacyStrategyExposureRef = { strategyId: string; strategyExposureId: string };

/**
 * The old detail route accepted a strategy id or a strategy exposure id. The id is resolved against the signed-in
 * wallet's exposures on the URL's chain, and only one unambiguous exposure is opened; otherwise (no match, several
 * exposures of one strategy, or exposures unknown) the strategy list opens with the not-found note (FR-023).
 */
export function legacyStrategyDetailTarget(legacyId: string, old: URLSearchParams, exposures: LegacyStrategyExposureRef[] | null) {
  const matches = new Set(
    (exposures ?? [])
      .filter((exposure) => exposure.strategyExposureId === legacyId || exposure.strategyId === legacyId)
      .map((exposure) => exposure.strategyExposureId),
  );
  if (matches.size !== 1) return positionsPath(new URLSearchParams({ kind: "strategy", notFound: "1" }));
  const strategyExposureId = [...matches][0]!;
  // `view=row` (the cross-link) selects the row in the list; an old detail link opens the detail.
  if (old.get("view") === "row") return buildStrategyPositionHref({ chainId: legacyChainId(old), strategyExposureId });
  return detailTarget(strategyPositionKey(legacyChainId(old), strategyExposureId), old);
}

/** Puts the given keys first, keeping the rest in their order. */
function order(params: URLSearchParams, first: string[]) {
  const ordered = new URLSearchParams();
  for (const key of first) if (params.has(key)) ordered.set(key, params.get(key)!);
  for (const [key, value] of params) if (!first.includes(key)) ordered.set(key, value);
  return ordered;
}
