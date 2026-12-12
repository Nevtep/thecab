import assert from "node:assert/strict";
import test from "node:test";

import { formatBalanceCheckAmount } from "@/features/overview/balanceCheck.utils";

const labels = { unavailable: "Unavailable", rawUnits: (amount: string) => `${amount} raw units` };

test("a balance check amount shows the token amount when its decimals are known", () => {
  assert.equal(formatBalanceCheckAmount({ decimal: "0.000000000000000001", raw: "1" }, "en-US", labels), "0.000000000000000001");
});

test("without decimals the raw amount is shown, labelled as raw units, never as unavailable", () => {
  assert.equal(formatBalanceCheckAmount({ decimal: null, raw: "-1234567" }, "en-US", labels), "-1,234,567 raw units");
});

test("only an amount that was never read is unavailable", () => {
  assert.equal(formatBalanceCheckAmount({ decimal: null, raw: null }, "en-US", labels), "Unavailable");
});
