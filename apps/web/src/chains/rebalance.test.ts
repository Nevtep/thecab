import assert from "node:assert/strict";
import test from "node:test";

import { listSupportedChains } from "./chains";
import { getRebalanceChain, listRebalanceChains, verifyRebalanceChain, type RebalanceChainReads } from "./rebalance";

test("Base is the only rebalance chain and every contract comes from its chain entry", () => {
  const base = getRebalanceChain(8453);
  assert.ok(base);
  assert.deepEqual(base, {
    chainId: 8453,
    metarouter: "0x0fef9e88a7b76bcdbf451780c6774fe32965ee98",
    positionManager: "0x4857db576ee0e45f10525ec59527bfd10beec60b",
    clFactory: "0x9cb220581b91b0c83223012fe69688b92ad07a76",
    factoryRegistry: "0x7b2a2c12dc5ea2a31455952a05031c3e4bb28f3e",
    metaquoter: "0x1ddfec5058180c207f55bb77d95acdd0d8227868",
    wrappedNative: "0x4200000000000000000000000000000000000006",
    explorerBaseUrl: "https://basescan.org",
  });
  assert.deepEqual(listRebalanceChains().map((chain) => chain.chainId), [8453]);
});

test("a chain without a verified quoter has no rebalance entry", () => {
  for (const chain of listSupportedChains().filter((entry) => entry.chainId !== 8453)) {
    assert.equal(getRebalanceChain(chain.chainId), null, chain.key);
  }
  assert.equal(getRebalanceChain(999_999), null);
});

const baseReads: RebalanceChainReads = {
  code: async () => true,
  positionManagerFactory: async () => "0x9CB220581b91b0C83223012FE69688b92aD07a76",
  metaquoterRegistry: async () => "0x7b2a2c12dc5ea2a31455952a05031c3e4bb28f3e",
  metarouterRegistry: async () => "0x7b2a2c12dc5ea2a31455952a05031c3e4bb28f3e",
  metarouterWeth: async () => "0x4200000000000000000000000000000000000006",
};

test("verification passes when every address agrees on chain", async () => {
  const chain = getRebalanceChain(8453)!;
  assert.deepEqual(await verifyRebalanceChain(chain, baseReads), { ok: true, failures: [] });
});

test("verification names each address that disagrees on chain", async () => {
  const chain = getRebalanceChain(8453)!;
  const result = await verifyRebalanceChain(chain, {
    ...baseReads,
    code: async (address) => address !== chain.metaquoter,
    metaquoterRegistry: async () => "0x0000000000000000000000000000000000000001",
    metarouterWeth: async () => "0x0000000000000000000000000000000000000002",
  });
  assert.equal(result.ok, false);
  assert.deepEqual(result.failures, ["metaquoter:no_code", "metaquoter:factory_registry", "metarouter:weth"]);
});
