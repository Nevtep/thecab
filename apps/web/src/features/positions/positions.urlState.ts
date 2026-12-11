/**
 * URL state of the Positions view (spec 019 FR-021). Every data-defining value lives in the URL; defaults are
 * omitted and invalid values fall back to the default.
 */
import { normalizeOpaqueEntityId } from "@/analysis/opaqueEntityId";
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
  type PositionsCoverageFilter,
  type PositionsKindFilter,
  type PositionsPageSize,
  type PositionsProtocolFilter,
  type PositionsReturnSignFilter,
  type PositionsSort,
  type PositionsStatusFilter,
} from "@/server/positions/positions.contract";
import { buildPositionDetailHref } from "@/features/positions/positions.navigation";

export type PositionsUrlState = {
  kind: PositionsKindFilter;
  status: PositionsStatusFilter;
  protocol: PositionsProtocolFilter;
  poolId: string | null;
  from: string | null;
  to: string | null;
  returnSign: PositionsReturnSignFilter;
  coverage: PositionsCoverageFilter;
  search: string;
  sort: PositionsSort;
  page: number;
  pageSize: PositionsPageSize;
  /** A position key (FR-021). */
  selected: string | null;
  /** Set by an old-route redirect whose id has no position key (FR-023); shows a note, defines no data. */
  notFound: boolean;
};

export function createDefaultPositionsUrlState(): PositionsUrlState {
  return {
    kind: POSITIONS_DEFAULTS.kind,
    status: POSITIONS_DEFAULTS.status,
    protocol: POSITIONS_DEFAULTS.protocol,
    poolId: null,
    from: null,
    to: null,
    returnSign: POSITIONS_DEFAULTS.returnSign,
    coverage: POSITIONS_DEFAULTS.coverage,
    search: "",
    sort: POSITIONS_DEFAULTS.sort,
    page: POSITIONS_DEFAULTS.page,
    pageSize: POSITIONS_DEFAULTS.pageSize,
    selected: null,
    notFound: false,
  };
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;

function pick<const T extends readonly (string | number)[]>(value: unknown, allowed: T, fallback: T[number]): T[number] {
  return isOneOf(value, allowed) ? value : fallback;
}

function pickDay(value: string | null) {
  return value && DAY.test(value) && Number.isFinite(Date.parse(`${value}T00:00:00Z`)) ? value : null;
}

function pickPage(value: string | null) {
  const parsed = Number(value);
  return value && Number.isInteger(parsed) && parsed >= 1 && parsed <= 10000 ? parsed : POSITIONS_DEFAULTS.page;
}

export function parsePositionsUrlState(params: URLSearchParams): PositionsUrlState {
  const defaults = createDefaultPositionsUrlState();
  const selected = params.get("selected");
  const from = pickDay(params.get("from"));
  const to = pickDay(params.get("to"));
  // An inverted range is invalid state: it falls back to the default empty range instead of a request the API rejects.
  const inverted = from !== null && to !== null && from > to;
  return {
    kind: pick(params.get("kind"), POSITIONS_KIND_FILTER_VALUES, defaults.kind),
    status: pick(params.get("status"), POSITIONS_STATUS_FILTER_VALUES, defaults.status),
    protocol: pick(params.get("protocol"), POSITIONS_PROTOCOL_FILTER_VALUES, defaults.protocol),
    poolId: normalizeOpaqueEntityId(params.get("pool")),
    from: inverted ? defaults.from : from,
    to: inverted ? defaults.to : to,
    returnSign: pick(params.get("returnSign"), POSITIONS_RETURN_SIGN_FILTER_VALUES, defaults.returnSign),
    coverage: pick(params.get("coverage"), POSITIONS_COVERAGE_FILTER_VALUES, defaults.coverage),
    search: (params.get("search") ?? "").slice(0, 120),
    sort: pick(params.get("sort"), POSITIONS_SORT_VALUES, defaults.sort),
    page: pickPage(params.get("page")),
    pageSize: pick(Number(params.get("pageSize")), POSITIONS_PAGE_SIZE_VALUES, defaults.pageSize),
    selected: parsePositionKey(selected) ? selected : null,
    notFound: params.get("notFound") === "1",
  };
}

function setFilters(params: URLSearchParams, state: PositionsUrlState, keepDefaults: boolean) {
  const defaults = createDefaultPositionsUrlState();
  const put = (key: string, value: string | number, fallback: string | number) => {
    if (keepDefaults || value !== fallback) params.set(key, String(value));
  };
  put("kind", state.kind, defaults.kind);
  put("status", state.status, defaults.status);
  put("protocol", state.protocol, defaults.protocol);
  if (state.poolId) params.set("pool", state.poolId);
  if (state.from) params.set("from", state.from);
  if (state.to) params.set("to", state.to);
  put("returnSign", state.returnSign, defaults.returnSign);
  put("coverage", state.coverage, defaults.coverage);
  if (state.search) params.set("search", state.search);
  put("sort", state.sort, defaults.sort);
  put("page", state.page, defaults.page);
  put("pageSize", state.pageSize, defaults.pageSize);
}

export function serializePositionsUrlState(state: PositionsUrlState) {
  const params = new URLSearchParams();
  setFilters(params, state, false);
  if (state.selected) params.set("selected", state.selected);
  return params.toString();
}

export function buildPositionsListPath(state: PositionsUrlState) {
  const query = serializePositionsUrlState(state);
  return query ? `/positions?${query}` : "/positions";
}

export function buildPositionsApiQueryString(input: { chainId: number; state: PositionsUrlState }) {
  const params = new URLSearchParams({ chainId: String(input.chainId) });
  setFilters(params, input.state, true);
  return params.toString();
}

/** The part of the state the list query depends on: the selection and the note do not refetch the list. */
export function positionsQueryKeyFilters(state: PositionsUrlState) {
  return Object.fromEntries(Object.entries(state).filter(([key]) => key !== "selected" && key !== "notFound"));
}

/**
 * On a narrow screen the detail is full-screen (FR-015, FR-024), for a selection from the URL too (a redirected old
 * link or a cross-link). The way back is the same filtered list without the selection.
 */
export function narrowScreenDetailHref(state: PositionsUrlState) {
  if (!state.selected) return null;
  return buildPositionDetailHref({ positionKey: state.selected, returnTo: buildPositionsListPath({ ...state, selected: null, notFound: false }) });
}
