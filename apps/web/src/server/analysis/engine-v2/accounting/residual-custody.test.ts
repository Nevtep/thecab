import assert from "node:assert/strict";
import test from "node:test";

import { accountCashAndResidualInventory } from "@/server/analysis/engine-v2/accounting/cash-residual-accounting";

const AERO = "0x940181a94a35a4569e4529a3cdfb74e38fd98631";

test("unstaking is custody: it leaves no residual balance on the pool (B-4)", () => {
  const { residualLots } = accountCashAndResidualInventory({
    events: [{
      id: "u", chainId: 8453, walletAddress: "0x0000000000000000000000000000000000000001", eventFamily: "deposit",
      eventType: "manual_gauge_unstake", occurredAt: new Date("2026-01-01T00:00:00.000Z"), txHash: "0xu", sequenceIndex: 0,
      coverageStatus: "full", confidence: "high", reasonCodes: [], metadataJson: { poolId: "8453:0xpool" },
      evidenceJson: { movements: [{ direction: "in", tokenAddress: AERO, amountRaw: "1000" }] },
    }],
  });

  assert.equal(residualLots.length, 0);
});
