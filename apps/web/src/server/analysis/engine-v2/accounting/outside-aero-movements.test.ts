import assert from "node:assert/strict";
import test from "node:test";

import { accountCashAndResidualInventory } from "@/server/analysis/engine-v2/accounting/cash-residual-accounting";

const WALLET = "0x0000000000000000000000000000000000000001";
const USDC = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913";
const WETH = "0x4200000000000000000000000000000000000006";
const NFT = "0x00000000000000000000000000000000000000aa";

type Movement = { direction: "in" | "out"; tokenAddress: string | null; amountRaw: string; assetType?: string; movementKind?: string };

const event = (id: string, eventType: string, eventFamily: string, minute: number, movements: Movement[]) => ({
  id, chainId: 8453, walletAddress: WALLET, eventFamily, eventType,
  occurredAt: new Date(Date.UTC(2026, 0, 1, 0, minute)), txHash: `0x${id}`, sequenceIndex: 0,
  coverageStatus: eventType === "unclassified_transaction" ? "partial" : "full", confidence: "low", reasonCodes: [],
  metadataJson: {}, evidenceJson: { movements },
});

const balances = (inventory: Array<{ tokenAddress: string; amountRaw: string }>) =>
  Object.fromEntries(inventory.map((item) => [item.tokenAddress, item.amountRaw]));

test("an unclassified swap outside Aero moves the balance of both tokens (F7-T3)", () => {
  const { residualInventory, cashFlows } = accountCashAndResidualInventory({
    events: [
      event("a", "cash_in_token_transfer", "cash", 0, [{ direction: "in", tokenAddress: USDC, amountRaw: "100", assetType: "erc20" }]),
      event("b", "unclassified_transaction", "activity", 1, [
        { direction: "out", tokenAddress: USDC, amountRaw: "40", assetType: "erc20" },
        { direction: "in", tokenAddress: WETH, amountRaw: "7", assetType: "erc20" },
      ]),
    ],
  });

  assert.deepEqual(balances(residualInventory), { [USDC]: "60", [WETH]: "7" });
  // Balances only: the unclassified movement is not income, expense or a swap.
  assert.deepEqual(cashFlows.map((flow) => flow.eventId), ["a"]);
  const weth = residualInventory.find((item) => item.tokenAddress === WETH)!;
  assert.equal(weth.coverageStatus, "partial");
});

test("an unclassified transaction never books NFTs as token balances", () => {
  const { residualInventory } = accountCashAndResidualInventory({
    events: [event("n", "unclassified_transaction", "activity", 0, [
      { direction: "in", tokenAddress: NFT, amountRaw: "1", assetType: "erc721" },
    ])],
  });

  assert.deepEqual(residualInventory, []);
});

test("transfers still behave as before: a cash-out debits the balance", () => {
  const { residualInventory, cashFlows } = accountCashAndResidualInventory({
    events: [
      event("a", "cash_in_token_transfer", "cash", 0, [{ direction: "in", tokenAddress: USDC, amountRaw: "100", assetType: "erc20" }]),
      event("c", "cash_out_token_transfer", "cash", 1, [{ direction: "out", tokenAddress: USDC, amountRaw: "30", assetType: "erc20" }]),
    ],
  });

  assert.deepEqual(balances(residualInventory), { [USDC]: "70" });
  assert.deepEqual(cashFlows.map((flow) => flow.flowKind), ["cash_in", "cash_out"]);
});

const ETH = "0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee";

test("native ETH moves the balance, also when it arrives by internal transfer (F7-T3)", () => {
  const { residualInventory } = accountCashAndResidualInventory({
    events: [
      event("a", "cash_in_native", "cash", 0, [{ direction: "in", tokenAddress: null, amountRaw: "1000", assetType: "native" }]),
      // Paid with ETH: no outbound token log, so no rule recognises it.
      event("b", "unclassified_transaction", "activity", 1, [
        { direction: "out", tokenAddress: null, amountRaw: "300", assetType: "native" },
        { direction: "in", tokenAddress: USDC, amountRaw: "9", assetType: "erc20" },
      ]),
      // An unwrap refund arrives as an internal transfer.
      event("c", "unclassified_transaction", "activity", 2, [
        { direction: "in", tokenAddress: null, amountRaw: "50", assetType: "native", movementKind: "internal_transfer" } as Movement,
      ]),
    ],
  });

  assert.deepEqual(balances(residualInventory), { [ETH]: "750", [USDC]: "9" });
});

test("a failed internal transfer moves nothing", () => {
  const { residualInventory } = accountCashAndResidualInventory({
    events: [event("f", "unclassified_transaction", "activity", 0, [
      { direction: "in", tokenAddress: null, amountRaw: "50", assetType: "native", movementKind: "failed_internal_transfer" } as Movement,
    ])],
  });

  assert.deepEqual(residualInventory, []);
});

test("a reverted transaction moves nothing, though it carries the value it tried to send", () => {
  const withdraw = { ...event("w", "manual_position_withdraw", "deposit", 0, [
    { direction: "in", tokenAddress: null, amountRaw: "100", assetType: "native" },
  ]), metadataJson: { poolId: "8453:0xpool" } };
  const { residualInventory } = accountCashAndResidualInventory({
    events: [
      withdraw,
      event("f", "failed_transaction", "activity", 1, [
        { direction: "out", tokenAddress: null, amountRaw: "100", assetType: "native", movementKind: "native_transfer" } as Movement,
      ]),
    ],
  });

  assert.deepEqual(residualInventory.map((item) => [item.tokenAddress, item.amountRaw, item.poolId]), [[ETH, "100", "8453:0xpool"]]);
});

const unmapped = (id: string, minute: number, protocolVersion: string | null, movements: Movement[]) => ({
  ...event(id, "protocol_contract_call_unmapped", "activity", minute, movements),
  metadataJson: { protocolVersion },
});

test("a call no rule maps on a contract outside every protocol moves balances only, like an unclassified one", () => {
  // WETH deposit() and withdraw() once WETH's ABI is loaded.
  const { residualInventory, cashFlows } = accountCashAndResidualInventory({
    events: [
      event("a", "cash_in_native", "cash", 0, [{ direction: "in", tokenAddress: null, amountRaw: "1000", assetType: "native" }]),
      unmapped("w", 1, null, [
        { direction: "out", tokenAddress: null, amountRaw: "300", assetType: "native" },
        { direction: "in", tokenAddress: WETH, amountRaw: "300", assetType: "erc20", movementKind: "wrap" } as Movement,
      ]),
      unmapped("u", 2, null, [
        { direction: "out", tokenAddress: WETH, amountRaw: "100", assetType: "erc20", movementKind: "unwrap" } as Movement,
        { direction: "in", tokenAddress: null, amountRaw: "100", assetType: "native", movementKind: "internal_transfer" } as Movement,
      ]),
    ],
  });

  assert.deepEqual(balances(residualInventory), { [ETH]: "800", [WETH]: "200" });
  assert.deepEqual(cashFlows.map((flow) => flow.eventId), ["a"]);
});

test("an unmapped call with protocol evidence books nothing new", () => {
  const { residualInventory } = accountCashAndResidualInventory({
    events: [unmapped("p", 0, "aerodrome", [{ direction: "in", tokenAddress: USDC, amountRaw: "5", assetType: "erc20" }])],
  });

  assert.deepEqual(residualInventory, []);
});

const POOL = "8453:0xpool";
const withdrawal = (id: string, minute: number, movements: Movement[]) =>
  ({ ...event(id, "manual_position_withdraw", "deposit", minute, movements), metadataJson: { poolId: POOL } });

test("spending a whole withdrawal leaves no balance, never a negative one", () => {
  const { residualInventory } = accountCashAndResidualInventory({
    events: [
      withdrawal("w", 0, [{ direction: "in", tokenAddress: USDC, amountRaw: "100", assetType: "erc20" }]),
      event("u", "unclassified_transaction", "activity", 1, [{ direction: "out", tokenAddress: USDC, amountRaw: "100", assetType: "erc20" }]),
    ],
  });

  assert.deepEqual(residualInventory, []);
});

test("a balance that belongs to no pool is published beside the open lots", () => {
  const { residualInventory } = accountCashAndResidualInventory({
    events: [
      withdrawal("w", 0, [{ direction: "in", tokenAddress: USDC, amountRaw: "100", assetType: "erc20" }]),
      event("u", "unclassified_transaction", "activity", 1, [
        { direction: "out", tokenAddress: USDC, amountRaw: "40", assetType: "erc20" },
        { direction: "in", tokenAddress: WETH, amountRaw: "7", assetType: "erc20" },
      ]),
    ],
  });

  assert.deepEqual(
    residualInventory.map((item) => [item.tokenAddress, item.amountRaw, item.poolId]),
    [[USDC, "60", POOL], [WETH, "7", null]],
  );
});

test("cash deposited into a pool is no longer an idle balance", () => {
  const { residualInventory } = accountCashAndResidualInventory({
    events: [
      event("c", "cash_in_token_transfer", "cash", 0, [{ direction: "in", tokenAddress: USDC, amountRaw: "100", assetType: "erc20" }]),
      { ...event("d", "manual_position_created", "deposit", 1, [{ direction: "out", tokenAddress: USDC, amountRaw: "100", assetType: "erc20" }]), metadataJson: { poolId: POOL } },
    ],
  });

  assert.deepEqual(residualInventory, []);
});

// User decision (2026-12-11): "Del ETH libre (Recomendada)".
const fee = (txHash: string, minute: number, feeRaw: string) => ({ txHash, occurredAt: new Date(Date.UTC(2026, 0, 1, 0, minute)), feeRaw });

test("the gas a wallet paid comes out of its free ETH, newest arrival first, as a gas_fee flow", () => {
  const { residualInventory, cashFlows } = accountCashAndResidualInventory({
    events: [
      event("a", "cash_in_native", "cash", 0, [{ direction: "in", tokenAddress: null, amountRaw: "1000", assetType: "native" }]),
      event("b", "cash_in_native", "cash", 1, [{ direction: "in", tokenAddress: null, amountRaw: "50", assetType: "native" }]),
      event("c", "unclassified_transaction", "activity", 3, [{ direction: "out", tokenAddress: null, amountRaw: "40", assetType: "native" }]),
    ],
    // An approval (no movements) and a reverted call pay gas too.
    transactionFees: [fee("0xappr", 2, "30"), fee("0xfail", 2, "5")],
  });

  assert.deepEqual(balances(residualInventory), { [ETH]: "975" });
  const gas = cashFlows.filter((flow) => flow.flowKind === "gas_fee");
  assert.deepEqual(gas.map((flow) => [flow.txHash, flow.tokenAddress, flow.amountRaw]), [["0xappr", ETH, "30"], ["0xfail", ETH, "5"]]);
});

test("gas never comes out of a pool's idle ETH: what free ETH cannot cover stays visible", () => {
  const { residualInventory, cashFlows } = accountCashAndResidualInventory({
    events: [
      event("a", "cash_in_native", "cash", 0, [{ direction: "in", tokenAddress: null, amountRaw: "10", assetType: "native" }]),
      withdrawal("w", 1, [{ direction: "in", tokenAddress: null, amountRaw: "100", assetType: "native" }]),
    ],
    transactionFees: [fee("0xgas", 2, "25")],
  });

  assert.deepEqual(
    residualInventory.map((item) => [item.tokenAddress, item.amountRaw, item.poolId]),
    [[ETH, "100", POOL], [ETH, "-15", null]],
  );
  const gas = cashFlows.find((flow) => flow.flowKind === "gas_fee")!;
  assert.equal(gas.amountRaw, "25");
  assert.ok(gas.reasonCodes.includes("gas_fee_exceeds_free_native"));
  assert.equal(gas.coverageStatus, "partial");
});

const relayed = (id: string, minute: number, reason: string, protocolVersion: string | null, movements: Movement[]) => ({
  ...event(id, "third_party_transaction_unattributed", "activity", minute, movements),
  reasonCodes: ["third_party_transaction", reason],
  metadataJson: { protocolVersion },
});

test("known assets a relayer moved both ways for the wallet move its balances, outside every protocol", () => {
  const { residualInventory, cashFlows } = accountCashAndResidualInventory({
    events: [
      event("a", "cash_in_token_transfer", "cash", 0, [{ direction: "in", tokenAddress: USDC, amountRaw: "100", assetType: "erc20" }]),
      // An approved USDC spend that paid the wallet ETH.
      relayed("r", 1, "mixed_wallet_flows", null, [
        { direction: "out", tokenAddress: USDC, amountRaw: "100", assetType: "erc20" },
        { direction: "in", tokenAddress: null, amountRaw: "30", assetType: "native" },
      ]),
    ],
  });

  assert.deepEqual(balances(residualInventory), { [ETH]: "30" });
  assert.deepEqual(cashFlows.map((flow) => flow.eventId), ["a"]);
});

test("other unattributed relayed transactions still book nothing new", () => {
  const { residualInventory } = accountCashAndResidualInventory({
    events: [
      relayed("u", 0, "mixed_known_and_unknown_assets", null, [{ direction: "in", tokenAddress: USDC, amountRaw: "5", assetType: "erc20" }]),
      relayed("p", 1, "mixed_wallet_flows", "aero", [{ direction: "in", tokenAddress: USDC, amountRaw: "5", assetType: "erc20" }]),
    ],
  });

  assert.deepEqual(residualInventory, []);
});

test("each fee is paid once, before its own transaction's events, also for same-block transactions", () => {
  const { cashFlows } = accountCashAndResidualInventory({
    events: [
      event("a", "cash_in_native", "cash", 0, [{ direction: "in", tokenAddress: null, amountRaw: "100", assetType: "native" }]),
      { ...event("b", "unclassified_transaction", "activity", 1, [{ direction: "out", tokenAddress: null, amountRaw: "1", assetType: "native" }]), txHash: "0xsame" },
    ],
    // Same block as "b": the other transaction's fee waits for a later timestamp or the end.
    transactionFees: [fee("0xother", 1, "3"), fee("0xsame", 1, "2"), fee("0xsame", 1, "2"), fee("0xlate", 5, "4")],
  });

  assert.deepEqual(
    cashFlows.map((flow) => [flow.flowKind, flow.txHash, flow.amountRaw]),
    [["cash_in", "0xa", "100"], ["gas_fee", "0xsame", "2"], ["gas_fee", "0xother", "3"], ["gas_fee", "0xlate", "4"]],
  );
});

test("fees are scheduled in one pass over a long history", () => {
  const count = 50000;
  const events = Array.from({ length: count }, (_, index) => ({
    ...event(`e${index}`, "approval_router", "approval", 0, []),
    occurredAt: new Date(index * 1000),
    txHash: `0x${index}`,
  }));
  const transactionFees = events.map((item) => ({ txHash: item.txHash, occurredAt: item.occurredAt, feeRaw: "1" }));
  const started = performance.now();
  const { cashFlows } = accountCashAndResidualInventory({ events, transactionFees });

  assert.equal(cashFlows.length, count);
  assert.ok(performance.now() - started < 2000, "fee scheduling must not scan every pending fee per event");
});

test("a router execute outside every protocol moves balances only, like an unclassified transaction", () => {
  const routerExecute = (protocolVersion: string | null) => ({
    ...event("x", "router_execute", "activity", 1, [
      { direction: "out", tokenAddress: USDC, amountRaw: "40", assetType: "erc20" },
      { direction: "in", tokenAddress: WETH, amountRaw: "7", assetType: "erc20" },
    ]),
    metadataJson: { protocolVersion },
  });
  const cashIn = event("a", "cash_in_token_transfer", "cash", 0, [{ direction: "in", tokenAddress: USDC, amountRaw: "100", assetType: "erc20" }]);

  assert.deepEqual(balances(accountCashAndResidualInventory({ events: [cashIn, routerExecute(null)] }).residualInventory), { [USDC]: "60", [WETH]: "7" });
  // With protocol evidence it keeps its previous treatment: the receipt is not a token balance.
  assert.deepEqual(balances(accountCashAndResidualInventory({ events: [cashIn, routerExecute("aerodrome")] }).residualInventory), { [USDC]: "60" });
});

test("an excluded event books nothing, but the gas its transaction cost is still paid", () => {
  const cashIn = event("a", "cash_in_native", "cash", 0, [{ direction: "in", tokenAddress: null, amountRaw: "100", assetType: "native" }]);
  const spam = {
    ...event("s", "excluded_unrecognized_asset_transfer", "activity", 1, [
      { direction: "out", tokenAddress: null, amountRaw: "40", assetType: "native" },
      { direction: "in", tokenAddress: USDC, amountRaw: "9", assetType: "erc20" },
    ]),
    coverageStatus: "excluded",
  };
  const { residualInventory } = accountCashAndResidualInventory({ events: [cashIn, spam], transactionFees: [fee("0xs", 1, "2")] });

  assert.deepEqual(balances(residualInventory), { [ETH]: "98" });
});

test("a known asset that left in an unattributed mixture still leaves the balance", () => {
  const { residualInventory } = accountCashAndResidualInventory({
    events: [
      event("a", "cash_in_token_transfer", "cash", 0, [{ direction: "in", tokenAddress: USDC, amountRaw: "100", assetType: "erc20" }]),
      relayed("m", 1, "mixed_known_and_unknown_assets", null, [{ direction: "out", tokenAddress: USDC, amountRaw: "40", assetType: "erc20" }]),
    ],
  });

  assert.deepEqual(balances(residualInventory), { [USDC]: "60" });
});
