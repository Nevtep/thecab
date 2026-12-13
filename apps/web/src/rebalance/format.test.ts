import assert from "node:assert/strict";
import test from "node:test";

import { formatSignificant } from "./format";

test("rounding to significant digits keeps integer and exponent zeros", () => {
  assert.equal(formatSignificant(100000), "100000");
  assert.equal(formatSignificant(1e-10), "1e-10");
  assert.equal(formatSignificant(1.2345678), "1.23457");
  assert.equal(formatSignificant(2500.5), "2500.5");
  assert.equal(formatSignificant(0.5), "0.5");
  assert.equal(formatSignificant(Number.NaN), "—");
});
