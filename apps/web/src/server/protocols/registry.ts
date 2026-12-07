/**
 * Versioned protocol contract registry (Aerodrome legacy and Aero).
 *
 * Every entry is backed by on-chain evidence recorded in
 * docs/aero-migration/contratos-y-tx-aero.md. Contracts whose role is not
 * proven are NOT listed here; they stay as blocking TODOs in that document.
 */

export type ProtocolVersion = "aerodrome" | "aero";

export type ProtocolContractRole =
  | "aero_token"
  | "emissions_receipt_token"
  | "gauge"
  | "voting_escrow"
  | "position_manager"
  | "metarouter"
  | "migration_lock"
  | "migration_lp"
  | "emissions_splitter"
  | "voter"
  | "rewards_distributor"
  | "relay_factory"
  | "lp_sugar"
  | "root_voter"
  | "leaf_voter"
  | "relay"
  | "relay_implementation"
  | "basic_pool"
  | "pool_implementation"
  | "factory_registry"
  | "basic_pool_factory";

export type ProtocolContractEntry = {
  chainId: number;
  /** Lowercase 0x address. */
  address: string;
  role: ProtocolContractRole;
  /** Protocol generation the contract belongs to; `shared` contracts are used by both. */
  protocolVersion: ProtocolVersion | "shared";
  label: string;
  /** Whether source code is verified on Blockscout (drives ABI sourcing in F2-T0). */
  sourceVerified: boolean;
  /**
   * First block where we observed the contract in use. This is evidence of
   * first use, NOT the deployment block. Null when not observed yet.
   */
  firstObservedBlock: number | null;
  /** Evidence reference (document section or tx hash prefix). */
  evidence: string;
};

const BASE_CHAIN_ID = 8453;

function entry(
  input: Omit<ProtocolContractEntry, "chainId" | "address"> & { address: string },
): ProtocolContractEntry {
  return { ...input, chainId: BASE_CHAIN_ID, address: input.address.toLowerCase() };
}

/**
 * Autopilot Relays enumerated by `RelayFactory.allRelays` on 2026-12-07. A Relay
 * created later is not listed, so its logs stay undecoded and unclassified in
 * history (the live reader enumerates the factory and does not depend on this).
 */
const AUTOPILOT_RELAYS = [
  "0xf588F86577C472D83E5F84403951AA0B92fc1Dd6",
  "0xAfa7cA53e0A63d94218728842ED286308435DD86",
  "0xB34A22d4f12C3888f336f833aD87321d1E97fae8",
  "0x61e7e019DE1d6970b23f42754dc500D28bB66085",
  "0x71f9FcbB27E0896C718392344DC0f8398AD47B5e",
  "0x5907ffF0d2706577D169d9035ada5482D469cA72",
  "0x47b113c43c43D0F0B80B868BBd14f530AeE18139",
  "0x412ee0CD2875a23F5555C8D384F9A0D3E4E1Bf59",
  "0xc58a08Af8769a9B9D335A96098909B86e066b2D7",
];

export const PROTOCOL_CONTRACT_REGISTRY: readonly ProtocolContractEntry[] = [
  ...AUTOPILOT_RELAYS.map((address) => entry({
    address,
    role: "relay",
    protocolVersion: "aero",
    label: "Autopilot Relay",
    // A clone of one of the verified implementations below.
    sourceVerified: false,
    firstObservedBlock: null,
    evidence: "RelayFactory.allRelays() read 2026-12-07",
  })),
  entry({
    address: "0x3909f8b833a8beba57cef8c6e713e885b6c359ce",
    role: "relay_implementation",
    protocolVersion: "aero",
    label: "MaxiRelay implementation",
    sourceVerified: true,
    firstObservedBlock: null,
    evidence: "RelayFactory.MAXI_IMPLEMENTATION(), read 2026-12-07; verified on Sourcify",
  }),
  entry({
    address: "0xd5e7843396308aeb6c6d790200923a18aeeb1fa0",
    role: "relay_implementation",
    protocolVersion: "aero",
    label: "ProtocolRelay implementation",
    sourceVerified: true,
    firstObservedBlock: null,
    evidence: "RelayFactory.PROTOCOL_IMPLEMENTATION(), read 2026-12-07; verified on Sourcify",
  }),
  entry({
    address: "0xf634058dc94e6bf8e828e27621320c423bc8b18e",
    role: "basic_pool",
    protocolVersion: "aero",
    label: "Volatile pool AERO/USDC (vAMMV2-AERO/USDC)",
    // A clone of the verified implementation below.
    sourceVerified: false,
    firstObservedBlock: 63991363,
    evidence: "tx 0x214cd827 claimFees; EIP-1167 bytecode, token0/token1/poolFees() read 2026-12-07",
  }),
  entry({
    address: "0x0526cf035c1156b5c598b0d3c2445e38af2e8bde",
    role: "pool_implementation",
    protocolVersion: "aero",
    label: "VolatilePool implementation",
    sourceVerified: true,
    firstObservedBlock: null,
    evidence: "EIP-1167 target of pool 0xf634058d; verified on Sourcify",
  }),
  entry({
    address: "0x382409fad8503fbcdbb27a4211551fa03e884078",
    role: "leaf_voter",
    protocolVersion: "aero",
    label: "LeafVoter (Base)",
    sourceVerified: true,
    firstObservedBlock: 53034356,
    evidence: "tx 0x26420338 emits Redeemed and EmissionsMinted; verified on Sourcify",
  }),
  entry({
    address: "0x7b2a2c12dc5ea2a31455952a05031c3e4bb28f3e",
    role: "factory_registry",
    protocolVersion: "aero",
    label: "FactoryRegistry (Base)",
    sourceVerified: true,
    // First block with code, so no basic pool or gauge is recorded before it.
    firstObservedBlock: 52688310,
    evidence: "FACTORY_REGISTRY() of the LeafVoter; verified on Sourcify; eth_getCode search read 2026-12-07",
  }),
  entry({
    address: "0x8e6a9fcd1d638cc760ffba397605fe3355de76d2",
    role: "basic_pool_factory",
    protocolVersion: "aero",
    label: "VolatilePoolFactory",
    sourceVerified: true,
    firstObservedBlock: null,
    evidence: "targetFactories() of the FactoryRegistry, read 2026-12-07; verified on Sourcify",
  }),
  entry({
    address: "0x78589e876edcebdce72ee3436ab3c9ad3a7cef2d",
    role: "basic_pool_factory",
    protocolVersion: "aero",
    label: "StablePoolFactory",
    sourceVerified: true,
    firstObservedBlock: null,
    evidence: "targetFactories() of the FactoryRegistry, read 2026-12-07; verified on Sourcify",
  }),
  entry({
    address: "0x49d7d4f17Ec56Ef8fA04E464AF5D1A4942CC31e6",
    role: "root_voter",
    protocolVersion: "aero",
    label: "Voter (Aero root)",
    sourceVerified: true,
    firstObservedBlock: null,
    evidence: "VOTER() of the new sAERO escrow; allocates stake per chain",
  }),
  entry({
    address: "0x69dd9db6d8f8e7d83887a704f447b1a584b599a1",
    role: "lp_sugar",
    protocolVersion: "aerodrome",
    label: "LpSugar",
    sourceVerified: true,
    firstObservedBlock: null,
    evidence: "ABI in docs/api-research/abis/base-8453; used by the Mellow strategy reader",
  }),
  entry({
    address: "0xA5283582951ae0cF72bE4BEA54dA63D199264B78",
    role: "relay_factory",
    protocolVersion: "aero",
    label: "RelayFactory (Autopilot)",
    sourceVerified: true,
    firstObservedBlock: null,
    evidence: "factory() of the MaxiRelay holding sAERO #20366 (tx 0xf29a981d); VOTING_ESCROW is the new sAERO",
  }),
  entry({
    address: "0x940181a94A35A4569E4529A3CDfB74e38FD98631",
    role: "aero_token",
    protocolVersion: "aerodrome",
    label: "AERO (legacy)",
    sourceVerified: true,
    firstObservedBlock: null,
    evidence: "contratos-y-tx-aero.md §2",
  }),
  entry({
    address: "0x3f5bF3EdAc59d650D8fDf9657a71F2f904A3a4Ee",
    role: "aero_token",
    protocolVersion: "aero",
    label: "AERO (new)",
    sourceVerified: true,
    firstObservedBlock: 52949817,
    evidence: "tx 0xa6664b6d depositVeNFT emits Transfer; tx 0x6ac5c603 depositLiquid, 1:1 via LiquidMigrated",
  }),
  entry({
    address: "0xeBf418Fe2512e7E6bd9b87a8F0f294aCDC67e6B4",
    role: "voting_escrow",
    protocolVersion: "aerodrome",
    label: "VotingEscrow (legacy)",
    sourceVerified: true,
    firstObservedBlock: null,
    evidence: "contratos-y-tx-aero.md §2",
  }),
  entry({
    address: "0xBF7977E1521e9a3032bf7243Ee4712f311f13915",
    role: "voting_escrow",
    protocolVersion: "aero",
    label: "VotingEscrow (new, sAERO)",
    sourceVerified: true,
    firstObservedBlock: 52949817,
    evidence: "tx 0xa6664b6d depositVeNFT",
  }),
  entry({
    address: "0x827922686190790b37229fd06084350E74485b72",
    role: "position_manager",
    protocolVersion: "aerodrome",
    label: "NonfungiblePositionManager (legacy)",
    sourceVerified: true,
    firstObservedBlock: null,
    evidence: "contratos-y-tx-aero.md §2",
  }),
  entry({
    address: "0x4857DB576eE0e45F10525eC59527BfD10beeC60b",
    role: "position_manager",
    protocolVersion: "aero",
    label: "NonfungiblePositionManager (new)",
    sourceVerified: true,
    firstObservedBlock: 52950129,
    evidence: "tx 0x4f9f08ec migrateSlipstreamToSlipstream",
  }),
  entry({
    address: "0x0fEf9e88A7b76BCDBF451780C6774FE32965Ee98",
    role: "metarouter",
    protocolVersion: "aero",
    label: "Metarouter",
    sourceVerified: true,
    firstObservedBlock: null,
    evidence: "contratos-y-tx-aero.md §4; command table pending (Q2)",
  }),
  entry({
    address: "0x22a2F7340a3fB4C7C389D91eE954766B12476721",
    role: "migration_lock",
    protocolVersion: "aero",
    label: "AerodromeMigration",
    sourceVerified: true,
    firstObservedBlock: 52949817,
    evidence: "tx 0xa6664b6d depositVeNFT, tx 0x6ac5c603 depositLiquid",
  }),
  entry({
    address: "0x293Ba185d875B5c562B552082cfef630dab57baD",
    role: "migration_lp",
    protocolVersion: "aero",
    label: "LpMigrator",
    sourceVerified: true,
    firstObservedBlock: 52950129,
    evidence: "tx 0x4f9f08ec migrateSlipstreamToSlipstream",
  }),
  entry({
    address: "0x9Beb95ccED809C0667bbb6577EE4066aC5cC1156",
    role: "emissions_splitter",
    protocolVersion: "aero",
    label: "Splitter (team emissions share, not the user's)",
    sourceVerified: true,
    firstObservedBlock: null,
    evidence: "contratos-y-tx-aero.md Q3",
  }),
  entry({
    address: "0x16613524e02ad97eDfeF371bC883F2F5d6C480A5",
    role: "voter",
    protocolVersion: "aerodrome",
    label: "Voter",
    sourceVerified: true,
    firstObservedBlock: null,
    evidence: "legacy Aerodrome Voter; reuse by Aero is NOT verified (calls seen are pre-migration preparation); Q4 open",
  }),
  entry({
    address: "0x227f65131A261548b057215bB1D5Ab2997964C7d",
    role: "rewards_distributor",
    protocolVersion: "aerodrome",
    label: "RewardsDistributor",
    sourceVerified: true,
    firstObservedBlock: null,
    evidence: "legacy Aerodrome RewardsDistributor; reuse by Aero is NOT verified (the 2026-10-22 claim is legacy preparation); Q4 open",
  }),
  entry({
    address: "0x6CdDa0E730744DC6fF67654B35350Adad05EceE7",
    role: "emissions_receipt_token",
    protocolVersion: "aero",
    label: "xAERO (emissions receipt token)",
    sourceVerified: true,
    firstObservedBlock: 53034356,
    evidence: "tx 0x26420338 claimEmissions mint and burn",
  }),
  entry({
    address: "0x14018f5AFaeCA44BB49d5036267d836723B57c91",
    role: "gauge",
    protocolVersion: "aero",
    label: "CLGauge (explorer label, source not verified)",
    sourceVerified: false,
    firstObservedBlock: 53215842,
    evidence: "tx 0xac13a4ff claimEmissions",
  }),
  entry({
    address: "0x4262b2d1415345b98E656a56c2f12cDBb1118539",
    role: "gauge",
    protocolVersion: "aero",
    label: "CLGauge (explorer label, source not verified)",
    sourceVerified: false,
    firstObservedBlock: null,
    evidence: "contratos-y-tx-aero.md section 8: claimEmissions observed",
  }),
  entry({
    address: "0x74a30B3357121a822aDB91A539F4B11b5fb7cb3F",
    role: "gauge",
    protocolVersion: "aero",
    label: "CLGauge (explorer label, source not verified)",
    sourceVerified: false,
    firstObservedBlock: 66906948,
    evidence: "tx 0x53bd1521 returns position NFT 6338802 and emits its emissions claim; tx 0x15572693 receives NFT 6730644 on stake",
  }),
  entry({
    address: "0x46a9dCa72D78366571bE583aa69C1DC16E6889fB",
    role: "gauge",
    protocolVersion: "aero",
    label: "CLGauge (explorer label, source not verified)",
    sourceVerified: false,
    firstObservedBlock: 66906668,
    evidence: "tx 0x200ba44f receives position NFT 6729897 on stake",
  }),
  entry({
    address: "0x5b14d6D194e49330647EB4717010adE1b1b3f8B5",
    role: "gauge",
    protocolVersion: "aero",
    label: "CLGauge (identified by its logs, source not verified)",
    sourceVerified: false,
    firstObservedBlock: 65657894,
    evidence: "tx 0xd2d92c11 and tx 0x7285c654 return position NFTs 5768774 and 6339882 and emit their emissions claims",
  }),
  entry({
    address: "0xd424BA8ca9d4E278753DE76651a0095451e65cD1",
    role: "gauge",
    protocolVersion: "aero",
    label: "V2Gauge (explorer label, source not verified)",
    sourceVerified: false,
    firstObservedBlock: 53034356,
    evidence: "tx 0x26420338 claimEmissions",
  }),
];

const BY_ADDRESS = new Map(
  PROTOCOL_CONTRACT_REGISTRY.map((item) => [`${item.chainId}:${item.address}`, item] as const),
);

const ADDRESS_PATTERN = /^0x[a-fA-F0-9]{40}$/;

/** Looks a contract up by chain and address; unknown addresses return null (never guessed). */
export function lookupProtocolContract(chainId: number, address: string | null | undefined) {
  const candidate = address?.trim();
  if (!candidate || !ADDRESS_PATTERN.test(candidate)) {
    return null;
  }

  return BY_ADDRESS.get(`${chainId}:${candidate.toLowerCase()}`) ?? null;
}

/**
 * Returns the protocol version of a contract. `shared` contracts need the
 * caller to decide from block/evidence, so they resolve to `shared` here.
 */
export function resolveProtocolVersion(chainId: number, address: string | null | undefined) {
  return lookupProtocolContract(chainId, address)?.protocolVersion ?? null;
}

export function listProtocolContracts(filter: {
  chainId: number;
  role?: ProtocolContractRole;
  protocolVersion?: ProtocolVersion | "shared";
}) {
  return PROTOCOL_CONTRACT_REGISTRY.filter(
    (item) =>
      item.chainId === filter.chainId &&
      (!filter.role || item.role === filter.role) &&
      (!filter.protocolVersion || item.protocolVersion === filter.protocolVersion),
  );
}

type ProtocolTransactionEvidence = {
  to_address?: string | null;
  logs?: ReadonlyArray<{ address?: string | null }> | null;
};

/**
 * Protocol versions evidenced by a transaction: its call target and its log
 * emitters. Empty means no registry evidence, two means both generations take
 * part (a migration); neither case is ever collapsed into a guess.
 */
export function resolveTransactionProtocolVersions(chainId: number, tx: ProtocolTransactionEvidence): ProtocolVersion[] {
  const versions = new Set<ProtocolVersion>();
  for (const address of [tx.to_address, ...(tx.logs ?? []).map((log) => log.address)]) {
    const version = resolveProtocolVersion(chainId, address);
    if (version && version !== "shared") versions.add(version);
  }
  return [...versions].sort();
}

/** Roles whose registry evidence ties them to the voting escrow of their own version. */
const ESCROW_BOUND_ROLES = new Set<ProtocolContractRole>(["voter", "root_voter", "rewards_distributor", "relay_factory"]);

/** Contracts the governance classification rules may apply to, among registered ones. */
export function isGovernanceContractRole(role: ProtocolContractRole) {
  return role === "voting_escrow" || ESCROW_BOUND_ROLES.has(role);
}

/**
 * The voting escrow a governance call refers to, by address only. A call to an
 * escrow names it. Otherwise the target's own version and any escrow that
 * emitted a log must point to one single escrow, or it stays unresolved.
 */
export function resolveVotingEscrowAddress(input: {
  chainId: number;
  targetAddress: string | null | undefined;
  logAddresses?: ReadonlyArray<string | null | undefined>;
}) {
  const target = lookupProtocolContract(input.chainId, input.targetAddress);
  if (target?.role === "voting_escrow") return target.address;

  const candidates = new Set<string>();
  if (target && ESCROW_BOUND_ROLES.has(target.role) && target.protocolVersion !== "shared") {
    for (const escrow of listProtocolContracts({
      chainId: input.chainId,
      role: "voting_escrow",
      protocolVersion: target.protocolVersion,
    })) candidates.add(escrow.address);
  }
  for (const address of input.logAddresses ?? []) {
    const emitter = lookupProtocolContract(input.chainId, address);
    if (emitter?.role === "voting_escrow") candidates.add(emitter.address);
  }
  return candidates.size === 1 ? [...candidates][0]! : null;
}
