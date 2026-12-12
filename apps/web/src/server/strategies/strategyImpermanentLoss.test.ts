import assert from "node:assert/strict";
import test from "node:test";

import {
  STRATEGY_IL_REASONS,
  strategyBaskets,
  type StrategyBasketEvent,
  type StrategyBasketMovement,
} from "@/server/strategies/strategyImpermanentLoss";

const WETH = "0x00000000000000000000000000000000000000aa";
const USDC = "0x00000000000000000000000000000000000000bb";
const AERO = "0x00000000000000000000000000000000000000cc";
const SHARE = "0x00000000000000000000000000000000000000dd";

const move = (tokenAddress: string, direction: "in" | "out", amount: number | null, valueUsd: number | null = null, assetType = "erc20"): StrategyBasketMovement =>
  ({ tokenAddress, direction, amount, valueUsd, assetType });

const deposit = (movements: StrategyBasketMovement[], txHash = "0xdeposit"): StrategyBasketEvent => ({ eventType: "strategy_deposit", txHash, movements });
const withdraw = (movements: StrategyBasketMovement[], txHash = "0xwithdraw"): StrategyBasketEvent => ({ eventType: "strategy_withdraw", txHash, movements });

// 1 WETH and 2000 USDC in; at exit WETH is 3000 and the vault returns 0.5 WETH and 3200 USDC.
const ENTRY = deposit([move(WETH, "out", 1), move(USDC, "out", 2000), move(SHARE, "in", 10)]);
const EXIT = withdraw([move(WETH, "in", 0.5, 1500), move(USDC, "in", 3200, 3200), move(SHARE, "out", 10)]);

function baskets(overrides: Partial<Parameters<typeof strategyBaskets>[0]> = {}) {
  return strategyBaskets({
    protocol: "mellow",
    open: false,
    coverageStatus: "share_level",
    coverageReasonCodes: [],
    shareTokenAddress: SHARE,
    poolTokenAddresses: [WETH, USDC],
    lifecycle: [ENTRY, EXIT],
    rewardTokensByTx: new Set(),
    exitRewardTokenAddresses: new Set([AERO]),
    ...overrides,
  });
}

test("a closed exposure with one withdrawal compares its exit basket with holding its entry basket at exit prices", () => {
  const result = baskets();
  assert.deepEqual(result.entryBasket, [{ tokenAddress: WETH, amount: 1 }, { tokenAddress: USDC, amount: 2000 }]);
  assert.deepEqual(result.exitBasket, [{ tokenAddress: WETH, amount: 0.5, valueUsd: 1500 }, { tokenAddress: USDC, amount: 3200, valueUsd: 3200 }]);
  // HODL: 1 WETH × 3000 + 2000 USDC × 1 = 5000; exit 4700.
  assert.equal(result.hodlValueUsd, 5000);
  assert.equal(result.exitValueUsd, 4700);
  assert.equal(result.ilUsd, -300);
  assert.deepEqual(result.ilReasonCodes, []);
});

test("excess returned in the deposit transaction is not capital entered", () => {
  const result = baskets({ lifecycle: [deposit([move(WETH, "out", 1.2), move(USDC, "out", 2000), move(WETH, "in", 0.2), move(SHARE, "in", 10)]), EXIT] });
  assert.deepEqual(result.entryBasket, [{ tokenAddress: WETH, amount: 1 }, { tokenAddress: USDC, amount: 2000 }]);
  assert.equal(result.ilUsd, -300);
});

test("several deposits add up to one entry basket", () => {
  const result = baskets({ lifecycle: [
    deposit([move(WETH, "out", 0.4), move(USDC, "out", 800), move(SHARE, "in", 4)], "0xd1"),
    deposit([move(WETH, "out", 0.6), move(USDC, "out", 1200), move(SHARE, "in", 6)], "0xd2"),
    EXIT,
  ] });
  assert.deepEqual(result.entryBasket, [{ tokenAddress: WETH, amount: 1 }, { tokenAddress: USDC, amount: 2000 }]);
  assert.equal(result.ilUsd, -300);
});

test("AERO paid as a reward in the withdrawal is not part of the exit basket", () => {
  const exit = withdraw([...EXIT.movements, move(AERO, "in", 50, 40)]);
  const result = baskets({ lifecycle: [ENTRY, exit], rewardTokensByTx: new Set([`0xwithdraw:${AERO}`]) });
  assert.equal(result.exitValueUsd, 4700);
  assert.equal(result.ilUsd, -300);
});

test("an open exposure has no figure while its share value cannot be read", () => {
  const result = baskets({ open: true, lifecycle: [ENTRY] });
  assert.equal(result.ilUsd, null);
  assert.deepEqual(result.ilReasonCodes, [STRATEGY_IL_REASONS.shareValueUnreadable]);
  assert.deepEqual(result.entryBasket, [{ tokenAddress: WETH, amount: 1 }, { tokenAddress: USDC, amount: 2000 }]);
  assert.equal(result.exitBasket, null);
});

test("an open exposure after a partial withdrawal says so", () => {
  const result = baskets({ open: true });
  assert.deepEqual(result.ilReasonCodes, [STRATEGY_IL_REASONS.shareValueUnreadable, "il_unavailable_partial_withdrawal"]);
});

test("several withdrawals leave no single exit to compare with", () => {
  const result = baskets({ lifecycle: [ENTRY, withdraw(EXIT.movements, "0xw1"), withdraw(EXIT.movements, "0xw2")] });
  assert.equal(result.ilUsd, null);
  assert.deepEqual(result.ilReasonCodes, ["il_unavailable_multiple_exits"]);
});

test("shares that arrived or left by transfer leave the baskets unknown", () => {
  const arrived = baskets({ lifecycle: [{ eventType: "strategy_share_transfer_in", txHash: "0xt", movements: [] }, EXIT] });
  assert.equal(arrived.ilUsd, null);
  assert.deepEqual(arrived.ilReasonCodes, ["il_unavailable_transfer_in"]);
  const left = baskets({ lifecycle: [ENTRY, { eventType: "strategy_share_redeem_transfer", txHash: "0xt", movements: [] }] });
  assert.deepEqual(left.ilReasonCodes, [STRATEGY_IL_REASONS.shareTransferOut]);
});

test("a deposit with a token outside the pool, native coin or an unknown quantity has no entry basket", () => {
  for (const extra of [move(AERO, "out", 1), move("0x0000000000000000000000000000000000000000", "out", 1, null, "native"), move(USDC, "out", null)]) {
    const result = baskets({ lifecycle: [deposit([...ENTRY.movements, extra]), EXIT] });
    assert.equal(result.ilUsd, null);
    assert.equal(result.entryBasket, null);
    assert.deepEqual(result.ilReasonCodes, [STRATEGY_IL_REASONS.entryBasketUnresolved]);
  }
});

test("a deposit that returned more than it took, or moved nothing, has no entry basket", () => {
  for (const entry of [deposit([move(WETH, "out", 1), move(WETH, "in", 2)]), deposit([move(SHARE, "in", 10)])]) {
    assert.deepEqual(baskets({ lifecycle: [entry, EXIT] }).ilReasonCodes, [STRATEGY_IL_REASONS.entryBasketUnresolved]);
  }
});

test("an unknown pool leaves the entry basket unresolved", () => {
  assert.deepEqual(baskets({ poolTokenAddresses: null }).ilReasonCodes, [STRATEGY_IL_REASONS.entryBasketUnresolved]);
});

test("a pool token that is also paid as a reward in the withdrawal cannot be split", () => {
  const result = baskets({ poolTokenAddresses: [WETH, USDC], rewardTokensByTx: new Set([`0xwithdraw:${USDC}`]) });
  assert.equal(result.ilUsd, null);
  assert.equal(result.exitBasket, null);
  assert.deepEqual(result.ilReasonCodes, [STRATEGY_IL_REASONS.exitBasketUnresolved]);
});

test("an unexpected token in the withdrawal leaves the exit basket unresolved", () => {
  const exit = withdraw([...EXIT.movements, move(AERO, "in", 50, 40)]);
  assert.deepEqual(baskets({ lifecycle: [ENTRY, exit] }).ilReasonCodes, [STRATEGY_IL_REASONS.exitBasketUnresolved]);
});

test("an exit leg without a price, or an entry token the exit does not price, is not guessed", () => {
  const unpriced = baskets({ lifecycle: [ENTRY, withdraw([move(WETH, "in", 0.5, null), move(USDC, "in", 3200, 3200)])] });
  assert.equal(unpriced.ilUsd, null);
  assert.deepEqual(unpriced.ilReasonCodes, ["il_unavailable_hold_unpriced"]);
  const oneSided = baskets({ lifecycle: [ENTRY, withdraw([move(USDC, "in", 4700, 4700)])] });
  assert.equal(oneSided.ilUsd, null);
  assert.equal(oneSided.exitValueUsd, 4700);
  assert.deepEqual(oneSided.ilReasonCodes, ["il_unavailable_hold_unpriced"]);
});

test("a provider without a confirmed adapter gets no figure", () => {
  const result = baskets({ protocol: "autopilot" });
  assert.equal(result.ilUsd, null);
  assert.equal(result.entryBasket, null);
  assert.deepEqual(result.ilReasonCodes, [STRATEGY_IL_REASONS.providerNotSupported]);
});

test("coverage gaps other than unresolved action evidence leave the figure unavailable", () => {
  const unresolvedOnly = baskets({ coverageStatus: "partial", coverageReasonCodes: ["missing_explicit_evidence"] });
  assert.equal(unresolvedOnly.ilUsd, -300);
  const gap = baskets({ coverageStatus: "partial", coverageReasonCodes: ["price_unavailable"] });
  assert.equal(gap.ilUsd, null);
  assert.deepEqual(gap.ilReasonCodes, ["il_unavailable_coverage", "price_unavailable"]);
  assert.deepEqual(baskets({ coverageStatus: "unknown" }).ilReasonCodes, ["il_unavailable_coverage"]);
});

test("a deposit whose shares this wallet did not receive leaves the entry basket unresolved", () => {
  // `LpWrapper.mint` takes a recipient: paying for another recipient's shares is not this exposure's entry.
  const forOther = deposit([move(WETH, "out", 1), move(USDC, "out", 2000)], "0xother");
  const result = baskets({ lifecycle: [ENTRY, forOther, EXIT] });
  assert.equal(result.ilUsd, null);
  assert.equal(result.entryBasket, null);
  assert.deepEqual(result.ilReasonCodes, [STRATEGY_IL_REASONS.entryBasketUnresolved]);
  // Shares received with an unreadable quantity still show they were received.
  const unreadable = baskets({ lifecycle: [deposit([move(WETH, "out", 1), move(USDC, "out", 2000), { ...move(SHARE, "in", null), amountRaw: "10" }]), EXIT] });
  assert.equal(unreadable.ilUsd, -300);
});

test("an AERO pool's exit without persisted Withdraw amounts cannot tell principal AERO from emissions", () => {
  const exit = withdraw([move(AERO, "in", 1000, 1000), move(USDC, "in", 3700, 3700), move(SHARE, "out", 10)]);
  const entry = deposit([move(AERO, "out", 2000), move(USDC, "out", 2000), move(SHARE, "in", 10)]);
  const result = baskets({ poolTokenAddresses: [AERO, USDC], lifecycle: [entry, exit] });
  assert.equal(result.ilUsd, null);
  assert.equal(result.exitBasket, null);
  assert.deepEqual(result.ilReasonCodes, [STRATEGY_IL_REASONS.exitAmountsNotMaterialized]);
});

// Spec 021 D7: the wrapper's own `Withdraw.amount0/amount1` split principal from emissions in an AERO pool.
const E18 = 10n ** 18n;
const wrapperWithdraw = (amount0: number, amount1: number, overrides: Record<string, unknown> = {}) => ({
  wrapperAddress: SHARE, recipientIsWallet: true,
  amount0Raw: (BigInt(amount0) * E18).toString(), amount1Raw: (BigInt(amount1) * 10n ** 6n).toString(), amount0, amount1, ...overrides,
});
const aeroEntry = deposit([move(AERO, "out", 2000), move(USDC, "out", 2000), move(SHARE, "in", 10)]);
const aeroExit = (wrapperWithdraws?: ReturnType<typeof wrapperWithdraw>[], amounts = { aero: 1100, usdc: 3700 }): StrategyBasketEvent => ({
  ...withdraw([
    { ...move(AERO, "in", amounts.aero, amounts.aero), amountRaw: (BigInt(amounts.aero) * E18).toString() },
    { ...move(USDC, "in", amounts.usdc, amounts.usdc), amountRaw: (BigInt(amounts.usdc) * 10n ** 6n).toString() },
    move(SHARE, "out", 10),
  ]),
  ...(wrapperWithdraws ? { wrapperWithdraws } : {}),
});
const aeroBaskets = (exit: StrategyBasketEvent, overrides: Partial<Parameters<typeof strategyBaskets>[0]> = {}) => baskets({
  poolTokenAddresses: [AERO, USDC],
  lifecycle: [aeroEntry, exit],
  rewardTokensByTx: new Set([`0xwithdraw:${AERO}`]),
  ...overrides,
});

test("an AERO pool's exit uses the wrapper's Withdraw amounts and leaves the emissions out", () => {
  // The wallet received 1100 AERO: 1000 principal from the wrapper and 100 emissions (a reward the exposure owns).
  const result = aeroBaskets(aeroExit([wrapperWithdraw(1000, 3700)]));
  assert.deepEqual(result.exitBasket, [{ tokenAddress: AERO, amount: 1000, valueUsd: 1000 }, { tokenAddress: USDC, amount: 3700, valueUsd: 3700 }]);
  assert.equal(result.exitValueUsd, 4700);
  assert.equal(result.hodlValueUsd, 4000);
  assert.equal(result.ilUsd, 700);
  assert.deepEqual(result.ilReasonCodes, []);
});

test("an AERO pool's exit whose row has no persisted Withdraw amounts needs a new analysis, not a zero", () => {
  const result = aeroBaskets(aeroExit());
  assert.equal(result.ilUsd, null);
  assert.deepEqual(result.ilReasonCodes, [STRATEGY_IL_REASONS.exitAmountsNotMaterialized]);
});

test("an AERO pool's exit with no Withdraw log from its wrapper stays unresolved", () => {
  const result = aeroBaskets(aeroExit([wrapperWithdraw(1000, 3700, { wrapperAddress: "0x00000000000000000000000000000000000000ee" })]));
  assert.equal(result.ilUsd, null);
  assert.deepEqual(result.ilReasonCodes, [STRATEGY_IL_REASONS.exitBasketUnresolved]);
  assert.deepEqual(aeroBaskets(aeroExit([])).ilReasonCodes, [STRATEGY_IL_REASONS.exitBasketUnresolved]);
});

test("several Withdraw logs of the wrapper, or one paid to another recipient, stay unresolved", () => {
  assert.deepEqual(aeroBaskets(aeroExit([wrapperWithdraw(500, 1850), wrapperWithdraw(500, 1850)])).ilReasonCodes, [STRATEGY_IL_REASONS.exitBasketUnresolved]);
  assert.deepEqual(aeroBaskets(aeroExit([wrapperWithdraw(1000, 3700, { recipientIsWallet: false })])).ilReasonCodes, [STRATEGY_IL_REASONS.exitBasketUnresolved]);
});

test("Withdraw amounts the wallet did not receive, or that leave a non-reward token short, stay unresolved", () => {
  // More AERO than the wallet got.
  assert.deepEqual(aeroBaskets(aeroExit([wrapperWithdraw(1200, 3700)])).ilReasonCodes, [STRATEGY_IL_REASONS.exitBasketUnresolved]);
  // USDC is not a reward here, so what the wallet got must be exactly what the wrapper announced.
  assert.deepEqual(aeroBaskets(aeroExit([wrapperWithdraw(1000, 3600)])).ilReasonCodes, [STRATEGY_IL_REASONS.exitBasketUnresolved]);
});

test("Withdraw amounts without a known quantity stay unresolved", () => {
  const result = aeroBaskets(aeroExit([wrapperWithdraw(1000, 3700, { amount0: null })]));
  assert.deepEqual(result.ilReasonCodes, [STRATEGY_IL_REASONS.exitBasketUnresolved]);
});

test("a pool without AERO ignores the Withdraw amounts and keeps using the transfers", () => {
  const result = baskets({ lifecycle: [ENTRY, { ...EXIT, wrapperWithdraws: [wrapperWithdraw(1, 1)] }] });
  assert.equal(result.ilUsd, -300);
});
