/**
 * Verified Aero ABIs that ship with the build, so decoding and classification
 * never download them at runtime. The JSON files in ./abis are verbatim copies
 * of docs/api-research/abis (a test fails if they drift); they live here because
 * only files under apps/web are certainly part of the Trigger.dev bundle.
 */
import { inferContractKind } from "@/server/analysis/decoded-history/abi-registry";
import { normalizeAddress } from "@/server/analysis/decoded-history/address";
import type { AbiRegistryEntry, Address, ContractAbiRecord, ContractKind } from "@/server/analysis/decoded-history/types";
import { listSupportedChains } from "@/chains/chains";
import { listProtocolContracts, type ProtocolVersion } from "@/server/protocols/registry";

import manifest from "./abis/aero-abi-registry.json";
import aeroToken from "./abis/0x3f5bf3edac59d650d8fdf9657a71f2f904a3a4ee.json";
import xAeroToken from "./abis/0x6cdda0e730744dc6ff67654b35350adad05ecee7.json";
import votingEscrow from "./abis/0xbf7977e1521e9a3032bf7243ee4712f311f13915.json";
import positionManager from "./abis/0x4857db576ee0e45f10525ec59527bfd10beec60b.json";
import metarouter from "./abis/0x0fef9e88a7b76bcdbf451780c6774fe32965ee98.json";
import aerodromeMigration from "./abis/0x22a2f7340a3fb4c7c389d91ee954766b12476721.json";
import lpMigrator from "./abis/0x293ba185d875b5c562b552082cfef630dab57bad.json";
import splitter from "./abis/0x9beb95cced809c0667bbb6577ee4066ac5cc1156.json";
import maxiRelay from "./abis/0x3909f8b833a8beba57cef8c6e713e885b6c359ce.json";
import protocolRelay from "./abis/0xd5e7843396308aeb6c6d790200923a18aeeb1fa0.json";
import volatilePool from "./abis/0x0526cf035c1156b5c598b0d3c2445e38af2e8bde.json";
import rootVoter from "./abis/0x49d7d4f17ec56ef8fa04e464af5d1a4942cc31e6.json";

export type BundledAbiEntry = AbiRegistryEntry & {
  protocolVersion: ProtocolVersion;
  /** Block range stays null without evidence. */
  validFromBlock: number | null;
  validToBlock: number | null;
  /** First block seen in the evidence transactions, not the deployment block. */
  firstObservedBlock: number | null;
  evidence: string;
};

const ARTIFACTS = [
  aeroToken, xAeroToken, votingEscrow, positionManager, metarouter, aerodromeMigration, lpMigrator, splitter,
  maxiRelay, protocolRelay, volatilePool, rootVoter,
] as unknown as Array<ContractAbiRecord & { abi: readonly unknown[] }>;

/** Manifest kinds that are also engine contract kinds; the rest are plain observed contracts. */
const SEED_KINDS: Record<string, ContractKind> = {
  token: "token",
  router: "router",
  "position-manager": "position-manager",
  pool: "pool",
};

const BUNDLED = new Map<string, BundledAbiEntry>(
  manifest.entries.map((item) => {
    const artifact = ARTIFACTS.find((candidate) => candidate.address === item.address);
    if (!artifact) throw new Error(`BUNDLED_AERO_ABI_MISSING:${item.address}`);
    return [`${item.chainId}:${item.address}`, {
      ...artifact,
      expectedKind: inferContractKind({
        seedKind: SEED_KINDS[item.expectedKind] ?? "observed-contract",
        contractName: artifact.source.contractName,
      }),
      protocolVersion: item.protocolVersion as ProtocolVersion,
      validFromBlock: item.validFromBlock,
      validToBlock: item.validToBlock,
      firstObservedBlock: item.firstObservedBlock,
      evidence: item.evidence,
    }];
  }),
);

/**
 * Relays are clones, so they have no ABI of their own: each listed one takes the
 * ABI of its implementation. Both Relay implementations declare the same events
 * and the same deposit, withdrawal and claim calls, so the MaxiRelay ABI stands
 * for every listed Relay.
 */
for (const clone of listProtocolContracts({ chainId: manifest.chainId, role: "relay" })) {
  const implementation = BUNDLED.get(`${clone.chainId}:0x3909f8b833a8beba57cef8c6e713e885b6c359ce`)!;
  BUNDLED.set(`${clone.chainId}:${clone.address}`, {
    ...implementation,
    address: clone.address as Address,
    label: clone.label,
    evidence: clone.evidence,
  });
}

/**
 * Leaf chains run the same deployment as Base at the same addresses (F6-T1): the Metarouter,
 * the position managers and xAERO have code of the same length on every chain, differing only
 * in short runs that hold chain-specific immutable addresses (read 2026-12-11). Each takes the
 * Base ABI of its role.
 */
const BASE_ROLE_ABIS = {
  metarouter: BUNDLED.get(`${manifest.chainId}:0x0fef9e88a7b76bcdbf451780c6774fe32965ee98`)!,
  position_manager: BUNDLED.get(`${manifest.chainId}:0x4857db576ee0e45f10525ec59527bfd10beec60b`)!,
  emissions_receipt_token: BUNDLED.get(`${manifest.chainId}:0x6cdda0e730744dc6ff67654b35350adad05ecee7`)!,
} as const;
for (const chain of listSupportedChains().filter((item) => item.aero.role === "leaf")) {
  for (const contract of listProtocolContracts({ chainId: chain.chainId })) {
    const source = BASE_ROLE_ABIS[contract.role as keyof typeof BASE_ROLE_ABIS];
    if (!source) continue;
    BUNDLED.set(`${chain.chainId}:${contract.address}`, {
      ...source,
      chainId: chain.chainId,
      address: contract.address as Address,
      label: contract.label,
      firstObservedBlock: null,
      validFromBlock: null,
      validToBlock: null,
      evidence: `${contract.evidence}; ABI of the Base deployment (${source.address})`,
    });
  }
}

export function getBundledAbi(chainId: number, address: string): BundledAbiEntry | null {
  const normalized = normalizeAddress(address);
  return normalized ? BUNDLED.get(`${chainId}:${normalized}`) ?? null : null;
}

/**
 * Overlays the bundled ABIs on the stored ones: they win over any stored row
 * (including an empty one) for their addresses. They are inserted last, so a
 * "first contract of a kind" lookup keeps finding the stored legacy contract.
 */
export function withBundledAbis(chainId: number, stored: Map<Address, AbiRegistryEntry>) {
  const registry = new Map(stored);
  for (const entry of BUNDLED.values()) {
    if (entry.chainId !== chainId) continue;
    registry.delete(entry.address);
    registry.set(entry.address, entry);
  }
  return registry;
}
