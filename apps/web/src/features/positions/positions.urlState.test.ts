import assert from "node:assert/strict";
import test from "node:test";

import {
  buildPositionsApiQueryString,
  createDefaultPositionsUrlState,
  narrowScreenDetailHref,
  parsePositionsUrlState,
  serializePositionsUrlState,
} from "@/features/positions/positions.urlState";

const KEY = "deposit:8453:0x827922686190790b37229fd06084350e74485b72:42";

test("defaults: all kinds, open, value high to low, page 1 of 25, nothing selected", () => {
  assert.deepEqual(parsePositionsUrlState(new URLSearchParams()), createDefaultPositionsUrlState());
  assert.deepEqual(createDefaultPositionsUrlState(), {
    kind: "all",
    status: "open",
    protocol: "all",
    poolId: null,
    from: null,
    to: null,
    returnSign: "all",
    coverage: "all",
    search: "",
    sort: "value_desc",
    page: 1,
    pageSize: 25,
    selected: null,
    notFound: false,
  });
});

test("every data-defining parameter round-trips and defaults are omitted from the URL", () => {
  const query = `kind=strategy&status=closed&protocol=mellow&pool=8453%3Apool-a&from=2026-01-01&to=2026-02-01&returnSign=negative&coverage=partial&search=mv&sort=returnpct_asc&page=3&pageSize=100&selected=${encodeURIComponent(KEY)}`;
  const state = parsePositionsUrlState(new URLSearchParams(query));
  assert.equal(state.kind, "strategy");
  assert.equal(state.selected, KEY);
  assert.equal(serializePositionsUrlState(state), query);
  assert.equal(serializePositionsUrlState(createDefaultPositionsUrlState()), "");
  assert.equal(serializePositionsUrlState({ ...createDefaultPositionsUrlState(), status: "all" }), "status=all");
});

test("invalid values fall back to the default and are never guessed", () => {
  const state = parsePositionsUrlState(new URLSearchParams("kind=pool&status=open_active&sort=current_value_desc&page=-1&pageSize=30&from=2026-13&returnSign=any&coverage=good&protocol=uniswap&selected=42"));
  assert.deepEqual(state, createDefaultPositionsUrlState());
});

test("the not-found note flag is read but is not data-defining", () => {
  const state = parsePositionsUrlState(new URLSearchParams("kind=deposit&notFound=1"));
  assert.equal(state.notFound, true);
  assert.equal(serializePositionsUrlState(state), "kind=deposit");
});

test("the API query carries the chain and every filter, without the selection", () => {
  const state = { ...createDefaultPositionsUrlState(), kind: "deposit" as const, search: "weth", selected: KEY };
  const query = new URLSearchParams(buildPositionsApiQueryString({ chainId: 8453, state }));
  assert.equal(query.get("chainId"), "8453");
  assert.equal(query.get("kind"), "deposit");
  assert.equal(query.get("status"), "open");
  assert.equal(query.get("sort"), "value_desc");
  assert.equal(query.get("search"), "weth");
  assert.equal(query.get("selected"), null);
});

test("an inverted date range falls back to the default empty range", () => {
  const state = parsePositionsUrlState(new URLSearchParams("from=2026-03-01&to=2026-02-01"));
  assert.equal(state.from, null);
  assert.equal(state.to, null);
  // An ordered or one-sided range is kept as it was.
  assert.deepEqual([parsePositionsUrlState(new URLSearchParams("from=2026-02-01&to=2026-02-01")).from, parsePositionsUrlState(new URLSearchParams("to=2026-02-01")).to], ["2026-02-01", "2026-02-01"]);
});

test("on a narrow screen a URL-driven selection opens the full-screen detail, keeping the filtered list as the way back", () => {
  const state = parsePositionsUrlState(new URLSearchParams(`kind=strategy&status=all&selected=${encodeURIComponent("strategy:8453:exposure-1")}`));
  assert.equal(
    narrowScreenDetailHref(state),
    `/positions/${encodeURIComponent("strategy:8453:exposure-1")}?returnTo=${encodeURIComponent("/positions?kind=strategy&status=all")}`,
  );
  assert.equal(narrowScreenDetailHref(createDefaultPositionsUrlState()), null);
});
