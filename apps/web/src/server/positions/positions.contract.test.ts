import assert from "node:assert/strict";
import test from "node:test";

import {
  depositIdChainId,
  depositPositionKey,
  parsePositionKey,
  strategyPositionKey,
} from "@/server/positions/positions.contract";

test("position keys carry the kind and the chain, and round-trip through the parser", () => {
  const depositId = "8453:0x827922686190790b37229fd06084350e74485b72:1001";
  assert.equal(depositPositionKey(depositId), `deposit:${depositId}`);
  assert.deepEqual(parsePositionKey(depositPositionKey(depositId)), { kind: "deposit", chainId: 8453, depositId });
  assert.equal(strategyPositionKey(10, "exposure:a"), "strategy:10:exposure:a");
  assert.deepEqual(parsePositionKey("strategy:10:exposure:a"), { kind: "strategy", chainId: 10, strategyExposureId: "exposure:a" });
});

test("a key without a kind or a chain is rejected, so a bare token id is never matched", () => {
  assert.equal(parsePositionKey("1001"), null);
  assert.equal(parsePositionKey("deposit:a5f5ac32-5e8e-4e79-a180-1d3f9dc53482"), null);
  assert.equal(parsePositionKey("strategy:exposure-1"), null);
  assert.equal(parsePositionKey("strategy:8453:"), null);
  assert.equal(parsePositionKey("deposit:8453:0xabc/1"), null);
  assert.equal(parsePositionKey(null), null);
  assert.equal(depositIdChainId("8453:0xpm:1"), 8453);
  assert.equal(depositIdChainId("a5f5ac32-5e8e-4e79-a180-1d3f9dc53482"), null);
});
