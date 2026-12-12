export const SUPPORTED_CHAIN_ID = 8453;

/** Placeholder address that stands for the chain's native coin wherever a token address is expected. */
export const NATIVE_TOKEN_ADDRESS = "0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee";

export type SupportedChainKey = "base" | "optimism" | "ethereum" | "arbitrum" | "ink" | "robinhood" | "arc" | "elysium";

/**
 * Aero contracts of one chain. Base is the root chain (AERO, VotingEscrow, root Voter, listed in
 * server/protocols/registry.ts); every other chain is a leaf chain whose contracts are listed here.
 * Source and on-chain evidence: docs/aero-migration/fases/fase-6-multichain.md (F6-T1).
 */
export type AeroChainContracts = {
  role: "root" | "leaf";
  factoryRegistry: string;
  /** First block the catalog reads from: first block with code, or the first log where the RPC keeps no history. */
  factoryRegistryFirstBlock: number;
  clFactory: string;
  leafVoter: string;
  /** Slipstream position managers; Arc keeps its "Aero Lite" one besides the full deployment. */
  positionManagers: readonly string[];
  metarouter: string;
  /** xAERO, the per-chain emissions receipt token. */
  receiptToken: string;
  /**
   * Slipstream `Metaquoter` (quotes against pools validated through the FactoryRegistry); null until verified
   * on chain for the chain. Source: metadex-slipstream-public `deployment-addresses/cl-<chain>.json`.
   */
  metaquoter: string | null;
};

/** Hyperlane identities of the chain (hyperlane-registry `chains/<name>/addresses.yaml`). */
export type HyperlaneChainContracts = {
  domain: number;
  mailbox: string;
  /** Interchain account router v3. */
  icaRouter: string;
  /** `bytecodeHash()` of the ICA router, read on-chain 2026-12-11. */
  icaBytecodeHash: `0x${string}`;
};

export type SupportedChain = {
  key: SupportedChainKey;
  chainId: number;
  name: string;
  network: string;
  explorerBaseUrl: string;
  alchemyNetwork: string;
  /** Whether Alchemy's Prices API covers the network (feature-support-by-chain, read 2026-12-11). */
  alchemyPricesSupported: boolean;
  /** Env var holding a full RPC URL; chains without one use the Alchemy URL of `alchemyNetwork`. */
  rpcUrlEnvVar: string | null;
  hypersyncUrl: string;
  aerodromePositionManagerAddress: string | null;
  /** Native coin symbol; it always has 18 decimals. */
  nativeSymbol: string;
  /**
   * Wrapped native token (WETH9 interface: `Deposit`/`Withdrawal`); null when not verified for the chain.
   * Leaf chains: verified 2026-12-11 by `symbol()` WETH and both event topics in the deployed bytecode.
   */
  wrappedNativeAddress: string | null;
  /**
   * Token whose price stands for the native coin (same unit, 18 decimals), verified on chain
   * (`symbol()` WETH, `decimals()` 18, read 2026-12-11). Null when the native coin is not ETH
   * or no wrapped token was verified: the native coin is then left unpriced.
   */
  nativePriceTokenAddress: string | null;
  /** Small chain-scoped bootstrap of core assets (lowercase address -> symbol), spec 004 FR-023. */
  coreTokens: Readonly<Record<string, string>>;
  /**
   * Tokens that count as US dollars (lowercase address -> symbol); empty where none is configured.
   * Chosen by the product owner (spec 018 decision 6) and verified by `symbol()` on chain. The list only
   * says what counts as a dollar leg; values still use the real price, so a depeg shows.
   */
  usdStablecoins: Readonly<Record<string, string>>;
  aero: AeroChainContracts;
  hyperlane: HyperlaneChainContracts;
};

/** The same address on every Aero chain (app.aero.xyz/docs/security, "All chains"). */
const AERO_LEAF_VOTER = "0x382409fad8503fbcdbb27a4211551fa03e884078";
const AERO_POSITION_MANAGER = "0x4857db576ee0e45f10525ec59527bfd10beec60b";
const AERO_METAROUTER = "0x0fef9e88a7b76bcdbf451780c6774fe32965ee98";

function leafChain(input: Omit<SupportedChain, "aerodromePositionManagerAddress" | "rpcUrlEnvVar" | "wrappedNativeAddress" | "nativePriceTokenAddress" | "coreTokens" | "usdStablecoins" | "aero">
  & { wrappedNativeAddress?: string; nativePriceTokenAddress?: string; coreTokens?: Record<string, string>; aero: Omit<AeroChainContracts, "role" | "leafVoter" | "metarouter" | "positionManagers" | "metaquoter"> & { extraPositionManagers?: string[]; metaquoter?: string } }): SupportedChain {
  const { extraPositionManagers = [], ...aero } = input.aero;
  return {
    ...input,
    aerodromePositionManagerAddress: null,
    rpcUrlEnvVar: null,
    wrappedNativeAddress: input.wrappedNativeAddress ?? null,
    nativePriceTokenAddress: input.nativePriceTokenAddress ?? null,
    coreTokens: input.coreTokens ?? {},
    usdStablecoins: {},
    aero: { ...aero, role: "leaf", leafVoter: AERO_LEAF_VOTER, metarouter: AERO_METAROUTER, positionManagers: [AERO_POSITION_MANAGER, ...extraPositionManagers], metaquoter: aero.metaquoter ?? null },
  };
}

export const SUPPORTED_CHAINS: Record<SupportedChainKey, SupportedChain> = {
  base: {
    key: "base",
    chainId: SUPPORTED_CHAIN_ID,
    name: "Base",
    network: "base",
    explorerBaseUrl: "https://basescan.org",
    alchemyNetwork: "base-mainnet",
    alchemyPricesSupported: true,
    rpcUrlEnvVar: "ALCHEMY_BASE_RPC_URL",
    hypersyncUrl: "https://base.hypersync.xyz",
    aerodromePositionManagerAddress: "0x827922686190790b37229fd06084350e74485b72",
    nativeSymbol: "ETH",
    wrappedNativeAddress: "0x4200000000000000000000000000000000000006",
    nativePriceTokenAddress: "0x4200000000000000000000000000000000000006",
    coreTokens: {
      "0x4200000000000000000000000000000000000006": "WETH",
      "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913": "USDC",
      "0xcbb7c0000ab88b473b1f5afd9ef808440eed33bf": "cbBTC",
      "0x60a3e35cc302bfa44cb288bc5a4f316fdb1adb42": "EURC",
      "0x940181a94a35a4569e4529a3cdfb74e38fd98631": "AERO",
      "0x3f5bf3edac59d650d8fdf9657a71f2f904a3a4ee": "AERO",
    },
    usdStablecoins: {
      "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913": "USDC",
      "0xfde4c96c8593536e31f229ea8f37b2ada2699bb2": "USDT",
      "0x50c5725949a6f0c72e6c4a641f24049a917db0cb": "DAI",
    },
    aero: {
      role: "root",
      factoryRegistry: "0x7b2a2c12dc5ea2a31455952a05031c3e4bb28f3e",
      factoryRegistryFirstBlock: 52688310,
      clFactory: "0x9cb220581b91b0c83223012fe69688b92ad07a76",
      leafVoter: AERO_LEAF_VOTER,
      positionManagers: [AERO_POSITION_MANAGER],
      metarouter: AERO_METAROUTER,
      receiptToken: "0x6cdda0e730744dc6ff67654b35350adad05ecee7",
      // cl-base.json "metaquoter"; `factoryRegistry()` read on chain 2026-12-11 (fase 8, F8-T1).
      metaquoter: "0x1ddfec5058180c207f55bb77d95acdd0d8227868",
    },
    hyperlane: {
      domain: 8453,
      mailbox: "0xea87ae93fa0019a82a727bfd3ebd1cfca8f64f1d",
      icaRouter: "0x0ca10c09cad7afe01619a4a9acdf6481938258c4",
      icaBytecodeHash: "0x4cec99b23be6dc808d76ded6ae3e1c9a92832036589269941980427c789d90c1",
    },
  },
  optimism: leafChain({
    wrappedNativeAddress: "0x4200000000000000000000000000000000000006",
    nativePriceTokenAddress: "0x4200000000000000000000000000000000000006",
    key: "optimism",
    chainId: 10,
    name: "OP Mainnet",
    network: "optimism",
    explorerBaseUrl: "https://optimistic.etherscan.io",
    alchemyNetwork: "opt-mainnet",
    alchemyPricesSupported: true,
    hypersyncUrl: "https://optimism.hypersync.xyz",
    nativeSymbol: "ETH",
    aero: {
      factoryRegistry: "0xb6f9705a631cc1c0e8570ffde48882c95e2df408",
      factoryRegistryFirstBlock: 158285166,
      clFactory: "0xfeab42d90055db3a0616249f76b6002d72266778",
      receiptToken: "0xbdeaea5205d16f34cb40038052d91235d87b4c54",
    },
    hyperlane: {
      domain: 10,
      mailbox: "0xd4c1905bb1d26bc93dac913e13cacc278cdcc80d",
      icaRouter: "0x735df1b783d3ac4b103c3bdc82ed08ccbb6968a9",
      icaBytecodeHash: "0xfeb3baf6ce7f32081ea410eeb05c944fedbe05fcf1315d9e20e1aaee7fd4e4ca",
    },
  }),
  ethereum: leafChain({
    wrappedNativeAddress: "0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2",
    nativePriceTokenAddress: "0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2",
    key: "ethereum",
    chainId: 1,
    name: "Ethereum",
    network: "ethereum",
    explorerBaseUrl: "https://etherscan.io",
    alchemyNetwork: "eth-mainnet",
    alchemyPricesSupported: true,
    hypersyncUrl: "https://eth.hypersync.xyz",
    nativeSymbol: "ETH",
    // Circle, developers.circle.com/stablecoins/usdc-contract-addresses; `symbol()` read 2026-12-11.
    coreTokens: { "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48": "USDC" },
    aero: {
      factoryRegistry: "0xdd1705e23762f4d6e44d8c31bd8ea80c54612239",
      factoryRegistryFirstBlock: 26206275,
      clFactory: "0xf4fd2e6c5b60c5b365cd1b96dd6245e6d60414c2",
      receiptToken: "0x9e148c5716b5aadcfd3b71ceae9ee7a9e22c29e2",
    },
    hyperlane: {
      domain: 1,
      mailbox: "0xc005dc82818d67af737725bd4bf75435d065d239",
      icaRouter: "0xd61f078592ced81449a7405d837ff1b963b830ea",
      icaBytecodeHash: "0x98ef9d01f1bb8332a4cfea5ceb71bad58f0ee432741d392561bff59b3220da64",
    },
  }),
  arbitrum: leafChain({
    nativePriceTokenAddress: "0x82af49447d8a07e3bd95bd0d56f35241523fbab1",
    key: "arbitrum",
    chainId: 42161,
    name: "Arbitrum",
    network: "arbitrum",
    explorerBaseUrl: "https://arbiscan.io",
    alchemyNetwork: "arb-mainnet",
    alchemyPricesSupported: true,
    hypersyncUrl: "https://arbitrum.hypersync.xyz",
    nativeSymbol: "ETH",
    aero: {
      factoryRegistry: "0x9e635b2c689fc52201df7ef1c9fa607c2f58f666",
      factoryRegistryFirstBlock: 515435147,
      clFactory: "0x88a60ee77392577c355c0acb2a8d476d5a4ec03a",
      receiptToken: "0x436a085b2751cb87db270ffa66f8d698f87bec82",
    },
    hyperlane: {
      domain: 42161,
      mailbox: "0x979ca5202784112f4738403dbec5d0f3b9daabb9",
      icaRouter: "0xa0f62e4a4597471aa6fac829aca3c468ea751c3c",
      icaBytecodeHash: "0xffd4ad5f04a06abe258f54f38642e0919c11a6c06d8582009b6b207457dade61",
    },
  }),
  ink: leafChain({
    wrappedNativeAddress: "0x4200000000000000000000000000000000000006",
    key: "ink",
    chainId: 57073,
    name: "Ink",
    network: "ink",
    explorerBaseUrl: "https://explorer.inkonchain.com",
    alchemyNetwork: "ink-mainnet",
    alchemyPricesSupported: false,
    hypersyncUrl: "https://ink.hypersync.xyz",
    nativeSymbol: "ETH",
    aero: {
      factoryRegistry: "0xdd1705e23762f4d6e44d8c31bd8ea80c54612239",
      factoryRegistryFirstBlock: 58673478,
      clFactory: "0x7660bf2adefc687c22906112ca323d60a00358cf",
      receiptToken: "0x9e148c5716b5aadcfd3b71ceae9ee7a9e22c29e2",
    },
    hyperlane: {
      domain: 57073,
      mailbox: "0x7f50c5776722630a0024fae05fde8b47571d7b39",
      icaRouter: "0x94d70cfb363473e719fde7b36f2184717aa8ecab",
      icaBytecodeHash: "0x9e83b08237e6854427fd3422e9e8a992aa528a4d12767b7ffa16c501ae769a30",
    },
  }),
  robinhood: leafChain({
    key: "robinhood",
    chainId: 4663,
    name: "Robinhood Chain",
    network: "robinhood",
    explorerBaseUrl: "https://robin.etherscan.io",
    alchemyNetwork: "robinhood-mainnet",
    alchemyPricesSupported: true,
    hypersyncUrl: "https://robinhood.hypersync.xyz",
    nativeSymbol: "ETH",
    aero: {
      factoryRegistry: "0xdd1705e23762f4d6e44d8c31bd8ea80c54612239",
      factoryRegistryFirstBlock: 90246303,
      clFactory: "0xc63d7338c178e805c544b8f897066bd3bbcbe136",
      receiptToken: "0x9e148c5716b5aadcfd3b71ceae9ee7a9e22c29e2",
    },
    hyperlane: {
      domain: 4663,
      mailbox: "0x3a867fcffec2b790970eebdc9023e75b0a172aa7",
      icaRouter: "0x7b05be6a434dc89d265101ef2b645a4ed4b98710",
      icaBytecodeHash: "0x67408ce864a9b5aa56002f8239a9e071097bf0de9626c5173f4b246de76b1c20",
    },
  }),
  arc: leafChain({
    key: "arc",
    chainId: 5042,
    name: "Arc",
    network: "arc",
    explorerBaseUrl: "https://explorer.arc.io",
    alchemyNetwork: "arc-mainnet",
    alchemyPricesSupported: true,
    hypersyncUrl: "https://arc.hypersync.xyz",
    nativeSymbol: "USDC",
    aero: {
      factoryRegistry: "0xce44907dc45d3bfa3f5f6035b0e6e8b22d780a42",
      factoryRegistryFirstBlock: 20964868,
      clFactory: "0x7f83235643181e440433400a027618cd50879751",
      receiptToken: "0x20077cc0d5e385a0fe9c91bbc7dc744f51559307",
      // "Aero Lite" position manager (metadex-slipstream-public cllitelaunch-arc.json).
      extraPositionManagers: ["0xc84bb45d43cd25d02b83b4c085eaa4e08da8f473"],
    },
    hyperlane: {
      domain: 5042,
      mailbox: "0x7f50c5776722630a0024fae05fde8b47571d7b39",
      icaRouter: "0x68ee6a50ea37175f39dac5d85f897cd0ff476929",
      icaBytecodeHash: "0x01ec625639c11f780a240fa27e15a76ba0354baf7aa56d2beb18a9936c15aeb6",
    },
  }),
  elysium: leafChain({
    key: "elysium",
    chainId: 99901,
    name: "Elysium",
    network: "elysium",
    explorerBaseUrl: "https://elysium.kinetiq.xyz/explorer",
    alchemyNetwork: "elysium-mainnet",
    alchemyPricesSupported: true,
    hypersyncUrl: "https://elysium.hypersync.xyz",
    nativeSymbol: "HYPE",
    aero: {
      factoryRegistry: "0xdd1705e23762f4d6e44d8c31bd8ea80c54612239",
      factoryRegistryFirstBlock: 1944910,
      clFactory: "0xefd7a089d3057f05189b05f74ffcf30610c42891",
      receiptToken: "0x9e148c5716b5aadcfd3b71ceae9ee7a9e22c29e2",
    },
    hyperlane: {
      domain: 99901,
      mailbox: "0x7f50c5776722630a0024fae05fde8b47571d7b39",
      icaRouter: "0x632b4f32d65f7b25b37a27c57dd510f8e4a58bf9",
      icaBytecodeHash: "0xd6ed40c76bb4be17c760803e5db725d3bf349e348a962829102e9c2f8e5f4509",
    },
  }),
};

/** Every supported chain, Base first. */
export function listSupportedChains(): SupportedChain[] {
  return Object.values(SUPPORTED_CHAINS);
}

/** The chain whose Hyperlane domain is `domain`; Aero chains use their chainId as domain. */
export function getChainByHyperlaneDomain(domain: number): SupportedChain | undefined {
  return listSupportedChains().find((chain) => chain.hyperlane.domain === domain);
}

/** The token priced for the chain's native coin; null when it cannot be priced (no verified token or no prices). */
export function nativePriceToken(chainId: number): string | null {
  const chain = getSupportedChain(chainId);
  return chain?.alchemyPricesSupported ? chain.nativePriceTokenAddress : null;
}

export function getSupportedChain(chainId: number): SupportedChain | undefined {
  return Object.values(SUPPORTED_CHAINS).find((chain) => chain.chainId === chainId);
}

export function assertSupportedChain(chainId: number): SupportedChain {
  const chain = getSupportedChain(chainId);
  if (!chain) {
    throw new Error(`UNSUPPORTED_CHAIN:${chainId}`);
  }

  return chain;
}


export function getAlchemyNetwork(chainId: number): string {
  return assertSupportedChain(chainId).alchemyNetwork;
}

export function getExplorerBaseUrl(chainId: number): string {
  return assertSupportedChain(chainId).explorerBaseUrl;
}

export function getExplorerTxUrl(chainId: number, txHash: string): string {
  return `${getExplorerBaseUrl(chainId)}/tx/${txHash}`;
}

export function getExplorerTokenUrl(chainId: number, tokenAddress: string, tokenId?: string | null): string {
  const suffix = tokenId ? `?a=${tokenId}` : "";
  return `${getExplorerBaseUrl(chainId)}/token/${tokenAddress}${suffix}`;
}

/** True when the address is in the chain's core-asset bootstrap; unsupported chains have none. */
export function isCoreChainToken(chainId: number, tokenAddress: string | null | undefined): boolean {
  const address = tokenAddress?.toLowerCase();
  return Boolean(address && getSupportedChain(chainId)?.coreTokens[address]);
}

/** The chain's USD stablecoin addresses (lowercase); null when none is configured for it. */
export function usdStablecoinAddresses(chainId: number): ReadonlySet<string> | null {
  const addresses = Object.keys(getSupportedChain(chainId)?.usdStablecoins ?? {});
  return addresses.length > 0 ? new Set(addresses) : null;
}

export function isUsdStablecoin(chainId: number, tokenAddress: string | null | undefined): boolean {
  const address = tokenAddress?.toLowerCase();
  return Boolean(address && getSupportedChain(chainId)?.usdStablecoins[address]);
}
