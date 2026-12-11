/**
 * Test support: the user's real direct transactions (gauge withdrawal, position
 * manager multicall, basic pool fee claim) as the engine sees them, decoded with
 * the bundled ABIs only. The fixtures carry no timestamp, so a SYNTHETIC one is
 * derived from the block number to keep their real order.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import type { MoralisDecodedTransaction } from "@/server/analysis/decoded-history";
import { decodeTransactionLogs } from "@/server/history-source/decode-logs";
import { normalizeLog } from "@/server/history-source/normalize";

import type { RawMetarouterFixture } from "./metarouterFixtureTx";
import { syntheticTimestamp } from "./metarouterFixtureTx";
import { registry } from "./syntheticMetarouterTx";

export type DirectFixtureName =
  | "direct-gauge-withdraw" | "direct-npm-multicall" | "basic-volatile-pool-call" | "claim-emissions-v2-gauge-b"
  | "root-voter-allocate" | "relay-reward-claim";

export const directFixture = (name: DirectFixtureName) => JSON.parse(readFileSync(
  resolve(process.cwd(), "src/server/protocols/aero/__fixtures__", `${name}.json`),
  "utf8",
)) as RawMetarouterFixture;

export function directTx(name: DirectFixtureName): MoralisDecodedTransaction {
  const fixture = directFixture(name);
  return decodeTransactionLogs({
    hash: fixture.hash,
    from_address: fixture.from,
    to_address: fixture.to,
    value: fixture.value,
    input: fixture.input,
    receipt_status: "1",
    block_timestamp: syntheticTimestamp(fixture.blockNumber),
    block_number: String(fixture.blockNumber),
    transaction_index: "0",
    logs: fixture.logs.map((log) => normalizeLog({
      transactionHash: fixture.hash,
      logIndex: BigInt(log.logIndex),
      address: log.address,
      data: log.data,
      topics: log.topics,
    })),
  }, registry());
}
