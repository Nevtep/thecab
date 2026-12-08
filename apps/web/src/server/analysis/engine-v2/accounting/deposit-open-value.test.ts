import assert from "node:assert/strict";
import test from "node:test";

import { accountManualDeposits } from "@/server/analysis/engine-v2/accounting/deposit-accounting";

test("an open deposit never stands at its last withdrawal (B-3)", () => {
  const base = {
    chainId: 8453, walletAddress: "0x0000000000000000000000000000000000000001", eventFamily: "deposit",
    coverageStatus: "full", confidence: "high", reasonCodes: [],
  };
  const metadata = { depositId: "1", tokenId: "1", poolId: "8453:0xpool" };
  const [deposit] = accountManualDeposits({
    events: [
      { ...base, id: "a", eventType: "manual_position_created", occurredAt: new Date("2026-01-01T00:00:00.000Z"), txHash: "0xa", sequenceIndex: 0, metadataJson: { ...metadata, valueUsd: "1000" } },
      { ...base, id: "b", eventType: "manual_position_withdraw", occurredAt: new Date("2026-02-01T00:00:00.000Z"), txHash: "0xb", sequenceIndex: 0, metadataJson: { ...metadata, valueUsd: "1200", positionClosure: "remaining" } },
    ],
  });

  assert.equal(deposit?.status, "open");
  assert.equal(deposit?.currentOrCloseValueUsd, null);
  assert.equal(deposit?.coverageStatus, "partial");
});
