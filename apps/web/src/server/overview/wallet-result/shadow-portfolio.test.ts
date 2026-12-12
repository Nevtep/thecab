import assert from "node:assert/strict";
import test from "node:test";

import type { StoredQuantityHistory } from "./asset-quantity-history";
import { buildShadowPortfolio } from "./shadow-portfolio";
import type { CashFlowRow } from "./wallet-result.calc";

const CBBTC = "0xcbb7c0000ab88b473b1f5afd9ef808440eed33bf";
const USDC = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913";
const point = (day: string, quantity: number) => ({ day, quantity, walletQuantity: quantity, positionQuantity: 0 });
const history: StoredQuantityHistory = {
  chainId: 8453, asOfDay: "2026-07-20", summaryReasonCodes: [],
  tokens: [
    { tokenAddress: CBBTC, symbol: "cbBTC", decimals: 8, points: [point("2026-07-01", 2)], reasonCodes: [] },
    { tokenAddress: USDC, symbol: "USDC", decimals: 6, points: [point("2026-07-01", 1000)], reasonCodes: [] },
  ],
};
const price = (tokenAddress: string, day: string, priceUsd: string) => ({ tokenAddress, pricedAt: new Date(`${day}T00:00:00.000Z`), priceUsd });
const prices = [price(CBBTC, "2026-07-20", "60000"), price(USDC, "2026-07-20", "1")];
const flow = (kind: "cash_in" | "cash_out", day: string, tokenAddress: string | null, amountRaw: string | null, extra: Partial<CashFlowRow> = {}): CashFlowRow => ({
  flowKind: kind, tokenAddress, amountRaw, valueUsd: 1, occurredAt: new Date(`${day}T12:00:00.000Z`), coverageStatus: "full", reasonCodes: [], ...extra,
});
const base = { history, startDay: "2026-07-01", endDay: "2026-07-20", walletValueUsd: 125_000, walletUnpriced: false, flows: [] as CashFlowRow[], prices, reference: { key: "USD", priceByDay: null } };

test("the shadow holds the start quantities at the end-day prices and the difference is the value the strategy added", () => {
  const result = buildShadowPortfolio(base);
  assert.deepEqual(result, {
    walletValueUsd: 125_000, walletUnits: 125_000, shadowValueUsd: 121_000, shadowUnits: 121_000,
    differenceUsd: 4_000, differenceUnits: 4_000, coverage: { state: "full", reasonCodes: [] },
  });
});

test("a withdrawal removes the token that left the wallet and a contribution adds the token that entered", () => {
  const result = buildShadowPortfolio({
    ...base,
    flows: [flow("cash_out", "2026-07-10", USDC, "200000000"), flow("cash_in", "2026-07-12", CBBTC, "50000000")],
  });
  // 2.5 BTC * 60000 + 800 USDC
  assert.equal(result.shadowValueUsd, 150_800);
  assert.equal(result.differenceUsd, 125_000 - 150_800);
});

test("a flow on the start day is already inside the start quantities, and one on the end day counts", () => {
  const result = buildShadowPortfolio({ ...base, flows: [flow("cash_out", "2026-07-01", USDC, "999000000"), flow("cash_out", "2026-07-20", USDC, "1000000")] });
  assert.equal(result.shadowValueUsd, 120_000 + 999);
});

test("the reference asset converts both values at the end-day price", () => {
  const result = buildShadowPortfolio({ ...base, reference: { key: "BTC", priceByDay: new Map([["2026-07-20", 60000]]) } });
  assert.ok(Math.abs((result.shadowUnits as number) - 121_000 / 60000) < 1e-9);
  assert.ok(Math.abs((result.differenceUnits as number) - 4_000 / 60000) < 1e-9);
});

test("without stored start quantities the comparison is unavailable and nothing is estimated", () => {
  for (const missing of [null, { ...history, tokens: [] }]) {
    const result = buildShadowPortfolio({ ...base, history: missing });
    assert.deepEqual([result.shadowValueUsd, result.differenceUsd, result.coverage], [null, null, { state: "unavailable", reasonCodes: ["shadow_start_quantities_missing"] }]);
  }
});

test("a withdrawal of a token the shadow does not hold, or a flow with no token, makes it unavailable", () => {
  const tooMuch = buildShadowPortfolio({ ...base, flows: [flow("cash_out", "2026-07-10", USDC, "2000000000")] });
  assert.deepEqual(tooMuch.coverage, { state: "unavailable", reasonCodes: ["shadow_withdrawal_exceeds_holdings"] });
  const noToken = buildShadowPortfolio({ ...base, flows: [flow("cash_in", "2026-07-10", null, null)] });
  assert.deepEqual(noToken.coverage, { state: "unavailable", reasonCodes: ["shadow_flow_token_missing"] });
  assert.equal(noToken.differenceUsd, null);
});

test("a held token with no stored price makes it unavailable, and an unpriced wallet day does too", () => {
  const noPrice = buildShadowPortfolio({ ...base, prices: [price(USDC, "2026-07-20", "1")] });
  assert.deepEqual(noPrice.coverage, { state: "unavailable", reasonCodes: ["shadow_token_price_missing"] });
  const unpriced = buildShadowPortfolio({ ...base, walletUnpriced: true });
  assert.deepEqual(unpriced.coverage, { state: "unavailable", reasonCodes: ["wallet_result_snapshot_unpriced"] });
  assert.equal(unpriced.shadowValueUsd, null);
});

test("quantity flags and cash-flow flags make the figure partial, not unavailable", () => {
  const flagged = { ...history, tokens: history.tokens.map((token) => (token.tokenAddress === CBBTC ? { ...token, reasonCodes: ["asset_quantity_position_basis"] } : token)) };
  const result = buildShadowPortfolio({ ...base, history: flagged, flows: [flow("cash_in", "2026-07-05", USDC, "1000000", { reasonCodes: ["third_party_transaction"] })] });
  assert.equal(result.coverage.state, "partial");
  assert.deepEqual(result.coverage.reasonCodes, ["asset_quantity_position_basis", "wallet_result_contribution_unsigned"]);
  assert.notEqual(result.differenceUsd, null);
});

test("bridges and swaps are not external flows", () => {
  const result = buildShadowPortfolio({ ...base, flows: [{ ...flow("cash_out", "2026-07-05", USDC, "500000000"), flowKind: "bridge_out" }] });
  assert.equal(result.shadowValueUsd, 121_000);
});
