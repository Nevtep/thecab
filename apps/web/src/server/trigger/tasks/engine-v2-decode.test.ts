import assert from "node:assert/strict";
import test from "node:test";

import { ERC20_TRANSFER_TOPIC } from "@/server/analysis/decoded-history/constants";

import { runEngineV2DecodeCanonicalCalls, runEngineV2EnsureAbiRegistry } from "./engine-v2-decode.task";

const walletAddress = "0x0000000000000000000000000000000000000001";

test("runEngineV2EnsureAbiRegistry discovers ABI seeds from protocol log emitters and transfer token evidence", async () => {
  const ensuredSeeds: Array<{ address: string; sourceHint: string | null | undefined }> = [];

  const result = await runEngineV2EnsureAbiRegistry({
    chainId: 8453,
    walletAddress,
  }, {
    apiKey: "test-api-key",
    abiRegistryRepository: {
      getContractAbi: async () => null,
      putFetchedAbi: async () => null,
    },
    loadTransactions: async () => [{
      hash: "0x1",
      from_address: walletAddress,
      to_address: "0x00000000000000000000000000000000000000aa",
      receipt_status: "1",
      input: "0x",
      logs: [
        {
          address: "0x0000000000000000000000000000000000000010",
          topic0: "0x1111111111111111111111111111111111111111111111111111111111111111",
          decoded_event: {
            signature: "Swap(address,uint256,uint256)",
          },
        },
        {
          address: "0x0000000000000000000000000000000000000020",
          topic0: ERC20_TRANSFER_TOPIC,
          decoded_event: {
            signature: "Transfer(address,address,uint256)",
            params: [
              { name: "from", value: walletAddress },
              { name: "to", value: "0x0000000000000000000000000000000000000002" },
              { name: "value", value: "1" },
            ],
          },
        },
      ],
    }],
    loadRegistry: async () => new Map(),
    ensureAbi: async ({ seed }) => {
      ensuredSeeds.push({ address: String(seed.address).toLowerCase(), sourceHint: seed.sourceHint });
      return { status: "miss", reason: "test" };
    },
    trigger: async () => undefined,
  });

  assert.equal(result.abiSeedCount, 4);
  assert.equal(result.observedSeedCount, 2);
  assert.ok(ensuredSeeds.some((seed) => seed.address === "0x0000000000000000000000000000000000000010" && seed.sourceHint?.includes("Observed log emitter Swap(address,uint256,uint256)")));
  assert.ok(ensuredSeeds.some((seed) => seed.address === "0x0000000000000000000000000000000000000020" && seed.sourceHint === "Observed transfer token contract"));
});
test("runEngineV2DecodeCanonicalCalls persists decoded non-standard logs for DB-based enrichment", async () => {
  const voter = "0x00000000000000000000000000000000000000aa";
  const abi = [{
    type: "event",
    name: "GaugeCreated",
    inputs: [
      { name: "pool", type: "address", indexed: true },
      { name: "gauge", type: "address", indexed: false },
      { name: "bribeVotingReward", type: "address", indexed: false },
    ],
  }];
  const word = (byte: string) => "0".repeat(24) + byte.repeat(20);
  const persisted: Array<{ chainId: number; updates: Array<{ txHash: string; logIndex: number; decodedEventJson: { label?: string; params?: Array<{ name?: string; value?: string }> } }> }> = [];
  await runEngineV2DecodeCanonicalCalls({ chainId: 8453, walletAddress: "0x00000000000000000000000000000000000000ff" }, {
    loadTransactions: async () => [{
      hash: "0xABC",
      input: "0x",
      logs: [
        { log_index: "7", address: voter, topic0: "0x9b8203efe7fe42185a7755b0510f87c8b693971d6a7c22520aaf683e6b124261", topic1: "0x" + word("11"), data: "0x" + word("22") + word("33"), decoded_event: null },
        { log_index: "8", address: voter, topic0: "0x01", data: "0x", decoded_event: { label: "Transfer" } },
      ],
    }] as never,
    loadRegistry: async () => new Map([[voter, { abi }]]) as never,
    persistDecodedCalls: async () => {},
    persistDecodedLogs: async (input) => { persisted.push(input as never); },
    trigger: async () => undefined,
  });
  assert.equal(persisted.length, 1);
  const [update] = persisted[0].updates;
  assert.equal(persisted[0].updates.length, 1);
  assert.equal(update.txHash, "0xabc");
  assert.equal(update.logIndex, 7);
  assert.equal(update.decodedEventJson.label, "GaugeCreated");
  assert.deepEqual(update.decodedEventJson.params?.map((param) => [param.name, param.value]), [
    ["pool", "0x" + "11".repeat(20)],
    ["gauge", "0x" + "22".repeat(20)],
    ["bribeVotingReward", "0x" + "33".repeat(20)],
  ]);
});
