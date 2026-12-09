import assert from "node:assert/strict";
import test from "node:test";

import { poolShareTransfers, resolveTransferredPoolShareContents } from "./resolve-transferred-share-contents";

const occurredAt = new Date("2026-01-01T00:00:00.000Z");
const arrival = {
  id: "e1", eventType: "cash_in_token_transfer", txHash: "0xtx", occurredAt,
  evidenceJson: { movements: [{ direction: "in", tokenAddress: "0xPool", amountRaw: "5" }] },
};
const deposit = { depositId: "8453:basic_amm:0xpool", poolId: "8453:0xpool", closedAt: null };
const resolve = (deposits: Array<typeof deposit>) => resolveTransferredPoolShareContents({
  events: [arrival],
  deposits,
  readBlockNumbers: async () => new Map([["0xtx", 7n]]),
  readContents: async ({ poolAddress, sharesRaw, blockNumber }) => [{ tokenAddress: poolAddress, amountRaw: `${sharesRaw}@${blockNumber}` }],
});

test("received pool shares are read from the pool at the block of the transfer", async () => {
  const { contents, arrivedAtByKey } = await resolve([deposit]);

  assert.deepEqual(contents.get("e1:0xpool"), [{ tokenAddress: "0xpool", amountRaw: "5@7" }]);
  assert.equal(arrivedAtByKey.get("e1:0xpool"), occurredAt);
});

test("a pool with more than one deposit reports the transfer without assigning it", async () => {
  const deposits = [deposit, { ...deposit, depositId: "8453:basic_amm:0xpool:2" }];

  assert.deepEqual(poolShareTransfers({ events: [arrival], deposits }).map(({ depositId, poolId }) => [depositId, poolId]), [
    [null, "8453:0xpool"],
  ]);
  assert.equal((await resolve(deposits)).contents.size, 0);
});
