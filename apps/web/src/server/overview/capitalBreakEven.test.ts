import assert from "node:assert/strict";
import test from "node:test";

import { listProtocolContracts } from "@/server/protocols/registry";
import { getAmountsForLiquidity, getSqrtRatioAtTick } from "@/server/live/clMath";

import {
  buildCapitalBreakEven,
  netCapitalFromFlows,
  walletValueAtAssetPrice,
  type WalletComposition,
} from "./capitalBreakEven";
import type { CashFlowRow } from "./wallet-result/wallet-result.calc";

const BASE = 8453;
const USDC = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913";
const TOK1 = "0x1111111111111111111111111111111111111111";
const TOK2 = "0x2222222222222222222222222222222222222222";
const aero = listProtocolContracts({ chainId: BASE, role: "aero_token" }).map((entry) => entry.address.toLowerCase());
const NEW_AERO = listProtocolContracts({ chainId: BASE, role: "aero_token" }).find((entry) => entry.protocolVersion === "aero")!.address.toLowerCase();
const LEGACY_AERO = aero.find((address) => address !== NEW_AERO)!;

const capital = (usd: number | null, reasonCodes: string[] = [], unavailable = false) => ({ usd, reasonCodes, unavailable });
const composition = (input: Partial<WalletComposition>): WalletComposition => ({
  holdings: [], fixedUsd: 0, curves: [], prices: new Map(), symbols: new Map(), lockedAero: null, unsolvable: [], reasonCodes: [], ...input,
});
const row = (view: ReturnType<typeof buildCapitalBreakEven>, key: string) => view.rows.find((item) => item.assetKey === key)!;

test("a single asset is solved exactly: the rest of the wallet stays at today's value", () => {
  const view = buildCapitalBreakEven({
    chainId: BASE,
    netCapital: capital(1000),
    composition: composition({
      holdings: [{ token: TOK1, quantity: 2 }, { token: USDC, quantity: 500 }],
      prices: new Map([[TOK1, 100], [USDC, 1]]),
    }),
  });
  assert.equal(view.walletValueUsd, 700);
  assert.equal(view.netCapitalUsd, 1000);
  assert.equal(view.rows.length, 1, "the stablecoin is not a volatile asset");
  const tok = row(view, `token:${TOK1}`);
  assert.equal(tok.breakEvenPriceUsd, 250);
  assert.equal(tok.currentPriceUsd, 100);
  assert.equal(tok.moveNeededPct, 1.5);
  assert.equal(tok.status, "not_covered");
  assert.equal(view.coverage.state, "full");
});

test("each asset is solved with every other asset at its current price", () => {
  const view = buildCapitalBreakEven({
    chainId: BASE,
    netCapital: capital(400),
    composition: composition({
      holdings: [{ token: TOK1, quantity: 2 }, { token: TOK2, quantity: 1 }],
      prices: new Map([[TOK1, 100], [TOK2, 50]]),
    }),
  });
  assert.equal(row(view, `token:${TOK1}`).breakEvenPriceUsd, 175);
  assert.equal(row(view, `token:${TOK2}`).breakEvenPriceUsd, 200);
});

test("a wallet already above its net capital is covered, with the price that would bring it back to it", () => {
  const view = buildCapitalBreakEven({
    chainId: BASE,
    netCapital: capital(600),
    composition: composition({ holdings: [{ token: TOK1, quantity: 2 }, { token: USDC, quantity: 500 }], prices: new Map([[TOK1, 100], [USDC, 1]]) }),
  });
  const tok = row(view, `token:${TOK1}`);
  assert.equal(tok.breakEvenPriceUsd, 50);
  assert.equal(tok.status, "covered");
  assert.equal(tok.moveNeededPct, -0.5);
});

test("when the rest of the wallet alone is worth the net capital, any price covers it", () => {
  const view = buildCapitalBreakEven({
    chainId: BASE,
    netCapital: capital(300),
    composition: composition({ holdings: [{ token: TOK1, quantity: 2 }, { token: USDC, quantity: 500 }], prices: new Map([[TOK1, 100], [USDC, 1]]) }),
  });
  const tok = row(view, `token:${TOK1}`);
  assert.equal(tok.status, "covered_at_any_price");
  assert.equal(tok.breakEvenPriceUsd, null);
});

test("legacy and new AERO are one asset; locked AERO stays at the current price and the row says so", () => {
  const view = buildCapitalBreakEven({
    chainId: BASE,
    netCapital: capital(300),
    composition: composition({
      holdings: [{ token: NEW_AERO, quantity: 6 }, { token: LEGACY_AERO, quantity: 4 }],
      fixedUsd: 200,
      lockedAero: { quantity: 100, usd: 200 },
      prices: new Map([[NEW_AERO, 2], [LEGACY_AERO, 2]]),
    }),
  });
  assert.equal(view.rows.length, 1);
  const aeroRow = view.rows[0];
  assert.equal(aeroRow.assetKey, "AERO");
  assert.equal(aeroRow.breakEvenPriceUsd, 10, "(300 - 200 locked at 2) / 10 AERO");
  assert.equal(aeroRow.lockedAero?.quantity, 100);
  assert.ok(aeroRow.reasonCodes.includes("capital_locked_aero_at_current_price"));
});

test("a concentrated position follows its exact value curve, solved by bisection", () => {
  const sqrtPriceX96 = getSqrtRatioAtTick(-230270);
  const curve = { kind: "concentrated" as const, token0: TOK1, token1: USDC, liquidity: 10n ** 21n, tickLower: -232000, tickUpper: -228000, sqrtPriceX96, decimals0: 18, decimals1: 6 };
  const c = composition({ curves: [curve], prices: new Map([[TOK1, 100], [USDC, 1]]) });
  const now = getAmountsForLiquidity({ sqrtRatioX96: sqrtPriceX96, tickLower: curve.tickLower, tickUpper: curve.tickUpper, liquidity: curve.liquidity });
  const todayUsd = Number(now.amount0) / 1e18 * 100 + Number(now.amount1) / 1e6;
  const target = todayUsd * 1.03;
  const view = buildCapitalBreakEven({ chainId: BASE, netCapital: capital(target), composition: c });
  const tok = row(view, `token:${TOK1}`);
  assert.ok(Math.abs(view.walletValueUsd! - todayUsd) < 1e-6 * todayUsd);
  assert.ok(tok.breakEvenPriceUsd! > 103 && tok.breakEvenPriceUsd! < 125.6, "inside the range the position gains less than the price");
  const atSolution = walletValueAtAssetPrice(c, BASE, `token:${TOK1}`, tok.breakEvenPriceUsd!)!;
  assert.ok(Math.abs(atSolution - target) < 1e-6 * target, `value at the solved price ${atSolution} vs ${target}`);
});

test("a wallet above its net capital finds the lower price on the same curve", () => {
  const sqrtPriceX96 = getSqrtRatioAtTick(-230270);
  const curve = { kind: "concentrated" as const, token0: TOK1, token1: USDC, liquidity: 10n ** 21n, tickLower: -232000, tickUpper: -228000, sqrtPriceX96, decimals0: 18, decimals1: 6 };
  const c = composition({ curves: [curve], holdings: [{ token: USDC, quantity: 1000 }], prices: new Map([[TOK1, 100], [USDC, 1]]) });
  const today = buildCapitalBreakEven({ chainId: BASE, netCapital: capital(0), composition: c }).walletValueUsd!;
  const target = today * 0.97;
  const view = buildCapitalBreakEven({ chainId: BASE, netCapital: capital(target), composition: c });
  const tok = row(view, `token:${TOK1}`);
  assert.equal(tok.status, "covered");
  assert.ok(tok.breakEvenPriceUsd! < 100 && tok.breakEvenPriceUsd! > 84);
  assert.ok(Math.abs(walletValueAtAssetPrice(c, BASE, `token:${TOK1}`, tok.breakEvenPriceUsd!)! - target) < 1e-6 * target);
});

test("a target above what the position can ever be worth has no price", () => {
  const sqrtPriceX96 = getSqrtRatioAtTick(-230270);
  const curve = { kind: "concentrated" as const, token0: TOK1, token1: USDC, liquidity: 10n ** 21n, tickLower: -232000, tickUpper: -228000, sqrtPriceX96, decimals0: 18, decimals1: 6 };
  const view = buildCapitalBreakEven({
    chainId: BASE,
    netCapital: capital(1e12),
    composition: composition({ curves: [curve], prices: new Map([[TOK1, 100], [USDC, 1]]) }),
  });
  assert.equal(row(view, `token:${TOK1}`).status, "unreachable");
  assert.equal(row(view, `token:${TOK1}`).breakEvenPriceUsd, null);
});

test("a full-range pool position follows its constant-product curve", () => {
  // 10 TOK1 and 1000 USDC at 100: the pool value is 2000; at price p it is 2 * sqrt(10 * 1000 * p).
  const c = composition({
    curves: [{ kind: "full_range", token0: TOK1, token1: USDC, amount0: 10, amount1: 1000 }],
    prices: new Map([[TOK1, 100], [USDC, 1]]),
  });
  const view = buildCapitalBreakEven({ chainId: BASE, netCapital: capital(4000), composition: c });
  assert.equal(view.walletValueUsd, 2000);
  assert.ok(Math.abs(row(view, `token:${TOK1}`).breakEvenPriceUsd! - 400) < 1e-6, "2 * sqrt(10000 * p) = 4000 gives p = 400");
});

test("an asset whose current price is missing has no figure, never an invented one", () => {
  const view = buildCapitalBreakEven({
    chainId: BASE,
    netCapital: capital(1000),
    composition: composition({ holdings: [{ token: TOK1, quantity: 2 }], prices: new Map() }),
  });
  assert.equal(row(view, `token:${TOK1}`).status, "unavailable");
  assert.ok(row(view, `token:${TOK1}`).reasonCodes.includes("capital_asset_price_unavailable"));
});

test("an asset inside a position with no value curve is unavailable with its reason", () => {
  const view = buildCapitalBreakEven({
    chainId: BASE,
    netCapital: capital(1000),
    composition: composition({ holdings: [{ token: TOK1, quantity: 2 }], unsolvable: [TOK1], prices: new Map([[TOK1, 100]]) }),
  });
  assert.equal(row(view, `token:${TOK1}`).status, "unavailable");
  assert.ok(row(view, `token:${TOK1}`).reasonCodes.includes("capital_position_curve_unavailable"));
});

test("net capital that is unavailable makes the figure unavailable", () => {
  const view = buildCapitalBreakEven({
    chainId: BASE,
    netCapital: capital(null, ["capital_net_capital_not_analyzed"], true),
    composition: composition({ holdings: [{ token: TOK1, quantity: 2 }], prices: new Map([[TOK1, 100]]) }),
  });
  assert.equal(view.coverage.state, "unavailable");
  assert.deepEqual(view.coverage.reasonCodes, ["capital_net_capital_not_analyzed"]);
  assert.equal(view.rows.every((item) => item.breakEvenPriceUsd === null), true);
});

test("a partial net capital or wallet value shows the price as partial with its reasons", () => {
  const view = buildCapitalBreakEven({
    chainId: BASE,
    netCapital: capital(1000, ["capital_net_capital_bridge_legs"]),
    composition: composition({ holdings: [{ token: TOK1, quantity: 2 }], prices: new Map([[TOK1, 100]]), reasonCodes: ["capital_wallet_value_unpriced_asset"] }),
  });
  assert.equal(view.coverage.state, "partial");
  assert.deepEqual(view.coverage.reasonCodes, ["capital_net_capital_bridge_legs", "capital_wallet_value_unpriced_asset"]);
  assert.equal(row(view, `token:${TOK1}`).breakEvenPriceUsd, 500);
});

test("a chain with no stablecoin list cannot tell which assets are volatile", () => {
  const view = buildCapitalBreakEven({
    chainId: 10,
    netCapital: capital(1000),
    composition: composition({ holdings: [{ token: TOK1, quantity: 2 }], prices: new Map([[TOK1, 100]]) }),
  });
  assert.equal(view.coverage.state, "unavailable");
  assert.deepEqual(view.coverage.reasonCodes, ["capital_stablecoin_list_unconfigured"]);
  assert.deepEqual(view.rows, []);
});

const flow = (input: Partial<CashFlowRow> & Pick<CashFlowRow, "flowKind">): CashFlowRow => ({
  valueUsd: null, occurredAt: new Date("2026-01-01T00:00:00Z"), coverageStatus: "full", reasonCodes: [], ...input,
});

test("net capital is cash in minus cash out at the event prices", () => {
  const result = netCapitalFromFlows([
    flow({ flowKind: "cash_in", valueUsd: 1000 }),
    flow({ flowKind: "cash_in", valueUsd: 500 }),
    flow({ flowKind: "cash_out", valueUsd: 200 }),
    flow({ flowKind: "swap_in", valueUsd: 9999 }),
    flow({ flowKind: "gas_fee", valueUsd: 5 }),
  ]);
  assert.deepEqual(result, { usd: 1300, reasonCodes: [], unavailable: false });
});

test("net capital with no cash flows stored is unavailable, not zero", () => {
  assert.deepEqual(netCapitalFromFlows([]), { usd: null, reasonCodes: ["capital_net_capital_not_analyzed"], unavailable: true });
});

test("a cash flow with no USD value at its date makes the net capital unavailable", () => {
  const result = netCapitalFromFlows([flow({ flowKind: "cash_in", valueUsd: 1000 }), flow({ flowKind: "cash_out", valueUsd: null })]);
  assert.equal(result.unavailable, true);
  assert.deepEqual(result.reasonCodes, ["capital_net_capital_flow_value_missing"]);
});

test("unresolved, unsigned, partial and bridge flows keep the net capital partial", () => {
  const result = netCapitalFromFlows([
    flow({ flowKind: "cash_in", valueUsd: 1000, reasonCodes: ["third_party_transaction"] }),
    flow({ flowKind: "cash_out", valueUsd: 100, coverageStatus: "partial" }),
    flow({ flowKind: "unresolved" }),
    flow({ flowKind: "bridge_out", valueUsd: 50 }),
  ]);
  assert.equal(result.usd, 900);
  assert.equal(result.unavailable, false);
  assert.deepEqual(result.reasonCodes, [
    "capital_net_capital_bridge_legs",
    "capital_net_capital_contribution_unsigned",
    "capital_net_capital_flow_partial",
    "capital_net_capital_unresolved_flow",
  ]);
});

test("a row shows the current value of its holdings, not the loss if the asset went to zero", () => {
  const c = composition({
    curves: [{ kind: "full_range", token0: TOK1, token1: USDC, amount0: 10, amount1: 1000 }],
    prices: new Map([[TOK1, 100], [USDC, 1]]),
  });
  const tok = row(buildCapitalBreakEven({ chainId: BASE, netCapital: capital(4000), composition: c }), `token:${TOK1}`);
  assert.equal(tok.quantity, 10);
  assert.equal(tok.valueUsd, 1000);
});

test("a wallet whose only AERO is locked still gets an AERO row that says so", () => {
  const view = buildCapitalBreakEven({
    chainId: BASE,
    netCapital: capital(150),
    composition: composition({ fixedUsd: 200, lockedAero: { quantity: 100, usd: 200 }, prices: new Map([[NEW_AERO, 2]]) }),
  });
  const aeroRow = row(view, "AERO");
  assert.equal(aeroRow.status, "covered_at_any_price");
  assert.equal(aeroRow.lockedAero?.quantity, 100);
  assert.ok(aeroRow.reasonCodes.includes("capital_locked_aero_at_current_price"));
  const short = buildCapitalBreakEven({
    chainId: BASE,
    netCapital: capital(500),
    composition: composition({ fixedUsd: 200, lockedAero: { quantity: 100, usd: 200 }, prices: new Map([[NEW_AERO, 2]]) }),
  });
  assert.equal(row(short, "AERO").status, "unreachable");
});

test("unclaimed rewards count in the wallet value and the figure is also given without them", () => {
  const view = buildCapitalBreakEven({
    chainId: BASE,
    netCapital: capital(1000),
    composition: composition({
      holdings: [{ token: TOK1, quantity: 2 }, { token: USDC, quantity: 500 }],
      pending: [{ token: TOK1, quantity: 1 }, { token: USDC, quantity: 50 }],
      prices: new Map([[TOK1, 100], [USDC, 1]]),
    }),
  });
  assert.equal(view.walletValueUsd, 850);
  assert.equal(view.pendingUsd, 150);
  assert.equal(view.resultUsd, -150);
  // With the pending TOK1 (3 in total) and 550 USDC the solved price is (1000 - 550) / 3.
  assert.ok(Math.abs(view.rows[0].breakEvenPriceUsd! - 150) < 1e-6);
  assert.equal(view.withoutPending?.walletValueUsd, 700);
  assert.equal(view.withoutPending?.resultUsd, -300);
  assert.ok(Math.abs(view.withoutPending!.rows[0].breakEvenPriceUsd! - 250) < 1e-6);
});

test("with nothing unclaimed the figure carries no breakdown", () => {
  const view = buildCapitalBreakEven({
    chainId: BASE,
    netCapital: capital(1000),
    composition: composition({ holdings: [{ token: TOK1, quantity: 2 }], prices: new Map([[TOK1, 100]]) }),
  });
  assert.equal(view.pendingUsd, 0);
  assert.equal(view.withoutPending, null);
});

test("an asset held only as unclaimed AERO still gets its break-even row", () => {
  const view = buildCapitalBreakEven({
    chainId: BASE,
    netCapital: capital(100),
    composition: composition({
      holdings: [{ token: USDC, quantity: 40 }],
      pending: [{ token: NEW_AERO, quantity: 10 }],
      prices: new Map([[USDC, 1], [NEW_AERO, 2]]),
    }),
  });
  assert.ok(Math.abs(row(view, "AERO").breakEvenPriceUsd! - 6) < 1e-6);
  assert.equal(view.withoutPending?.rows.find((item) => item.assetKey === "AERO"), undefined, "without them no AERO is held");
});
