/** Spec 018 FR-012: what happened to the AERO the deposits earned, in the engine's arrival order. */
import assert from "node:assert/strict";
import test from "node:test";

import { accountCashAndResidualInventory } from "./cash-residual-accounting";
import { depositEarnedAeroFates, earnedAeroArrivals, type EarnedAeroOutflow } from "./earned-aero";

const WALLET = "0x0000000000000000000000000000000000000001";
const AERO = "0x3f5bf3edac59d650d8fdf9657a71f2f904a3a4ee";
const LEGACY = "0x940181a94a35a4569e4529a3cdfb74e38fd98631";
const USDC = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913";
const WETH = "0x4200000000000000000000000000000000000006";

type Movement = { direction: "in" | "out"; tokenAddress: string; amountRaw: string; valueUsdAtEvent?: string };

const event = (id: string, eventType: string, eventFamily: string, minute: number, movements: Movement[], metadata: Record<string, unknown> = {}) => ({
  id, chainId: 8453, walletAddress: WALLET, eventFamily, eventType,
  occurredAt: new Date(Date.UTC(2026, 0, 1, 0, minute)), txHash: `0x${id}`, sequenceIndex: 0,
  coverageStatus: "full", confidence: "high", reasonCodes: [], metadataJson: metadata,
  evidenceJson: { movements: movements.map((movement) => ({ assetType: "erc20", ...movement })) },
});

const claim = (id: string, minute: number, amountRaw: string, tokenAddress = AERO) =>
  event(id, "manual_gauge_reward_claim", "reward", minute, [{ direction: "in", tokenAddress, amountRaw }]);

const earned = (entries: Array<[string, string, string]>) => {
  const map = new Map<string, Map<string, bigint>>();
  for (const [eventId, token, amount] of entries) map.set(eventId, new Map([[token, BigInt(amount)]]));
  return map;
};

test("earned AERO still in the wallet is held", () => {
  const { earnedAero } = accountCashAndResidualInventory({
    events: [claim("c1", 0, "100")],
    earnedArrivals: earned([["c1", AERO, "100"]]),
  });
  assert.equal(earnedAero.claimedRaw, "100");
  assert.equal(earnedAero.heldRaw, "100");
  assert.deepEqual(earnedAero.outflows, []);
  assert.deepEqual(earnedAero.reasonCodes, []);
});

test("a swap spends the oldest AERO first and counts earned AERO at its share of the proceeds", () => {
  const { earnedAero } = accountCashAndResidualInventory({
    events: [
      event("buy", "cash_in_token_transfer", "cash", 0, [{ direction: "in", tokenAddress: AERO, amountRaw: "50" }]),
      claim("c1", 1, "100"),
      event("s", "swap_exact_tokens", "swap", 2, [
        { direction: "out", tokenAddress: AERO, amountRaw: "100", valueUsdAtEvent: "80" },
        { direction: "in", tokenAddress: USDC, amountRaw: "90000000", valueUsdAtEvent: "90" },
      ]),
    ],
    earnedArrivals: earned([["c1", AERO, "100"]]),
  });
  // 50 bought AERO went first; 50 earned AERO were sold, for half of the 90 USD received.
  assert.deepEqual(earnedAero.outflows.map((flow) => [flow.purpose, flow.amountRaw, flow.proceedsUsd]), [["swap", "50", "45"]]);
  assert.equal(earnedAero.heldRaw, "50");
});

test("earned AERO that is staked or sent away is told apart by purpose", () => {
  const { earnedAero } = accountCashAndResidualInventory({
    events: [
      claim("c1", 0, "100"),
      event("lock", "governance_lock_created", "governance", 1, [{ direction: "out", tokenAddress: AERO, amountRaw: "30" }]),
      event("send", "cash_out_token_transfer", "cash", 2, [{ direction: "out", tokenAddress: AERO, amountRaw: "20" }]),
    ],
    links: lockLinks("lock") as never,
    earnedArrivals: earned([["c1", AERO, "100"]]),
  });
  assert.deepEqual(earnedAero.outflows.map((flow) => [flow.purpose, flow.amountRaw]), [["lock", "30"], ["cash_out", "20"]]);
  assert.equal(earnedAero.heldRaw, "50");
  // The unpriced transfer is a withdrawal with no stored price: partial, not a guess.
  assert.deepEqual(earnedAero.reasonCodes, ["earned_aero_withdrawal_price_missing"]);
});

test("earned AERO sent out of the wallet is a withdrawal, sold at the transfer-time price, oldest AERO first", () => {
  const { earnedAero } = accountCashAndResidualInventory({
    events: [
      event("buy", "cash_in_token_transfer", "cash", 0, [{ direction: "in", tokenAddress: AERO, amountRaw: "50" }]),
      claim("c1", 1, "100"),
      // 100 AERO leave at 0.3 USD each: the 50 bought AERO go first, 50 earned AERO are withdrawn for 15.
      event("gift", "cash_out_token_transfer", "cash", 2, [{ direction: "out", tokenAddress: AERO, amountRaw: "100", valueUsdAtEvent: "30" }]),
    ],
    earnedArrivals: earned([["c1", AERO, "100"]]),
  });
  assert.deepEqual(earnedAero.outflows.map((flow) => [flow.purpose, flow.amountRaw, flow.proceedsUsd]), [["cash_out", "50", "15"]]);
  assert.equal(earnedAero.heldRaw, "50");
  assert.deepEqual(earnedAero.reasonCodes, []);
});

test("earned AERO withdrawn with no stored price at the transfer stays unresolved, never guessed", () => {
  const { earnedAero } = accountCashAndResidualInventory({
    events: [
      claim("c1", 0, "100"),
      event("gift", "cash_out_token_transfer", "cash", 1, [{ direction: "out", tokenAddress: AERO, amountRaw: "40" }]),
    ],
    earnedArrivals: earned([["c1", AERO, "100"]]),
  });
  assert.deepEqual(earnedAero.outflows.map((flow) => [flow.purpose, flow.proceedsUsd]), [["cash_out", null]]);
  assert.deepEqual(earnedAero.reasonCodes, ["earned_aero_withdrawal_price_missing"]);
});

test("a withdrawal priced only by a stale quote does not count as resolved proceeds", () => {
  const { earnedAero } = accountCashAndResidualInventory({
    events: [
      claim("c1", 0, "100"),
      event("gift", "cash_out_token_transfer", "cash", 1, [{ direction: "out", tokenAddress: AERO, amountRaw: "40", valueUsdAtEvent: "12", priceStale: true } as Movement]),
    ],
    earnedArrivals: earned([["c1", AERO, "100"]]),
  });
  assert.deepEqual(earnedAero.outflows.map((flow) => [flow.purpose, flow.proceedsUsd]), [["cash_out", null]]);
  assert.deepEqual(earnedAero.reasonCodes, ["earned_aero_withdrawal_price_missing"]);
});

test("a bridge of earned AERO stays a bridge: no proceeds even when the movement has a value", () => {
  const { earnedAero } = accountCashAndResidualInventory({
    events: [
      claim("c1", 0, "100"),
      event("b", "bridge_transfer_out", "bridge", 1, [{ direction: "out", tokenAddress: AERO, amountRaw: "10", valueUsdAtEvent: "3" }]),
    ],
    earnedArrivals: earned([["c1", AERO, "100"]]),
  });
  assert.deepEqual(earnedAero.outflows.map((flow) => [flow.purpose, flow.proceedsUsd]), [["bridge_out", null]]);
  assert.deepEqual(earnedAero.reasonCodes, ["earned_aero_bridged"]);
});

test("a swap whose proceeds cannot be split, or are unpriced, leaves its earned AERO without proceeds", () => {
  const { earnedAero } = accountCashAndResidualInventory({
    events: [
      claim("c1", 0, "100"),
      event("s1", "swap_exact_tokens", "swap", 1, [
        { direction: "out", tokenAddress: AERO, amountRaw: "10" },
        { direction: "out", tokenAddress: WETH, amountRaw: "1" },
        { direction: "in", tokenAddress: USDC, amountRaw: "5", valueUsdAtEvent: "5" },
      ]),
      event("s2", "swap_exact_tokens", "swap", 2, [
        { direction: "out", tokenAddress: AERO, amountRaw: "10" },
        { direction: "in", tokenAddress: USDC, amountRaw: "5" },
      ]),
    ],
    earnedArrivals: earned([["c1", AERO, "100"]]),
  });
  assert.deepEqual(earnedAero.outflows.map((flow) => [flow.purpose, flow.proceedsUsd]), [["swap", null], ["swap", null]]);
  assert.deepEqual(earnedAero.reasonCodes, ["earned_aero_swap_proceeds_unknown"]);
});

test("earned AERO deployed or moved in an unclassified way is not classified", () => {
  const { earnedAero } = accountCashAndResidualInventory({
    events: [
      claim("c1", 0, "100"),
      event("u", "unclassified_transaction", "activity", 1, [{ direction: "out", tokenAddress: AERO, amountRaw: "10" }]),
      event("b", "bridge_transfer_out", "bridge", 2, [{ direction: "out", tokenAddress: AERO, amountRaw: "10" }]),
    ],
    earnedArrivals: earned([["c1", AERO, "100"]]),
  });
  assert.deepEqual(earnedAero.outflows.map((flow) => flow.purpose), ["unclassified", "bridge_out"]);
  assert.deepEqual(earnedAero.reasonCodes, ["earned_aero_outflow_unclassified", "earned_aero_bridged"]);
});

test("earned legacy AERO stays earned through its 1:1 migration", () => {
  const { earnedAero } = accountCashAndResidualInventory({
    events: [
      claim("c1", 0, "100", LEGACY),
      event("m", "liquid_migrated", "migration", 1, [
        { direction: "out", tokenAddress: LEGACY, amountRaw: "100" },
        { direction: "in", tokenAddress: AERO, amountRaw: "100" },
      ], { fromTokenAddress: LEGACY, toTokenAddress: AERO }),
      event("s", "swap_exact_tokens", "swap", 2, [
        { direction: "out", tokenAddress: AERO, amountRaw: "40" },
        { direction: "in", tokenAddress: USDC, amountRaw: "30", valueUsdAtEvent: "30" },
      ]),
    ],
    earnedArrivals: earned([["c1", LEGACY, "100"]]),
  });
  assert.deepEqual(earnedAero.outflows.map((flow) => [flow.purpose, flow.amountRaw, flow.proceedsUsd]), [["swap", "40", "30"]]);
  assert.equal(earnedAero.heldRaw, "60");
});

test("earned AERO the books never saw arrive is reported, not assumed held", () => {
  const { earnedAero } = accountCashAndResidualInventory({
    events: [claim("c1", 0, "60")],
    earnedArrivals: earned([["c1", AERO, "100"]]),
  });
  assert.equal(earnedAero.claimedRaw, "60");
  assert.deepEqual(earnedAero.reasonCodes, ["earned_aero_arrival_untracked"]);
});

test("without earned arrivals nothing changes and nothing is earned", () => {
  const events = [claim("c1", 0, "100"), event("s", "swap_exact_tokens", "swap", 1, [
    { direction: "out", tokenAddress: AERO, amountRaw: "40" },
    { direction: "in", tokenAddress: USDC, amountRaw: "30", valueUsdAtEvent: "30" },
  ])];
  const plain = accountCashAndResidualInventory({ events });
  assert.deepEqual(plain.earnedAero, { claimedRaw: "0", heldRaw: "0", heldByTokenRaw: {}, heldClaims: [], lockedClaims: [], lockUnresolvedClaims: [], outflows: [], reasonCodes: [] });
  // Following earned AERO changes no other figure of the books.
  const followed = accountCashAndResidualInventory({ events, earnedArrivals: earned([["c1", AERO, "100"]]) });
  assert.deepEqual({ ...followed, earnedAero: null }, { ...plain, earnedAero: null });
});

test("earned arrivals are the AERO claims owned by manual deposits", () => {
  const reward = (overrides: Record<string, unknown>) => ({
    rewardId: "r", sourceDomainEventId: "c1", rewardType: "reward_claim", tokenAddress: AERO, amountRaw: "100", amountUsd: "1",
    ownerStatus: "manual_deposit", linkedEntityId: "8453:0xpm:1", poolId: null, affectsTotals: true, poolContribution: "contributes",
    coverageStatus: "full", confidence: "high", reasonCodes: [], txHash: "0x", occurredAt: new Date(0), ...overrides,
  });
  const arrivals = earnedAeroArrivals([
    reward({}),
    reward({ amountRaw: "5", tokenAddress: LEGACY }),
    reward({ ownerStatus: "strategy" }),
    reward({ affectsTotals: false }),
    reward({ tokenAddress: USDC }),
    reward({ sourceDomainEventId: null }),
  ] as never, 8453);
  assert.deepEqual([...arrivals.entries()].map(([id, tokens]) => [id, [...tokens.entries()]]), [["c1", [[AERO, 100n], [LEGACY, 5n]]]]);
});

// Copilot cycle 1 (PR #27) -----------------------------------------------------

test("a swap that received several tokens leaves its earned AERO without proceeds, even when all are priced", () => {
  const { earnedAero } = accountCashAndResidualInventory({
    events: [
      claim("c1", 0, "100"),
      event("s", "swap_exact_tokens", "swap", 1, [
        { direction: "out", tokenAddress: AERO, amountRaw: "100" },
        { direction: "in", tokenAddress: USDC, amountRaw: "40000000", valueUsdAtEvent: "40" },
        { direction: "in", tokenAddress: WETH, amountRaw: "1", valueUsdAtEvent: "40" },
      ]),
    ],
    earnedArrivals: earned([["c1", AERO, "100"]]),
  });
  assert.deepEqual(earnedAero.outflows.map((flow) => [flow.purpose, flow.proceedsUsd]), [["swap", null]]);
  assert.deepEqual(earnedAero.reasonCodes, ["earned_aero_swap_proceeds_unknown"]);
});

test("migrated legacy AERO keeps its arrival order, so older bought AERO is sold first", () => {
  const { earnedAero } = accountCashAndResidualInventory({
    events: [
      event("buy", "cash_in_token_transfer", "cash", 0, [{ direction: "in", tokenAddress: LEGACY, amountRaw: "50" }]),
      claim("c1", 1, "100", LEGACY),
      event("m", "liquid_migrated", "migration", 2, [
        { direction: "out", tokenAddress: LEGACY, amountRaw: "150" },
        { direction: "in", tokenAddress: AERO, amountRaw: "150" },
      ], { fromTokenAddress: LEGACY, toTokenAddress: AERO }),
      event("s", "swap_exact_tokens", "swap", 3, [
        { direction: "out", tokenAddress: AERO, amountRaw: "50" },
        { direction: "in", tokenAddress: USDC, amountRaw: "40000000", valueUsdAtEvent: "40" },
      ]),
    ],
    earnedArrivals: earned([["c1", LEGACY, "100"]]),
  });
  assert.deepEqual(earnedAero.outflows, []);
  assert.equal(earnedAero.heldRaw, "100");
});

const LOCK = "8453:0xeBf418Fe2512e7E6bd9b87a8F0f294aCDC67e6B4:7".toLowerCase();
const lockLinks = (...ids: string[]) => ids.map((domainEventId) => ({ domainEventId, entityType: "governance_lock", entityId: LOCK }));

test("earned AERO withdrawn from its lock is earned and held again", () => {
  const { earnedAero } = accountCashAndResidualInventory({
    events: [
      claim("c1", 0, "100"),
      event("lk", "governance_lock_created", "governance", 1, [{ direction: "out", tokenAddress: AERO, amountRaw: "100" }]),
      event("wd", "governance_lock_withdraw", "governance", 2, [{ direction: "in", tokenAddress: AERO, amountRaw: "100" }]),
      event("s", "swap_exact_tokens", "swap", 3, [
        { direction: "out", tokenAddress: AERO, amountRaw: "40" },
        { direction: "in", tokenAddress: USDC, amountRaw: "30000000", valueUsdAtEvent: "30" },
      ]),
    ],
    links: lockLinks("lk", "wd") as never,
    earnedArrivals: earned([["c1", AERO, "100"]]),
  });
  assert.deepEqual(earnedAero.outflows.map((flow) => [flow.purpose, flow.amountRaw, flow.proceedsUsd, flow.claimEventId]), [
    ["lock", "100", null, "c1"], ["unlock", "100", null, "c1"], ["swap", "40", "30", "c1"],
  ]);
  assert.equal(earnedAero.heldRaw, "60");
  assert.equal(earnedAero.claimedRaw, "100");
  assert.deepEqual(earnedAero.reasonCodes, []);
});

test("earned AERO in a lock whose identity is unknown, or that was merged, cannot be followed back", () => {
  const unknown = accountCashAndResidualInventory({
    events: [
      claim("c1", 0, "100"),
      event("lk", "governance_lock_created", "governance", 1, [{ direction: "out", tokenAddress: AERO, amountRaw: "100" }]),
    ],
    earnedArrivals: earned([["c1", AERO, "100"]]),
  });
  assert.deepEqual(unknown.earnedAero.reasonCodes, ["earned_aero_lock_unresolved"]);
  const merged = accountCashAndResidualInventory({
    events: [
      claim("c1", 0, "100"),
      event("lk", "governance_lock_created", "governance", 1, [{ direction: "out", tokenAddress: AERO, amountRaw: "100" }]),
      event("mg", "governance_lock_merge", "governance", 2, []),
      event("wd", "governance_lock_withdraw", "governance", 3, [{ direction: "in", tokenAddress: AERO, amountRaw: "100" }]),
    ],
    links: lockLinks("lk", "mg", "wd") as never,
    earnedArrivals: earned([["c1", AERO, "100"]]),
  });
  assert.equal(merged.earnedAero.heldRaw, "0");
  assert.deepEqual(merged.earnedAero.reasonCodes, ["earned_aero_lock_unresolved"]);
});

const ESCROW_ADDR = "0xebf418fe2512e7e6bd9b87a8f0f294acdc67e6b4";
const lostLock = (events: ReturnType<typeof event>[], links: unknown) => accountCashAndResidualInventory({
  events: [
    claim("c1", 0, "100"),
    event("lk", "governance_lock_created", "governance", 1, [{ direction: "out", tokenAddress: AERO, amountRaw: "100" }]),
    ...events,
  ],
  links: links as never,
  earnedArrivals: earned([["c1", AERO, "100"]]),
}).earnedAero;

test("joining a Relay with a lock that held earned AERO leaves that AERO unresolved", () => {
  const earnedAero = lostLock(
    [event("join", "governance_relay_join", "governance", 2, [], { lockTokenId: "7", tokenId: "7", relaySourceTokenId: "7", votingEscrowAddress: ESCROW_ADDR })],
    lockLinks("lk"),
  );
  assert.deepEqual(earnedAero.lockedClaims, []);
  assert.deepEqual(earnedAero.lockUnresolvedClaims, [{ claimEventId: "c1", tokenAddress: AERO, amountRaw: "100" }]);
  assert.deepEqual(earnedAero.reasonCodes, ["earned_aero_lock_unresolved"]);
});

test("a Relay join whose source lock is named only by the request still unresolves it", () => {
  const earnedAero = lostLock(
    [event("join", "governance_relay_join", "governance", 2, [], { relaySourceTokenId: "7", votingEscrowAddress: ESCROW_ADDR })],
    lockLinks("lk"),
  );
  assert.deepEqual(earnedAero.lockedClaims, []);
  assert.equal(earnedAero.lockUnresolvedClaims?.length, 1);
});

test("a stake reallocation unresolves the locks it names as sources, and only those", () => {
  const earnedAero = lostLock(
    [event("re", "governance_stake_reallocation", "governance", 2, [], {
      votingEscrowAddress: ESCROW_ADDR, sourceStakes: [{ tokenId: "7", amountRaw: "100" }], destinationStakes: [{ tokenId: "9", amountRaw: "100" }],
    })],
    lockLinks("lk"),
  );
  assert.deepEqual(earnedAero.lockedClaims, []);
  assert.deepEqual(earnedAero.lockUnresolvedClaims, [{ claimEventId: "c1", tokenAddress: AERO, amountRaw: "100" }]);
  const other = lostLock(
    [event("re", "governance_stake_reallocation", "governance", 2, [], {
      votingEscrowAddress: ESCROW_ADDR, sourceStakes: [{ tokenId: "8", amountRaw: "100" }], destinationStakes: [],
    })],
    lockLinks("lk"),
  );
  assert.deepEqual(other.lockedClaims, [{ claimEventId: "c1", tokenAddress: AERO, amountRaw: "100" }]);
});

test("held earned AERO is reported per token version", () => {
  const { earnedAero } = accountCashAndResidualInventory({
    events: [claim("c1", 0, "100", LEGACY), claim("c2", 1, "30")],
    earnedArrivals: earned([["c1", LEGACY, "100"], ["c2", AERO, "30"]]),
  });
  assert.deepEqual(earnedAero.heldByTokenRaw, { [LEGACY]: "100", [AERO]: "30" });
});

test("merging a lock that held earned AERO into another lock leaves it unresolved", () => {
  const ESCROW = "0xebf418fe2512e7e6bd9b87a8f0f294acdc67e6b4";
  const source = `8453:${ESCROW}:7`;
  const destination = `8453:${ESCROW}:8`;
  const { earnedAero } = accountCashAndResidualInventory({
    events: [
      claim("c1", 0, "100"),
      event("lk", "governance_lock_created", "governance", 1, [{ direction: "out", tokenAddress: AERO, amountRaw: "100" }]),
      event("mg", "governance_lock_merge", "governance", 2, [], { lockTokenId: "8", mergedLockTokenId: "7", votingEscrowAddress: ESCROW }),
      event("wd", "governance_lock_withdraw", "governance", 3, [{ direction: "in", tokenAddress: AERO, amountRaw: "100" }]),
    ],
    links: [
      { domainEventId: "lk", entityType: "governance_lock", entityId: source },
      { domainEventId: "mg", entityType: "governance_lock", entityId: destination },
      { domainEventId: "wd", entityType: "governance_lock", entityId: destination },
    ] as never,
    earnedArrivals: earned([["c1", AERO, "100"]]),
  });
  assert.equal(earnedAero.heldRaw, "0");
  assert.deepEqual(earnedAero.reasonCodes, ["earned_aero_lock_unresolved"]);
});

// Spec 018 FR-015: each sale is traced to the claim that paid the AERO it spent ----------

test("a sale is traced to the claims it spent, oldest claim first, and the rest stays with its claim", () => {
  const { earnedAero } = accountCashAndResidualInventory({
    events: [
      claim("c1", 0, "100"),
      claim("c2", 1, "100"),
      event("s", "swap_exact_tokens", "swap", 2, [
        { direction: "out", tokenAddress: AERO, amountRaw: "150" },
        { direction: "in", tokenAddress: USDC, amountRaw: "90000000", valueUsdAtEvent: "90" },
      ]),
    ],
    earnedArrivals: earned([["c1", AERO, "100"], ["c2", AERO, "100"]]),
  });
  assert.deepEqual(earnedAero.outflows.map((flow) => [flow.claimEventId, flow.amountRaw, flow.proceedsUsd]), [["c1", "100", "60"], ["c2", "50", "30"]]);
  assert.deepEqual(earnedAero.heldClaims, [{ claimEventId: "c2", tokenAddress: AERO, amountRaw: "50" }]);
});

test("earned AERO keeps its claim through a 1:1 migration", () => {
  const { earnedAero } = accountCashAndResidualInventory({
    events: [
      claim("c1", 0, "100", LEGACY),
      event("m", "liquid_migrated", "migration", 1, [
        { direction: "out", tokenAddress: LEGACY, amountRaw: "100" },
        { direction: "in", tokenAddress: AERO, amountRaw: "100" },
      ], { fromTokenAddress: LEGACY, toTokenAddress: AERO }),
      event("s", "swap_exact_tokens", "swap", 2, [
        { direction: "out", tokenAddress: AERO, amountRaw: "40" },
        { direction: "in", tokenAddress: USDC, amountRaw: "30", valueUsdAtEvent: "30" },
      ]),
    ],
    earnedArrivals: earned([["c1", LEGACY, "100"]]),
  });
  assert.deepEqual(earnedAero.outflows.map((flow) => flow.claimEventId), ["c1"]);
  assert.deepEqual(earnedAero.heldClaims, [{ claimEventId: "c1", tokenAddress: AERO, amountRaw: "60" }]);
});

test("earned AERO that comes back from a lock is still the claim's AERO", () => {
  const { earnedAero } = accountCashAndResidualInventory({
    events: [
      claim("c1", 0, "100"),
      event("lk", "governance_lock_created", "governance", 1, [{ direction: "out", tokenAddress: AERO, amountRaw: "100" }]),
      event("wd", "governance_lock_withdraw", "governance", 2, [{ direction: "in", tokenAddress: AERO, amountRaw: "100" }]),
    ],
    links: lockLinks("lk", "wd") as never,
    earnedArrivals: earned([["c1", AERO, "100"]]),
  });
  assert.deepEqual(earnedAero.outflows.map((flow) => [flow.purpose, flow.claimEventId]), [["lock", "c1"], ["unlock", "c1"]]);
  assert.deepEqual(earnedAero.heldClaims, [{ claimEventId: "c1", tokenAddress: AERO, amountRaw: "100" }]);
  assert.deepEqual(earnedAero.lockedClaims, []);
});

test("earned AERO in an identified lock keeps its claim while it is locked, created or increased", () => {
  const { earnedAero } = accountCashAndResidualInventory({
    events: [
      claim("c1", 0, "100"),
      claim("c2", 1, "50"),
      event("lk", "governance_lock_created", "governance", 2, [{ direction: "out", tokenAddress: AERO, amountRaw: "100" }]),
      event("inc", "governance_lock_increase", "governance", 3, [{ direction: "out", tokenAddress: AERO, amountRaw: "30" }]),
    ],
    links: lockLinks("lk", "inc") as never,
    earnedArrivals: earned([["c1", AERO, "100"], ["c2", AERO, "50"]]),
  });
  assert.deepEqual(earnedAero.lockedClaims, [
    { claimEventId: "c1", tokenAddress: AERO, amountRaw: "100" },
    { claimEventId: "c2", tokenAddress: AERO, amountRaw: "30" },
  ]);
  assert.deepEqual(earnedAero.heldClaims, [{ claimEventId: "c2", tokenAddress: AERO, amountRaw: "20" }]);
  assert.deepEqual(earnedAero.lockUnresolvedClaims, []);
  assert.deepEqual(earnedAero.reasonCodes, []);
});

test("AERO a lock gives back keeps its place in the arrival order, so a sale spends the oldest claim first", () => {
  const { earnedAero } = accountCashAndResidualInventory({
    events: [
      claim("c1", 0, "100"),
      event("lk", "governance_lock_created", "governance", 1, [{ direction: "out", tokenAddress: AERO, amountRaw: "100" }]),
      claim("c2", 2, "100"),
      event("wd", "governance_lock_withdraw", "governance", 3, [{ direction: "in", tokenAddress: AERO, amountRaw: "100" }]),
      event("s", "swap_exact_tokens", "swap", 4, [
        { direction: "out", tokenAddress: AERO, amountRaw: "100" },
        { direction: "in", tokenAddress: USDC, amountRaw: "50000000", valueUsdAtEvent: "50" },
      ]),
    ],
    links: lockLinks("lk", "wd") as never,
    earnedArrivals: earned([["c1", AERO, "100"], ["c2", AERO, "100"]]),
  });
  const sales = earnedAero.outflows.filter((flow) => flow.purpose === "swap");
  assert.deepEqual(sales.map((flow) => [flow.claimEventId, flow.amountRaw, flow.proceedsUsd]), [["c1", "100", "50"]]);
  assert.deepEqual(earnedAero.heldClaims, [{ claimEventId: "c2", tokenAddress: AERO, amountRaw: "100" }]);
});

test("earned AERO in a lock that cannot be resolved keeps its claim but is reported unresolved", () => {
  const unknown = accountCashAndResidualInventory({
    events: [
      claim("c1", 0, "100"),
      event("lk", "governance_lock_created", "governance", 1, [{ direction: "out", tokenAddress: AERO, amountRaw: "100" }]),
    ],
    earnedArrivals: earned([["c1", AERO, "100"]]),
  });
  assert.deepEqual(unknown.earnedAero.lockedClaims, []);
  assert.deepEqual(unknown.earnedAero.lockUnresolvedClaims, [{ claimEventId: "c1", tokenAddress: AERO, amountRaw: "100" }]);
  const merged = accountCashAndResidualInventory({
    events: [
      claim("c1", 0, "100"),
      event("lk", "governance_lock_created", "governance", 1, [{ direction: "out", tokenAddress: AERO, amountRaw: "100" }]),
      event("mg", "governance_lock_merge", "governance", 2, []),
    ],
    links: lockLinks("lk", "mg") as never,
    earnedArrivals: earned([["c1", AERO, "100"]]),
  });
  assert.deepEqual(merged.earnedAero.lockedClaims, []);
  assert.deepEqual(merged.earnedAero.lockUnresolvedClaims, [{ claimEventId: "c1", tokenAddress: AERO, amountRaw: "100" }]);
});

test("a withdrawal whose lock is not identified leaves every locked earned AERO unresolved", () => {
  const { earnedAero } = accountCashAndResidualInventory({
    events: [
      claim("c1", 0, "100"),
      event("lk", "governance_lock_created", "governance", 1, [{ direction: "out", tokenAddress: AERO, amountRaw: "100" }]),
      event("wd", "governance_lock_withdraw", "governance", 2, [{ direction: "in", tokenAddress: AERO, amountRaw: "100" }]),
    ],
    links: lockLinks("lk") as never,
    earnedArrivals: earned([["c1", AERO, "100"]]),
  });
  assert.deepEqual(earnedAero.lockedClaims, []);
  assert.deepEqual(earnedAero.lockUnresolvedClaims, [{ claimEventId: "c1", tokenAddress: AERO, amountRaw: "100" }]);
  assert.deepEqual(earnedAero.reasonCodes, ["earned_aero_lock_unresolved"]);
});

// Spec 018 FR-015: the fate of the AERO each deposit claimed -----------------------------

const flow = (overrides: Partial<EarnedAeroOutflow>): EarnedAeroOutflow => ({
  eventId: "e", txHash: "0xe", occurredAt: new Date(0), purpose: "swap", tokenAddress: AERO, amountRaw: "0", proceedsUsd: null, claimEventId: null, ...overrides,
});
const unit = 10n ** 18n;
const raw = (aero: number) => (BigInt(aero) * unit).toString();

test("a deposit's AERO is sold, held or unresolved by the claims that paid it", () => {
  const fates = depositEarnedAeroFates({
    claimOwners: new Map([["c1", ["A"]], ["c2", ["B"]], ["c3", ["A"]]]),
    arrivals: new Map([["c1", 100n * unit], ["c2", 50n * unit], ["c3", 80n * unit]]),
    earned: {
      claimedRaw: "0", heldRaw: "0", heldByTokenRaw: {}, reasonCodes: [],
      heldClaims: [{ claimEventId: "c3", tokenAddress: AERO, amountRaw: raw(30) }],
      lockedClaims: [{ claimEventId: "c3", tokenAddress: AERO, amountRaw: raw(20) }],
      outflows: [
        flow({ claimEventId: "c1", amountRaw: raw(100), proceedsUsd: "60" }),
        flow({ claimEventId: "c2", amountRaw: raw(50), proceedsUsd: null }),
        flow({ claimEventId: "c3", amountRaw: raw(10), purpose: "cash_out" }),
        flow({ claimEventId: "c3", amountRaw: raw(10), purpose: "bridge_out" }),
        flow({ claimEventId: "c3", amountRaw: raw(10), purpose: "deployment" }),
      ],
    },
  });
  assert.deepEqual(fates.get("A"), {
    soldAero: 100, soldProceedsUsd: 60, heldAero: 30, lockedAero: 20, unresolvedAero: 30,
    reasonCodes: ["earned_aero_withdrawal_price_missing", "earned_aero_bridged", "earned_aero_outflow_unclassified"],
  });
  assert.deepEqual(fates.get("B"), { soldAero: 0, soldProceedsUsd: 0, heldAero: 0, lockedAero: 0, unresolvedAero: 50, reasonCodes: ["earned_aero_swap_proceeds_unknown"] });
});

test("AERO that never reached the books, or whose claim was shared by deposits, stays unresolved", () => {
  const fates = depositEarnedAeroFates({
    claimOwners: new Map([["c1", ["A"]], ["c2", ["A", "B"]]]),
    arrivals: new Map([["c1", 100n * unit], ["c2", 40n * unit]]),
    earned: {
      claimedRaw: "0", heldRaw: "0", heldByTokenRaw: {}, reasonCodes: [],
      heldClaims: [{ claimEventId: "c1", tokenAddress: AERO, amountRaw: raw(60) }, { claimEventId: "c2", tokenAddress: AERO, amountRaw: raw(40) }],
      outflows: [],
    },
  });
  // c1 traced 60 of 100; c2 is one claim paid to two deposits, so it has no order between them.
  assert.deepEqual(fates.get("A"), {
    soldAero: 0, soldProceedsUsd: 0, heldAero: 60, lockedAero: 0, unresolvedAero: 80, reasonCodes: ["earned_aero_arrival_untracked", "earned_aero_claim_shared_by_deposits"],
  });
  assert.deepEqual(fates.get("B"), {
    soldAero: 0, soldProceedsUsd: 0, heldAero: 0, lockedAero: 0, unresolvedAero: 40, reasonCodes: ["earned_aero_claim_shared_by_deposits"],
  });
});

test("locked AERO stays the claiming deposit's, and a lock that cannot be resolved leaves it unresolved", () => {
  const fates = depositEarnedAeroFates({
    claimOwners: new Map([["c1", ["A"]], ["c2", ["B"]]]),
    arrivals: new Map([["c1", 100n * unit], ["c2", 40n * unit]]),
    earned: {
      claimedRaw: "0", heldRaw: "0", heldByTokenRaw: {}, reasonCodes: ["earned_aero_lock_unresolved"],
      heldClaims: [],
      lockedClaims: [{ claimEventId: "c1", tokenAddress: AERO, amountRaw: raw(100) }],
      lockUnresolvedClaims: [{ claimEventId: "c2", tokenAddress: AERO, amountRaw: raw(40) }],
      outflows: [flow({ claimEventId: "c1", amountRaw: raw(100), purpose: "lock" })],
    },
  });
  assert.deepEqual(fates.get("A"), { soldAero: 0, soldProceedsUsd: 0, heldAero: 0, lockedAero: 100, unresolvedAero: 0, reasonCodes: [] });
  assert.deepEqual(fates.get("B"), { soldAero: 0, soldProceedsUsd: 0, heldAero: 0, lockedAero: 0, unresolvedAero: 40, reasonCodes: ["earned_aero_lock_unresolved"] });
});

test("a priced withdrawal counts as sold for the deposit that claimed the AERO; the rest keeps its basis", () => {
  const fates = depositEarnedAeroFates({
    claimOwners: new Map([["c1", ["A"]]]),
    arrivals: new Map([["c1", 100n * unit]]),
    earned: {
      claimedRaw: "0", heldRaw: "0", heldByTokenRaw: {}, reasonCodes: [],
      heldClaims: [{ claimEventId: "c1", tokenAddress: AERO, amountRaw: raw(50) }],
      outflows: [flow({ claimEventId: "c1", amountRaw: raw(50), purpose: "cash_out", proceedsUsd: "15" })],
    },
  });
  assert.deepEqual(fates.get("A"), { soldAero: 50, soldProceedsUsd: 15, heldAero: 50, lockedAero: 0, unresolvedAero: 0, reasonCodes: [] });
});
