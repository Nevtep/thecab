import assert from "node:assert/strict";
import { mock, test } from "node:test";

let sessionWallet: string | null = null;
mock.module("next/headers", {
  namedExports: {
    cookies: async () => ({ get: (name: string) => (name === "cab_authenticated_address" && sessionWallet ? { value: sessionWallet } : undefined) }),
  },
});
process.env.CAB_WALLET_AUTH_MODE = "PROD";

const route = async () => import("./positions.route");
const WALLET = "0x00000000000000000000000000000000000000a1";
const KEY = "deposit:8453:0x827922686190790b37229fd06084350e74485b72:42";

test("the list route reads the session wallet with the spec defaults: open positions, value high to low, 25 a page", async () => {
  const { handlePositionsListRequest } = await route();
  sessionWallet = WALLET;
  const seen: unknown[] = [];
  const response = await handlePositionsListRequest(new Request("http://localhost/api/positions?chainId=8453"), {
    getList: async (input) => {
      seen.push(input);
      return { ok: true };
    },
  });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.deepEqual(seen, [{
    walletAddress: WALLET,
    chainId: 8453,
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
  }]);
});

test("the list route passes every filter and rejects invalid values with 400", async () => {
  const { handlePositionsListRequest } = await route();
  sessionWallet = WALLET;
  const seen: Array<Record<string, unknown>> = [];
  const getList = async (input: unknown) => {
    seen.push(input as Record<string, unknown>);
    return {};
  };
  const query = "chainId=8453&kind=strategy&status=closed&protocol=mellow&pool=8453%3Apool-a&from=2026-01-01&to=2026-02-01&returnSign=negative&coverage=share_level&search=%20mv%20&sort=coverage_asc&page=2&pageSize=100";
  await handlePositionsListRequest(new Request(`http://localhost/api/positions?${query}`), { getList });
  assert.deepEqual({ ...seen[0], walletAddress: undefined }, {
    walletAddress: undefined,
    chainId: 8453,
    kind: "strategy",
    status: "closed",
    protocol: "mellow",
    poolId: "8453:pool-a",
    from: "2026-01-01",
    to: "2026-02-01",
    returnSign: "negative",
    coverage: "share_level",
    search: "mv",
    sort: "coverage_asc",
    page: 2,
    pageSize: 100,
  });
  for (const bad of ["kind=pool", "status=open_active", "sort=current_value_desc", "pageSize=30", "from=2026-02-02&to=2026-02-01"]) {
    const response = await handlePositionsListRequest(new Request(`http://localhost/api/positions?${bad}`), { getList });
    assert.equal(response.status, 400, bad);
  }
});

test("routes answer 401 without a session, 423 before analysis and 404 for an unknown position", async () => {
  const { handlePositionsListRequest, handlePositionDetailRequest } = await route();
  sessionWallet = null;
  const anonymous = await handlePositionsListRequest(new Request("http://localhost/api/positions"), { getList: async () => ({}) });
  assert.equal(anonymous.status, 401);
  sessionWallet = WALLET;
  const locked = await handlePositionsListRequest(new Request("http://localhost/api/positions"), {
    getList: async () => { throw new Error("POSITIONS_REQUEST_FAILED:ANALYSIS_REQUIRED"); },
  });
  assert.equal(locked.status, 423);
  assert.deepEqual(await locked.json(), { error: { code: "analysis_required" } });
  const missing = await handlePositionDetailRequest(new Request("http://localhost/api/positions/x?chainId=8453"), KEY, {
    getDetail: async () => { throw new Error("POSITIONS_REQUEST_FAILED:POSITION_NOT_FOUND"); },
  });
  assert.equal(missing.status, 404);
  assert.deepEqual(await missing.json(), { error: { code: "position_not_found" } });
});

test("the detail route accepts only chain-scoped position keys", async () => {
  const { handlePositionDetailRequest } = await route();
  sessionWallet = WALLET;
  const seen: unknown[] = [];
  const ok = await handlePositionDetailRequest(new Request("http://localhost/api/positions/x?chainId=8453"), KEY, {
    getDetail: async (input) => { seen.push(input); return {}; },
  });
  assert.equal(ok.status, 200);
  assert.deepEqual(seen, [{ walletAddress: WALLET, chainId: 8453, positionKey: KEY }]);
  for (const bad of ["42", "strategy:exposure-1", "deposit:a5f5ac32-5e8e-4e79-a180-1d3f9dc53482"]) {
    const response = await handlePositionDetailRequest(new Request("http://localhost/api/positions/x?chainId=8453"), bad, { getDetail: async () => ({}) });
    assert.equal(response.status, 400, bad);
  }
});
