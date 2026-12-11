import assert from "node:assert/strict";
import test from "node:test";

import {
  buildPositionCockpitHref,
  buildPositionDetailHref,
  buildPositionsPoolHref,
  buildStrategyPositionHref,
  legacyDepositDetailTarget,
  legacyDepositsListTarget,
  legacyStrategiesListTarget,
  legacyStrategyDetailTarget,
  buildStrategyCrossLinkHref,
  safeReturnTo,
} from "@/features/positions/positions.navigation";

const DEPOSIT = "8453:0x827922686190790b37229fd06084350e74485b72:42";
const params = (query: string) => new URLSearchParams(query);
const query = (href: string) => Object.fromEntries(new URL(href, "http://localhost").searchParams);

test("/deposits maps to the deposit kind, keeping filters, status and selection meaning", () => {
  const href = legacyDepositsListTarget(params(`chainId=8453&status=open_active&pool=p1&from=2026-01-01&to=2026-02-01&returnSign=positive&sort=returnpct_asc&page=2&pageSize=50&selectedDepositId=${encodeURIComponent(DEPOSIT)}`));
  assert.ok(href.startsWith("/positions?"));
  assert.deepEqual(query(href), {
    chainId: "8453",
    kind: "deposit",
    status: "open_in_range",
    pool: "p1",
    from: "2026-01-01",
    to: "2026-02-01",
    returnSign: "positive",
    sort: "returnpct_asc",
    page: "2",
    pageSize: "50",
    selected: `deposit:${DEPOSIT}`,
  });
  assert.deepEqual(query(legacyDepositsListTarget(params("status=closed&returnSign=any&startDayUtc=2026-01-01&sort=currentValue&direction=asc"))), {
    kind: "deposit",
    status: "closed",
    returnSign: "all",
    from: "2026-01-01",
    sort: "value_asc",
  });
});

test("an old deposit id with no chain lands on the filtered list with the not-found note, never another selection", () => {
  const href = legacyDepositsListTarget(params("selectedDepositId=a5f5ac32-5e8e-4e79-a180-1d3f9dc53482&status=closed"));
  assert.deepEqual(query(href), { kind: "deposit", status: "closed", notFound: "1" });
  assert.equal(legacyDepositDetailTarget("a5f5ac32-5e8e-4e79-a180-1d3f9dc53482", params("")), "/positions?kind=deposit&notFound=1");
});

test("/deposits/{id} maps to the position detail and keeps returnTo", () => {
  assert.equal(legacyDepositDetailTarget(DEPOSIT, params("")), `/positions/${encodeURIComponent(`deposit:${DEPOSIT}`)}`);
  const href = legacyDepositDetailTarget(DEPOSIT, params("chainId=8453&returnTo=%2Fdeposits%3Fstatus%3Dclosed"));
  assert.equal(query(href).returnTo, "/deposits?status=closed");
});

test("/strategies maps to the strategy kind with chain-scoped selection and renamed values", () => {
  const href = legacyStrategiesListTarget(params("chainId=8453&status=active&returnSign=any&protocol=mellow&coverage=partial&search=mv&sort=current_value_asc&selectedStrategyId=exposure-1"));
  assert.deepEqual(query(href), {
    chainId: "8453",
    kind: "strategy",
    status: "open",
    returnSign: "all",
    protocol: "mellow",
    coverage: "partial",
    search: "mv",
    sort: "value_asc",
    selected: "strategy:8453:exposure-1",
  });
  assert.equal(query(legacyStrategiesListTarget(params("selectedStrategyId=exposure-1"))).selected, "strategy:8453:exposure-1");
});

const EXPOSURES = [{ strategyId: "vault-a", strategyExposureId: "exposure-1" }];

test("/strategies/{id} maps to the strategy position detail on the URL's chain", () => {
  assert.equal(legacyStrategyDetailTarget("exposure-1", params("chainId=10"), EXPOSURES), `/positions/${encodeURIComponent("strategy:10:exposure-1")}`);
  assert.equal(
    query(legacyStrategyDetailTarget("exposure-1", params("returnTo=%2Fstrategies"), EXPOSURES)).returnTo,
    "/strategies",
  );
});

test("/strategies/{strategyId} resolves the strategy id to its one exposure; an ambiguous or unknown id opens the list with the not-found note", () => {
  assert.equal(legacyStrategyDetailTarget("vault-a", params("chainId=8453"), EXPOSURES), `/positions/${encodeURIComponent("strategy:8453:exposure-1")}`);
  const two = [...EXPOSURES, { strategyId: "vault-a", strategyExposureId: "exposure-2" }];
  assert.equal(legacyStrategyDetailTarget("vault-a", params("chainId=8453"), two), "/positions?kind=strategy&notFound=1");
  assert.equal(legacyStrategyDetailTarget("missing", params(""), EXPOSURES), "/positions?kind=strategy&notFound=1");
  // Without the wallet's exposures (not signed in, or the read failed) nothing is guessed.
  assert.equal(legacyStrategyDetailTarget("exposure-1", params(""), null), "/positions?kind=strategy&notFound=1");
});

test("returnTo only follows a same-origin relative path, after URL normalization", () => {
  assert.equal(safeReturnTo("/positions?kind=strategy#x"), "/positions?kind=strategy#x");
  assert.equal(safeReturnTo(decodeURIComponent("%2F%0A%2Fattacker.example")), null);
  assert.equal(safeReturnTo("/\\attacker.example"), null);
  assert.equal(safeReturnTo("/\t/attacker.example"), null);
  assert.equal(safeReturnTo("/\\\\attacker.example"), null);
  assert.equal(safeReturnTo("\\attacker.example"), null);
  assert.equal(safeReturnTo("//attacker.example"), null);
  assert.equal(safeReturnTo("https://attacker.example/positions"), null);
  assert.equal(safeReturnTo(null), null);
});

test("cross-links point at the positions view", () => {
  assert.equal(buildPositionsPoolHref({ chainId: 8453, poolId: "p1" }), "/positions?chainId=8453&pool=p1");
  assert.equal(buildPositionCockpitHref({ depositId: DEPOSIT, section: "options" }), `/positions/${encodeURIComponent(`deposit:${DEPOSIT}`)}#decision-options`);
  assert.equal(buildPositionDetailHref({ positionKey: "strategy:8453:x", returnTo: "/positions?kind=strategy" }), `/positions/${encodeURIComponent("strategy:8453:x")}?returnTo=%2Fpositions%3Fkind%3Dstrategy`);
  assert.equal(buildStrategyPositionHref({ chainId: 8453, strategyExposureId: "x" }), "/positions?status=all&selected=strategy%3A8453%3Ax");
});

test("page search params become URL params for the old-route mapping", async () => {
  const { toSearchParams } = await import("@/features/positions/legacyRoutes");
  assert.equal(toSearchParams({ status: "open_active", pool: ["p1", "p2"], empty: undefined }).toString(), "status=open_active&pool=p1");
});

test("the deposit-to-strategy cross-link resolves the strategy id on the server and selects its one exposure row", () => {
  assert.equal(buildStrategyCrossLinkHref({ chainId: 8453, strategyId: "vault-a" }), "/strategies/vault-a?chainId=8453&view=row");
  assert.equal(
    legacyStrategyDetailTarget("vault-a", params("chainId=8453&view=row"), EXPOSURES),
    `/positions?status=all&selected=${encodeURIComponent("strategy:8453:exposure-1")}`,
  );
  const two = [...EXPOSURES, { strategyId: "vault-a", strategyExposureId: "exposure-2" }];
  assert.equal(legacyStrategyDetailTarget("vault-a", params("chainId=8453&view=row"), two), "/positions?kind=strategy&notFound=1");
});

test("a repeated or non-string returnTo falls back instead of failing", () => {
  assert.equal(safeReturnTo(["/positions", "/pools"]), null);
  assert.equal(safeReturnTo(42), null);
  assert.equal(safeReturnTo(undefined), null);
});
