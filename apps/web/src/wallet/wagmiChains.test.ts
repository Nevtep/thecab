import assert from "node:assert/strict";
import test from "node:test";

import { base, optimism } from "viem/chains";

import { wagmiChainsFor } from "./wagmiChains";

test("wagmi chains come from the chain list, Base first because sign-in happens there", () => {
  assert.deepEqual(wagmiChainsFor([10, 8453]).map((chain) => chain.id), [base.id, optimism.id]);
  assert.deepEqual(wagmiChainsFor([]).map((chain) => chain.id), [base.id]);
  assert.deepEqual(wagmiChainsFor([8453, 8453, 999_999]).map((chain) => chain.id), [base.id], "unknown or repeated ids add nothing");
});
