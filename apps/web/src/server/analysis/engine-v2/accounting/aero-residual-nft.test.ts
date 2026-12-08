/** A position or lock NFT is an identity, never residual fungible inventory. */
import assert from "node:assert/strict";
import test from "node:test";

import { NPM, SAERO, TOKEN_A } from "@/server/protocols/aero/syntheticMetarouterTx";

import { accountCashAndResidualInventory } from "./cash-residual-accounting";

const event = (eventType: string, eventFamily: string, movements: unknown[]) => ({
  id: eventType, chainId: 8453, walletAddress: "0xaa", sequenceIndex: 0, txHash: "0x1",
  occurredAt: new Date("2026-11-01T00:00:00.000Z"), eventType, eventFamily,
  coverageStatus: "full", confidence: "high", reasonCodes: [], metadataJson: { protocolVersion: "aero" },
  evidenceJson: { movements },
});
const nft = (tokenAddress: string, direction: string) =>
  ({ direction, tokenAddress, tokenId: "7", amountRaw: "1", assetType: "erc721" });
const token = { direction: "in", tokenAddress: TOKEN_A, amountRaw: "5", assetType: "erc20" };

for (const [label, address] of [["position", NPM], ["lock", SAERO]] as const) {
  test(`an Aero ${label} NFT coming back creates no residual lot or balance`, () => {
    const result = accountCashAndResidualInventory({
      events: [event("manual_gauge_unstake", "deposit", [nft(address, "in")])],
    });
    assert.deepEqual([result.residualLots, result.residualInventory], [[], []]);
  });
}

test("the fungible amounts of the same withdrawal are still residual lots", () => {
  const result = accountCashAndResidualInventory({
    events: [event("manual_position_withdraw", "deposit", [nft(NPM, "in"), token])],
  });
  assert.deepEqual(result.residualInventory.map((item) => [item.tokenAddress, item.amountRaw]), [[TOKEN_A, "5"]]);
});

test("an Aero NFT sent as a plain transfer is not a token balance either", () => {
  const result = accountCashAndResidualInventory({
    events: [event("cash_out_token_transfer", "cashflow", [nft(NPM, "out")])],
  });
  assert.deepEqual(result.residualInventory, []);
});
