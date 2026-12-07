import assert from "node:assert/strict";
import test from "node:test";

import { readLiveStrategies } from "./strategies";

const input = { chainId: 8453, walletAddress: "0x00000000000000000000000000000000000000aa", block: 5n };
const wrapper = { wrapperAddress: "0x00000000000000000000000000000000000000f1", poolAddress: "0x00000000000000000000000000000000000000b1", shareBalanceRaw: "10", valueUsd: 120 };
const row = { positionKey: "k", valueUsd: 120, metadata: { wrapperAddress: wrapper.wrapperAddress, isInRange: true } };
const tokens = (extra: object = {}) => async () => ({ result: [], truncated: false, failedBalanceCount: 0, ...extra });

test("strategy exposures are read at the snapshot block and keyed by wrapper", async () => {
  let seenBlock: bigint | undefined;
  const result = await readLiveStrategies(input, {
    getTokens: tokens() as never,
    readMellow: (async (args: { block?: bigint }) => {
      seenBlock = args.block;
      return { rows: [row], providerPartial: false, artifacts: { wrappers: [wrapper], priceAddresses: [] } };
    }) as never,
  });
  assert.equal(seenBlock, 5n);
  assert.deepEqual(result.strategies.map((s) => [s.wrapperAddress, s.poolAddress, s.valueUsd, s.isInRange]), [[wrapper.wrapperAddress, wrapper.poolAddress, 120, true]]);
  assert.deepEqual(result.reasonCodes, []);
});

test("an incomplete or failed strategy read is reported, never an empty success", async () => {
  const empty = async () => ({ rows: [], providerPartial: false, artifacts: { wrappers: [], priceAddresses: [] } });
  const truncated = await readLiveStrategies(input, { getTokens: tokens({ truncated: true }) as never, readMellow: empty as never });
  assert.deepEqual(truncated.reasonCodes, ["strategy_enumeration_incomplete"]);

  const unreadable = await readLiveStrategies(input, { getTokens: tokens() as never, readMellow: (async () => ({ rows: [], providerPartial: true, artifacts: null })) as never });
  assert.deepEqual(unreadable.reasonCodes, ["strategy_read_incomplete"]);

  const failed = await readLiveStrategies(input, { getTokens: (async () => { throw new Error("down"); }) as never, readMellow: empty as never });
  assert.deepEqual(failed.reasonCodes, ["strategy_enumeration_unavailable"]);
  assert.deepEqual(failed.strategies, []);
});
