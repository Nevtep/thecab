import assert from "node:assert/strict";
import test from "node:test";

import { accountCashAndResidualInventory, runChronologicalAccounting, toCashFlowValues, toResidualInventoryValues } from "./index";
import type { EngineV2DomainEventLike } from "./index";

const walletAddress = "0x0000000000000000000000000000000000000001";

function event(overrides: Partial<EngineV2DomainEventLike>): EngineV2DomainEventLike {
  return {
    id: overrides.id ?? "event-1",
    chainId: 8453,
    walletAddress,
    eventType: "cash_in",
    eventFamily: "cashflow",
    occurredAt: new Date("2026-01-01T00:00:00.000Z"),
    txHash: "0xabc",
    sequenceIndex: 0,
    coverageStatus: "full",
    confidence: "high",
    reasonCodes: [],
    ...overrides,
  };
}

test("accountCashAndResidualInventory tracks chronological cash-in, swap, cash-out, and residual balances", () => {
  const token = "0x00000000000000000000000000000000000000aa";
  const result = accountCashAndResidualInventory({
    events: [
      event({ id: "1", eventType: "cash_in", evidenceJson: { movements: [{ direction: "in", tokenAddress: token, amountRaw: "100", amountUsd: "100" }] } }),
      event({ id: "2", eventType: "swap", eventFamily: "swap", sequenceIndex: 1, evidenceJson: { movements: [{ direction: "out", tokenAddress: token, amountRaw: "40", amountUsd: "40" }] } }),
      event({ id: "3", eventType: "cash_out", sequenceIndex: 2, evidenceJson: { movements: [{ direction: "out", tokenAddress: token, amountRaw: "10", amountUsd: "10" }] } }),
    ],
  });

  assert.deepEqual(result.cashFlows.map((flow) => flow.flowKind), ["cash_in", "swap_out", "cash_out"]);
  assert.equal(result.residualInventory[0]?.tokenAddress, token);
  assert.equal(result.residualInventory[0]?.amountRaw, "50");
});

test("accountCashAndResidualInventory tracks pool-scoped residual lots by source withdrawal", () => {
  const token = "0x00000000000000000000000000000000000000aa";
  const poolId = "8453:0xpool";
  const result = accountCashAndResidualInventory({
    events: [
      event({
        id: "withdraw-1",
        eventType: "manual_position_withdraw",
        eventFamily: "deposit",
        evidenceJson: { movements: [{ direction: "in", tokenAddress: token, amountRaw: "100", amountUsd: "100" }] },
        metadataJson: { poolId },
      }),
    ],
  });

  assert.equal(result.residualInventory[0]?.poolId, poolId);
  assert.equal(result.residualInventory[0]?.sourceWithdrawalId, "withdraw-1");
  assert.equal(result.residualInventory[0]?.tokenAddress, token);
  assert.equal(result.residualInventory[0]?.amountRaw, "100");
});

test("runChronologicalAccounting emits derived same-pool rebalance without removing primitive events", () => {
  const token0 = "0x00000000000000000000000000000000000000aa";
  const token1 = "0x00000000000000000000000000000000000000bb";
  const poolId = "8453:0xpool";
  const output = runChronologicalAccounting({
    poolTokensByPoolId: new Map([[poolId, [token0, token1]]]),
    events: [
      event({
        id: "withdraw-1",
        eventType: "manual_position_withdraw",
        eventFamily: "deposit",
        txHash: "0xwithdraw",
        evidenceJson: { movements: [{ direction: "in", tokenAddress: token0, amountRaw: "100", amountUsd: "100" }] },
        metadataJson: { poolId },
      }),
      event({
        id: "swap-1",
        eventType: "swap",
        eventFamily: "swap",
        txHash: "0xswap",
        sequenceIndex: 1,
        occurredAt: new Date("2026-01-01T00:01:00.000Z"),
        evidenceJson: {
          movements: [
            { direction: "out", tokenAddress: token0, amountRaw: "100", amountUsd: "100" },
            { direction: "in", tokenAddress: token1, amountRaw: "90", amountUsd: "90" },
          ],
        },
      }),
      event({
        id: "deposit-1",
        eventType: "manual_position_created",
        eventFamily: "deposit",
        txHash: "0xdeposit",
        sequenceIndex: 2,
        occurredAt: new Date("2026-01-01T00:02:00.000Z"),
        evidenceJson: { movements: [{ direction: "out", tokenAddress: token1, amountRaw: "90", amountUsd: "90" }] },
        metadataJson: { poolId },
      }),
    ],
  });

  assert.deepEqual(output.events.map((item) => item.id), ["withdraw-1", "swap-1", "deposit-1"]);
  assert.equal(output.rebalances.length, 1);
  assert.equal(output.rebalances[0]?.poolId, poolId);
  assert.equal(output.rebalances[0]?.sourceWithdrawalId, "withdraw-1");
  assert.deepEqual(output.rebalances[0]?.swapEventIds, ["swap-1"]);
  assert.equal(output.rebalances[0]?.depositEventId, "deposit-1");
  assert.equal(output.rebalances[0]?.withdrawnCapitalUsd, "100");
  assert.equal(output.rebalances[0]?.redeployedCapitalUsd, "90");
  assert.equal(output.rebalances[0]?.capitalDeltaUsd, "-10");
});

test("runChronologicalAccounting sorts oldest transaction first before projection", () => {
  const output = runChronologicalAccounting({
    events: [
      event({ id: "newer", txHash: "0x2", occurredAt: new Date("2026-01-02T00:00:00.000Z") }),
      event({ id: "older", txHash: "0x1", occurredAt: new Date("2026-01-01T00:00:00.000Z") }),
    ],
  });

  assert.deepEqual(output.events.map((item) => item.id), ["older", "newer"]);
});

test("accounting repository value builders preserve chain and wallet identity", () => {
  const source = event({ id: "source", evidenceJson: { movements: [{ tokenAddress: "0xabc", amountRaw: "1" }] } });
  const cashFlow = toCashFlowValues({ event: source, flowKind: "cash_in", tokenAddress: "0x00000000000000000000000000000000000000aa" });
  const residual = toResidualInventoryValues({
    chainId: source.chainId,
    walletAddress: source.walletAddress,
    tokenAddress: "0x00000000000000000000000000000000000000aa",
    amountRaw: "1",
  });

  assert.equal(cashFlow.chainId, 8453);
  assert.equal(cashFlow.walletAddress, walletAddress);
  assert.equal(residual.tokenAddress, "0x00000000000000000000000000000000000000aa");
});

test("internal movements from canonical extraction never become swap inflows", async () => {
  const { extractCanonicalMovements } = await import("@/server/analysis/engine-v2/canonicalization");
  const wallet = walletAddress;
  const movements = extractCanonicalMovements({
    walletAddress: wallet,
    transaction: {
      hash: "0xswap",
      from_address: "0x00000000000000000000000000000000000000b1",
      to_address: "0x00000000000000000000000000000000000000c1",
      value: "10",
      logs: [],
      internal_transactions: [{ from: "0x00000000000000000000000000000000000000c1", to: wallet, value: "1" }],
    } as never,
  }).map((movement) => ({ direction: movement.direction, tokenAddress: movement.tokenAddress ?? null, amountRaw: movement.amountRaw ?? null }));
  assert.deepEqual(movements.map((movement) => movement.direction), ["internal", "in"]);

  const result = accountCashAndResidualInventory({
    events: [event({ id: "swap-1", eventType: "swap", eventFamily: "swap", evidenceJson: { movements } })],
  });
  // Only the 1 ETH the wallet received is a swap flow; the unrelated 10 ETH is not.
  assert.deepEqual(result.cashFlows.map((flow) => [flow.flowKind, flow.amountRaw]), [["swap_in", "1"]]);
});

test("legacy directionIn movements keep their direction", () => {
  const token = "0x00000000000000000000000000000000000000aa";
  const result = accountCashAndResidualInventory({
    events: [event({ id: "1", eventType: "cash_in", evidenceJson: { movements: [{ directionIn: true, tokenAddress: token, amountRaw: "7" }] } })],
  });
  assert.equal(result.residualInventory[0]?.amountRaw, "7");
});

test("cash-in and cash-out events only book movements in their own direction", () => {
  const token = "0x00000000000000000000000000000000000000aa";
  const result = accountCashAndResidualInventory({
    events: [
      event({ id: "in-1", eventType: "cash_in", evidenceJson: { movements: [
        { direction: "in", tokenAddress: token, amountRaw: "100" },
        { direction: "out", tokenAddress: token, amountRaw: "30" },
      ] } }),
      event({ id: "out-1", eventType: "cash_out", sequenceIndex: 1, evidenceJson: { movements: [
        { direction: "out", tokenAddress: token, amountRaw: "20" },
        { direction: "in", tokenAddress: token, amountRaw: "5" },
      ] } }),
    ],
  });
  assert.deepEqual(result.cashFlows.map((flow) => [flow.flowKind, flow.amountRaw]), [["cash_in", "100"], ["cash_out", "20"]]);
  assert.equal(result.residualInventory[0]?.amountRaw, "80");
});

const PAIR_A = "0x00000000000000000000000000000000000000a1";
const PAIR_B = "0x00000000000000000000000000000000000000b1";
const OUTSIDE = "0x00000000000000000000000000000000000000c1";
const POOL = "8453:0xpool";
const OTHER_POOL = "8453:0xother";

const move = (direction: "in" | "out", tokenAddress: string, amountRaw: string, amountUsd = amountRaw) =>
  ({ direction, tokenAddress, amountRaw, amountUsd });

function step(id: string, minute: number, eventType: string, movements: ReturnType<typeof move>[], poolId?: string) {
  return event({
    id,
    eventType,
    eventFamily: eventType === "swap" ? "swap" : "deposit",
    sequenceIndex: minute,
    occurredAt: new Date(Date.UTC(2026, 0, 1, 0, minute)),
    txHash: `0x${id}`,
    evidenceJson: { movements },
    ...(poolId ? { metadataJson: { poolId } } : {}),
  });
}

const pairs = new Map([[POOL, [PAIR_A, PAIR_B]], [OTHER_POOL, [PAIR_A, PAIR_B]]]);

function openByPool(result: ReturnType<typeof accountCashAndResidualInventory>) {
  return result.residualInventory
    .filter((item) => item.poolId)
    .map((item) => [item.poolId, item.tokenAddress, item.amountRaw, item.valueUsdAtEvent]);
}

test("a swap into the pool's other token keeps the idle balance in that pool without being a rebalance", () => {
  const result = accountCashAndResidualInventory({
    poolTokensByPoolId: pairs,
    events: [
      step("withdraw", 0, "manual_position_withdraw", [move("in", PAIR_A, "100")], POOL),
      step("swap", 1, "swap", [move("out", PAIR_A, "40"), move("in", PAIR_B, "80", "40")]),
    ],
  });

  assert.deepEqual(openByPool(result), [[POOL, PAIR_A, "60", "60"], [POOL, PAIR_B, "80", "40"]]);
  assert.deepEqual(result.rebalances, []);
  assert.equal(result.residualValueChanges.reduce((sum, change) => sum + (change.valueUsdDelta ?? 0), 0), 100);
});

test("a swap into a token outside the pool pair is a liquidation", () => {
  const result = accountCashAndResidualInventory({
    poolTokensByPoolId: pairs,
    events: [
      step("withdraw", 0, "manual_position_withdraw", [move("in", PAIR_A, "100")], POOL),
      step("swap", 1, "swap", [move("out", PAIR_A, "100"), move("in", OUTSIDE, "7", "100")]),
    ],
  });

  assert.deepEqual(openByPool(result), []);
  assert.equal(result.residualValueChanges.reduce((sum, change) => sum + (change.valueUsdDelta ?? 0), 0), 0);
});

test("balances are spent in the order they arrived, and a swap splits its proceeds by source", () => {
  const result = accountCashAndResidualInventory({
    poolTokensByPoolId: pairs,
    events: [
      step("cashin", 0, "cash_in", [move("in", PAIR_A, "30")]),
      step("withdraw", 1, "manual_position_withdraw", [move("in", PAIR_A, "100")], POOL),
      step("other", 2, "manual_position_withdraw", [move("in", PAIR_A, "100")], OTHER_POOL),
      // 30 free, then 100 from the first pool and 20 from the second.
      step("swap", 3, "swap", [move("out", PAIR_A, "150"), move("in", PAIR_B, "300", "150")]),
    ],
  });

  assert.deepEqual(openByPool(result), [
    [OTHER_POOL, PAIR_A, "80", "80"],
    [POOL, PAIR_B, "200", "100"],
    [OTHER_POOL, PAIR_B, "40", "20"],
  ]);
});

test("a deposit spends its own pool's idle balance before older balances", () => {
  const result = accountCashAndResidualInventory({
    poolTokensByPoolId: pairs,
    events: [
      step("other", 0, "manual_position_withdraw", [move("in", PAIR_A, "50")], OTHER_POOL),
      step("withdraw", 1, "manual_position_withdraw", [move("in", PAIR_A, "100")], POOL),
      step("deposit", 2, "manual_position_created", [move("out", PAIR_A, "100")], POOL),
    ],
  });

  assert.deepEqual(openByPool(result), [[OTHER_POOL, PAIR_A, "50", "50"]]);
  assert.deepEqual(result.rebalances.map((item) => item.poolId), [POOL]);
});

test("a rebalance adds every token leg and counts only the part that was redeployed", () => {
  const token0 = "0x00000000000000000000000000000000000000aa";
  const token1 = "0x00000000000000000000000000000000000000bb";
  const poolId = "8453:0xpool";
  const leg = (direction: "in" | "out", tokenAddress: string, amount: string) => ({ direction, tokenAddress, amountRaw: amount, amountUsd: amount });
  const output = runChronologicalAccounting({
    events: [
      event({
        id: "withdraw-1", eventType: "manual_position_withdraw", eventFamily: "deposit", txHash: "0xw",
        evidenceJson: { movements: [leg("in", token0, "100"), leg("in", token1, "50")] }, metadataJson: { poolId },
      }),
      event({
        id: "deposit-1", eventType: "manual_position_created", eventFamily: "deposit", txHash: "0xd", sequenceIndex: 1,
        occurredAt: new Date("2026-01-01T00:02:00.000Z"),
        evidenceJson: { movements: [leg("out", token0, "40"), leg("out", token1, "50")] }, metadataJson: { poolId },
      }),
    ],
  });

  const [rebalance] = output.rebalances;
  assert.deepEqual(
    [rebalance?.withdrawnCapitalUsd, rebalance?.redeployedCapitalUsd, rebalance?.capitalDeltaUsd],
    ["90", "90", "0"],
  );
});

test("tokens a withdrawal also paid out do not become part of the pool pair", () => {
  const result = accountCashAndResidualInventory({
    poolTokensByPoolId: pairs,
    events: [
      step("exit", 0, "manual_position_withdraw", [move("in", PAIR_A, "100"), move("in", OUTSIDE, "5")], POOL),
      step("swap", 1, "swap", [move("out", PAIR_A, "100"), move("in", OUTSIDE, "7", "100")]),
    ],
  });

  assert.deepEqual(openByPool(result), [[POOL, OUTSIDE, "5", "5"]]);
});

test("swap proceeds keep one lot per source withdrawal of the same pool", () => {
  const result = accountCashAndResidualInventory({
    poolTokensByPoolId: pairs,
    events: [
      step("first", 0, "manual_position_withdraw", [move("in", PAIR_A, "100")], POOL),
      step("second", 1, "manual_position_withdraw", [move("in", PAIR_A, "300")], POOL),
      step("swap", 2, "swap", [move("out", PAIR_A, "400"), move("in", PAIR_B, "800", "400")]),
    ],
  });

  const open = result.residualInventory.filter((item) => item.poolId);
  assert.deepEqual(open.map((item) => [item.sourceWithdrawalId, item.amountRaw]), [["first", "200"], ["second", "600"]]);
});

test("a swap that returns two pool tokens never gives each the whole withdrawal value", () => {
  const result = accountCashAndResidualInventory({
    poolTokensByPoolId: pairs,
    events: [
      step("withdraw", 0, "manual_position_withdraw", [move("in", PAIR_A, "100")], POOL),
      step("swap", 1, "swap", [move("out", PAIR_A, "100"), move("in", PAIR_B, "80", "80"), move("in", PAIR_A, "20", "20")]),
      step("deposit", 2, "manual_position_created", [move("out", PAIR_B, "80", "80"), move("out", PAIR_A, "20", "20")], POOL),
    ],
  });

  assert.deepEqual(result.rebalances.map((item) => [item.withdrawnCapitalUsd, item.capitalDeltaUsd]), [[null, null]]);
});

test("one token spent across several transfers is still a single-token swap", () => {
  const result = accountCashAndResidualInventory({
    poolTokensByPoolId: pairs,
    events: [
      step("cashin", 0, "cash_in", [move("in", PAIR_A, "30")]),
      step("withdraw", 1, "manual_position_withdraw", [move("in", PAIR_A, "100")], POOL),
      step("swap", 2, "swap", [move("out", PAIR_A, "30"), move("out", PAIR_A, "50"), move("in", PAIR_B, "80")]),
    ],
  });

  assert.deepEqual(openByPool(result), [[POOL, PAIR_A, "50", "50"], [POOL, PAIR_B, "50", "50"]]);
});

test("an unattributed spend still leaves the queue", () => {
  const result = accountCashAndResidualInventory({
    poolTokensByPoolId: pairs,
    events: [
      step("cashin", 0, "cash_in", [move("in", PAIR_A, "100")]),
      step("withdraw", 1, "manual_position_withdraw", [move("in", PAIR_A, "100")], POOL),
      step("unknown", 2, "third_party_transaction_unattributed", [move("out", PAIR_A, "100")]),
      step("cashout", 3, "cash_out", [move("out", PAIR_A, "100")]),
    ],
  });

  assert.deepEqual(openByPool(result), []);
});

test("a bridge of the wallet moves its funds between chains without booking capital in or out", () => {
  const token = "0x00000000000000000000000000000000000000aa";
  const result = accountCashAndResidualInventory({
    events: [
      event({ id: "in-1", eventType: "cash_in_token_transfer", evidenceJson: { movements: [{ direction: "in", tokenAddress: token, amountRaw: "100" }] } }),
      event({ id: "bridge-out", eventType: "bridge_transfer_out", eventFamily: "transfer", sequenceIndex: 1, evidenceJson: { movements: [
        { direction: "out", tokenAddress: token, amountRaw: "100" },
        { direction: "out", tokenAddress: null, assetType: "native", amountRaw: "3" },
      ] } }),
      event({ id: "bridge-in", eventType: "bridge_transfer_in", eventFamily: "transfer", sequenceIndex: 2, evidenceJson: { movements: [
        { direction: "in", tokenAddress: token, amountRaw: "95" },
      ] } }),
    ],
  });
  assert.deepEqual(result.cashFlows.map((flow) => [flow.flowKind, flow.tokenAddress, flow.amountRaw]), [
    ["cash_in", token, "100"],
    ["bridge_out", token, "100"],
    ["bridge_out", "0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee", "3"],
    ["bridge_in", token, "95"],
  ]);
  assert.equal(result.residualInventory[0]?.amountRaw, "95");
});

test("the native fee of the wallet's own cross-chain call leaves like a bridge, never as capital out", () => {
  const result = accountCashAndResidualInventory({
    events: [
      event({ id: "in-1", eventType: "cash_in_native_internal", evidenceJson: { movements: [{ direction: "in", tokenAddress: null, assetType: "native", amountRaw: "10" }] } }),
      event({ id: "call", eventType: "bridge_remote_call", eventFamily: "transfer", sequenceIndex: 1, evidenceJson: { movements: [
        { direction: "out", tokenAddress: null, assetType: "native", amountRaw: "4" },
      ] } }),
    ],
  });
  assert.deepEqual(result.cashFlows.map((flow) => [flow.flowKind, flow.amountRaw]), [
    ["cash_in", "10"],
    ["bridge_out", "4"],
  ]);
});

test("each idle lot says how much of its token arrived before it and how much the wallet holds by the books", () => {
  const result = accountCashAndResidualInventory({
    poolTokensByPoolId: pairs,
    events: [
      step("cashin", 0, "cash_in", [move("in", PAIR_A, "30")]),
      step("withdraw", 1, "manual_position_withdraw", [move("in", PAIR_A, "100")], POOL),
      step("other", 2, "manual_position_withdraw", [move("in", PAIR_A, "100")], OTHER_POOL),
    ],
  });

  assert.deepEqual(result.idleLots.map((lot) => [lot.poolId, lot.tokenAddress, lot.amountRaw, lot.aheadRaw, lot.walletBookedRaw, lot.valueUsd]), [
    [POOL, PAIR_A, "100", "30", "230", "100"],
    [OTHER_POOL, PAIR_A, "100", "130", "230", "100"],
  ]);
});
