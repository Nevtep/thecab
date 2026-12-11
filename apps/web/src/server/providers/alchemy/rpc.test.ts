import assert from "node:assert/strict";
import test from "node:test";

import { alchemyRpcUrl } from "./rpc";

const env = { ALCHEMY_BASE_RPC_URL: "https://base-mainnet.g.alchemy.com/v2/base-key", ALCHEMY_API_KEY: "api-key" };

test("Base keeps its configured RPC URL", () => {
  assert.equal(alchemyRpcUrl(8453, env), env.ALCHEMY_BASE_RPC_URL);
});

test("every other supported chain reads its own Alchemy network, never Base", () => {
  assert.equal(alchemyRpcUrl(1, env), "https://eth-mainnet.g.alchemy.com/v2/api-key");
  assert.equal(alchemyRpcUrl(10, env), "https://opt-mainnet.g.alchemy.com/v2/api-key");
  assert.equal(alchemyRpcUrl(5042, env), "https://arc-mainnet.g.alchemy.com/v2/api-key");
});

test("an unsupported chain has no RPC", () => {
  assert.throws(() => alchemyRpcUrl(999_999, env), /UNSUPPORTED_CHAIN:999999/);
});
