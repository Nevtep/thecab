import assert from "node:assert/strict";
import test from "node:test";

import { resolveTransferredShareContents } from "./resolve-transferred-share-contents";

const WRAPPER = "0x00000000000000000000000000000000000000dd";
const OTHER = "0x00000000000000000000000000000000000000ee";
const movement = (tokenAddress: string, direction: string, amountRaw: string) => ({ tokenAddress, direction, amountRaw });

function accounting(wrapperAddress: string, txHash: string) {
  return {
    events: [{ id: "received", evidenceJson: { movements: [movement(wrapperAddress, "in", "20"), movement(wrapperAddress, "in", "10"), movement(OTHER, "in", "5")] } }],
    strategies: [{
      wrapperAddress,
      lifecycle: [
        { eventId: "received", eventType: "strategy_share_transfer_in", txHash },
        { eventId: "received", eventType: "strategy_withdraw", txHash },
      ],
    }],
  };
}

test("reads what the received shares held at the block they arrived", async () => {
  const reads: unknown[] = [];
  const contents = await resolveTransferredShareContents({
    ...accounting(WRAPPER, "0xa"),
    readBlockNumbers: async () => new Map([["0xa", 100n]]),
    readContents: async (request) => {
      reads.push(request);
      return [{ tokenAddress: OTHER, amountRaw: "7" }];
    },
  });

  assert.deepEqual(reads, [{ wrapperAddress: WRAPPER, sharesRaw: "30", blockNumber: 100n }]);
  assert.deepEqual([...contents], [[`received:${WRAPPER}`, [{ tokenAddress: OTHER, amountRaw: "7" }]]]);
});

test("leaves the shares unknown when the block or the contract read is not available", async () => {
  const noBlock = await resolveTransferredShareContents({
    ...accounting(WRAPPER, "0xa"),
    readBlockNumbers: async () => new Map(),
    readContents: async () => assert.fail("must not read without a block"),
  });
  const failedRead = await resolveTransferredShareContents({
    ...accounting(WRAPPER, "0xa"),
    readBlockNumbers: async () => new Map([["0xa", 100n]]),
    readContents: async () => {
      throw new Error("execution reverted");
    },
  });

  assert.equal(noBlock.size, 0);
  assert.equal(failedRead.size, 0);
});
