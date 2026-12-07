import assert from "node:assert/strict";
import test from "node:test";

import { readLiveStrategies } from "./strategies";

const input = { chainId: 8453, walletAddress: "0x00000000000000000000000000000000000000aa", block: 5n };
const wrapper = { wrapperAddress: "0x00000000000000000000000000000000000000f1", poolAddress: "0x00000000000000000000000000000000000000b1", shareBalanceRaw: "10", valueUsd: 120 };
const row = { positionKey: "k", valueUsd: 120, metadata: { wrapperAddress: wrapper.wrapperAddress, isInRange: true } };
const noShares = async ({ calls }: { calls: unknown[] }) => calls.map(() => ({ status: "success", value: 0n }));
const tokens = (extra: object = {}) => async () => ({ result: [], truncated: false, failedBalanceCount: 0, ...extra });

test("strategy exposures are read at the snapshot block and keyed by wrapper", async () => {
  let seenBlock: bigint | undefined;
  const result = await readLiveStrategies(input, {
    getTokens: tokens() as never,
    multicall: noShares as never,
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
  const truncated = await readLiveStrategies(input, { multicall: noShares as never, getTokens: tokens({ truncated: true }) as never, readMellow: empty as never });
  assert.deepEqual(truncated.reasonCodes, ["strategy_enumeration_incomplete"]);

  const unreadable = await readLiveStrategies(input, { multicall: noShares as never, getTokens: tokens() as never, readMellow: (async () => ({ rows: [], providerPartial: true, artifacts: null })) as never });
  assert.deepEqual(unreadable.reasonCodes, ["strategy_read_incomplete"]);

  const failed = await readLiveStrategies(input, { multicall: noShares as never, getTokens: (async () => { throw new Error("down"); }) as never, readMellow: empty as never });
  assert.deepEqual(failed.reasonCodes, ["strategy_enumeration_unavailable"]);
  assert.deepEqual(failed.strategies, []);
});

// Official wrappers are found by address, and their shares are read at the snapshot block.
test("official wrapper shares come from the snapshot block, without relying on token metadata", async () => {
  const official = "0x940d74a151bfd827791352d4560cac3a5764a833";
  let block: bigint | undefined;
  let passed: Array<Record<string, unknown>> = [];
  const result = await readLiveStrategies(input, {
    getTokens: tokens({ result: [{ token_address: wrapper.wrapperAddress, symbol: "mvs:x", name: null, balance: "999" }] }) as never,
    multicall: (async (args: { block: bigint; calls: Array<{ target: string }> }) => {
      block = args.block;
      return args.calls.map((c) => (c.target.toLowerCase() === official ? { status: "success", value: 77n }
        : c.target.toLowerCase() === wrapper.wrapperAddress ? { status: "failure", reason: "call_reverted" }
        : { status: "success", value: 0n }));
    }) as never,
    readMellow: (async (args: { walletTokens: Array<Record<string, unknown>> }) => {
      passed = args.walletTokens;
      return { rows: [], providerPartial: false, artifacts: { wrappers: [], priceAddresses: [] } };
    }) as never,
  });
  assert.equal(block, 5n);
  assert.deepEqual(passed.map((t) => [t.token_address, t.balance]), [[official, "77"]]);
  assert.deepEqual(result.reasonCodes, ["strategy_read_incomplete"]);
});
