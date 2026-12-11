/**
 * Test support: real `FactoryRegistry` logs (HyperSync, filtered by topic) for
 * two gauges: the AERO/USDC volatile pool gauge of the reference wallet and the
 * gauge voted in the `root-voter-allocate` fixture, with each pool's creation.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import type { ContractLog } from "@/server/history-source/types";

type RawRegistryLog = { address: string; blockNumber: number; topics: string[]; data: string };

export function realRegistryLogs(): ContractLog[] {
  const fixture = JSON.parse(readFileSync(
    resolve(process.cwd(), "src/server/protocols/aero/__fixtures__/factory-registry-logs.json"),
    "utf8",
  )) as { logs: RawRegistryLog[] };
  return fixture.logs.map((log) => ({ ...log, blockNumber: BigInt(log.blockNumber) }));
}
