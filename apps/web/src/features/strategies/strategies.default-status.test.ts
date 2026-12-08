import assert from "node:assert/strict";
import test from "node:test";

import {
  buildStrategiesApiQueryString,
  createDefaultStrategiesListUrlState,
  parseStrategiesListUrlState,
  serializeStrategiesListUrlState,
} from "@/features/strategies/strategies.urlState";
import { normalizeStrategiesListQueryParams } from "@/server/strategies/strategies.route";

const apiStatus = (search: string) => {
  const query = buildStrategiesApiQueryString({ chainId: 8453, state: parseStrategiesListUrlState(new URLSearchParams(search)) });
  return normalizeStrategiesListQueryParams(new URLSearchParams(query)).status;
};

test("strategies list every status by default, so closed ones are visible", () => {
  assert.equal(createDefaultStrategiesListUrlState().status, "all");
  assert.equal(parseStrategiesListUrlState(new URLSearchParams()).status, "all");
  assert.equal(normalizeStrategiesListQueryParams(new URLSearchParams()).status, "all");
  assert.equal(apiStatus(""), "all");
  assert.equal(serializeStrategiesListUrlState(createDefaultStrategiesListUrlState()), "");
});

test("an explicit status filter still reaches the API", () => {
  assert.equal(apiStatus("status=active"), "active");
  assert.equal(apiStatus("status=closed"), "closed");
});
