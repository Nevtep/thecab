import assert from "node:assert/strict";
import test from "node:test";

import { reconciliationReport } from "@/server/scripts/reconcile-wallet-balances";

const match = { tokenAddress: "0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee", rebuiltRaw: "0", onChainRaw: "0", differenceRaw: "0", status: "match" as const };

test("the CLI is inconclusive, and fails, when transactions were skipped or lack fee data", () => {
  const base = { block: "9", transactionCount: 3, rows: [match] };

  assert.equal(reconciliationReport(base).exitCode, 0);

  const unconfirmed = reconciliationReport({ ...base, unconfirmedReceiptCount: 2 });
  assert.equal(unconfirmed.exitCode, 1);
  assert.ok(unconfirmed.lines.some((line) => line.includes("unconfirmed receipts 2")));

  const missingFees = reconciliationReport({ ...base, missingFeeCount: 1 });
  assert.equal(missingFees.exitCode, 1);
  assert.ok(missingFees.lines.some((line) => line.includes("missing fees 1")));
});
