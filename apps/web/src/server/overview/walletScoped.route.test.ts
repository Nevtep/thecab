import assert from "node:assert/strict";
import { mock, test } from "node:test";

// The real wallet guard in production mode, with the session cookie mocked.
let sessionWallet: string | null = null;
mock.module("next/headers", {
  namedExports: {
    cookies: async () => ({ get: (name: string) => (name === "cab_authenticated_address" && sessionWallet ? { value: sessionWallet } : undefined) }),
  },
});
process.env.CAB_WALLET_AUTH_MODE = "PROD";

const load = () => import("./walletScoped.route");

const WALLET = "0x00000000000000000000000000000000000000A1";
const OTHER = "0x00000000000000000000000000000000000000b2";
const unreachable = async (): Promise<never> => { throw new Error("unreachable"); };

test("a wallet-scoped overview read answers the session's wallet and no-store", async () => {
  const { handleWalletScopedOverviewRequest } = await load();
  sessionWallet = WALLET.toLowerCase();
  const asked: unknown[] = [];
  const response = await handleWalletScopedOverviewRequest(
    new Request(`http://localhost/x?walletAddress=${WALLET}&chainId=8453`),
    async (payload) => { asked.push(payload); return { ok: true }; },
  );
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { ok: true });
  assert.equal(response.headers.get("Cache-Control"), "no-store");
  assert.equal(asked.length, 1);
});

test("a wallet-scoped overview read refuses another wallet and a missing session before reading anything", async () => {
  const { handleWalletScopedOverviewRequest } = await load();
  sessionWallet = WALLET.toLowerCase();
  const other = await handleWalletScopedOverviewRequest(new Request(`http://localhost/x?walletAddress=${OTHER}&chainId=8453`), unreachable);
  assert.equal(other.status, 401);
  sessionWallet = null;
  const anonymous = await handleWalletScopedOverviewRequest(new Request(`http://localhost/x?walletAddress=${WALLET}&chainId=8453`), unreachable);
  assert.equal(anonymous.status, 401);
});

test("a wallet-scoped overview read that fails answers OVERVIEW_FAILED and logs the cause server-side", async () => {
  const { handleWalletScopedOverviewRequest } = await load();
  sessionWallet = WALLET.toLowerCase();
  const cause = new Error("Your account or project has exceeded the quota.");
  const logged: unknown[][] = [];
  const restore = console.error;
  console.error = (...args: unknown[]) => { logged.push(args); };
  try {
    const response = await handleWalletScopedOverviewRequest(
      new Request(`http://localhost/x?walletAddress=${WALLET}&chainId=8453`),
      async () => { throw cause; },
    );
    assert.equal(response.status, 500);
    assert.deepEqual(await response.json(), { code: "OVERVIEW_FAILED" });
  } finally {
    console.error = restore;
  }
  assert.equal(logged.length, 1);
  assert.ok(logged[0].includes(cause));
});
