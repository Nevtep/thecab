/**
 * Aero votes: a lock allocates its voting power to gauges through the root
 * Voter (`allocate`, `allocateGauges`), whose `GaugesAllocated` log names the
 * chain and each gauge with its share. A gauge is named by the pool the
 * `FactoryRegistry` registered it for (the stored Aero catalog). The first test
 * uses a real transaction and real registry logs; the others are SYNTHETIC
 * variations of it.
 */
import assert from "node:assert/strict";
import test from "node:test";

import { encodeAbiParameters, encodeEventTopics, type Abi, type Hex } from "viem";

import type { MoralisDecodedTransaction } from "@/server/analysis/decoded-history";
import { getBundledAbi } from "@/server/protocols/aero/bundledAbis";
import { NO_AERO_BASIC_FACTS, decodeRegistryLogs, type AeroBasicFacts } from "@/server/protocols/aero/catalog";
import { directFixture, directTx } from "@/server/protocols/aero/directFixtureTx";
import { realRegistryLogs } from "@/server/protocols/aero/registryFixture";
import { decodeTransactionLogs } from "@/server/history-source/decode-logs";
import { normalizeLog } from "@/server/history-source/normalize";
import { registry } from "@/server/protocols/aero/syntheticMetarouterTx";

import { classifyTransactionsChronologically } from "./chronological-classifier";

const ROOT_VOTER = "0x49d7d4f17ec56ef8fa04e464af5d1a4942cc31e6";
const SAERO = "0xbf7977e1521e9a3032bf7243ee4712f311f13915";
const VOTED_POOL = "0xd0acf293547457fb4fe9ee32ca93e89497626816";
const VOTED_GAUGE = "0x4a3b6a77b545584d870d4a6de446aac4610c60d5";
const OTHER_GAUGE = "0x00000000000000000000000000000000000000ee";
const FIXTURE = directFixture("root-voter-allocate");
const VOTER = FIXTURE.from as `0x${string}`;

function factsFromRealRegistry(): AeroBasicFacts {
  const records = decodeRegistryLogs(realRegistryLogs());
  return {
    ...NO_AERO_BASIC_FACTS,
    catalog: {
      pools: new Map(records.pools.map((item) => [item.pool, null])),
      gauges: new Map(records.gauges.map((item) => [item.gauge, item.pool])),
    },
  };
}

function classify(tx: MoralisDecodedTransaction, basicFacts: AeroBasicFacts = factsFromRealRegistry()) {
  return classifyTransactionsChronologically({
    chainId: 8453,
    walletAddress: VOTER,
    registry: registry(),
    basicFacts,
    transactions: [tx],
  })[0]!.classification;
}

/** The real transaction with its root Voter `GaugesAllocated` log replaced. */
function withAllocation(input: { chainId: bigint; gauges: Array<{ gauge: string; allocated: bigint }> }): MoralisDecodedTransaction {
  const abi = getBundledAbi(8453, ROOT_VOTER)!.abi as Abi;
  const topics = encodeEventTopics({ abi, eventName: "GaugesAllocated", args: { _tokenId: 615n, _chainId: input.chainId } }) as Hex[];
  const data = encodeAbiParameters(
    [{ type: "tuple[]", components: [{ name: "gauge", type: "address" }, { name: "allocated", type: "uint128" }, { name: "data", type: "bytes" }] }],
    [input.gauges.map((item) => ({ gauge: item.gauge as Hex, allocated: item.allocated, data: "0x" as Hex }))],
  );
  const logs = FIXTURE.logs.map((log) => (log.address === ROOT_VOTER && log.topics[0] === topics[0] ? { ...log, topics, data } : log));
  return decodeTransactionLogs({
    hash: FIXTURE.hash,
    from_address: FIXTURE.from,
    to_address: FIXTURE.to,
    value: FIXTURE.value,
    input: FIXTURE.input,
    receipt_status: "1",
    block_timestamp: "2026-10-24T00:00:00.000Z",
    block_number: String(FIXTURE.blockNumber),
    transaction_index: "0",
    logs: logs.map((log) => normalizeLog({
      transactionHash: FIXTURE.hash, logIndex: BigInt(log.logIndex), address: log.address, data: log.data, topics: log.topics,
    })),
  }, registry());
}

test("a real root Voter allocation is a vote of that sAERO lock for the pool of each gauge", () => {
  const result = classify(directTx("root-voter-allocate"));
  assert.equal(result.eventType, "governance_vote");
  assert.equal(result.eventFamily, "governance");
  assert.equal(result.coverageStatus, "full");
  assert.deepEqual(result.reasonCodes, []);
  assert.equal(result.metadataJson?.lockTokenId, "615");
  assert.equal(result.metadataJson?.votingEscrowAddress, SAERO);
  assert.deepEqual(result.metadataJson?.votedPools, [{ poolAddress: VOTED_POOL, weightPercent: "100" }]);
  assert.deepEqual(result.metadataJson?.votedGauges, [{ chainId: "8453", gaugeAddress: VOTED_GAUGE, allocatedRaw: "3169311625917724312" }]);
});

test("shares follow each gauge's allocated amount", () => {
  const result = classify(withAllocation({ chainId: 8453n, gauges: [{ gauge: VOTED_GAUGE, allocated: 1n }, { gauge: VOTED_GAUGE, allocated: 3n }] }));
  assert.deepEqual(result.metadataJson?.votedPools, [
    { poolAddress: VOTED_POOL, weightPercent: "25" },
    { poolAddress: VOTED_POOL, weightPercent: "75" },
  ]);
});

test("a gauge the catalog does not name leaves the vote partial, without a pool for it", () => {
  const result = classify(withAllocation({ chainId: 8453n, gauges: [{ gauge: VOTED_GAUGE, allocated: 1n }, { gauge: OTHER_GAUGE, allocated: 1n }] }));
  assert.equal(result.eventType, "governance_vote");
  assert.equal(result.coverageStatus, "partial");
  assert.deepEqual(result.reasonCodes, ["vote_gauge_pool_unresolved"]);
  assert.deepEqual(result.metadataJson?.votedPools, [{ poolAddress: VOTED_POOL, weightPercent: "50" }]);
});

test("gauges of another chain are not named with this chain's catalog", () => {
  const result = classify(withAllocation({ chainId: 10n, gauges: [{ gauge: VOTED_GAUGE, allocated: 1n }] }));
  assert.equal(result.coverageStatus, "partial");
  assert.deepEqual(result.reasonCodes, ["vote_gauge_pool_unresolved"]);
  assert.deepEqual(result.metadataJson?.votedPools, []);
});

test("without its GaugesAllocated log the allocation is a partial vote with no pools", () => {
  const tx = directTx("root-voter-allocate");
  const result = classify({ ...tx, logs: (tx.logs ?? []).filter((log) => log.decoded_event?.label !== "GaugesAllocated") });
  assert.equal(result.eventType, "governance_vote");
  assert.equal(result.coverageStatus, "partial");
  assert.deepEqual(result.reasonCodes, ["missing_explicit_evidence"]);
  assert.equal(result.metadataJson?.votedPools, undefined);
});

test("without a catalog no gauge is named", () => {
  const result = classify(directTx("root-voter-allocate"), NO_AERO_BASIC_FACTS);
  assert.equal(result.coverageStatus, "partial");
  assert.deepEqual(result.reasonCodes, ["vote_gauge_pool_unresolved"]);
});
