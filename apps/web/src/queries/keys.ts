type BaseParams = {
  chainId: number;
  walletAddress?: string;
};

type OverviewParams = BaseParams & {
  range: string;
};

type PoolsParams = BaseParams & {
  filters?: Record<string, unknown>;
};

type StrategiesParams = BaseParams & {
  filters?: Record<string, unknown>;
};

type RewardsParams = BaseParams & {
  filters?: Record<string, unknown>;
};

type ActivityParams = BaseParams & {
  filters?: Record<string, unknown>;
};

type GovernanceParams = BaseParams & {
  filters?: Record<string, unknown>;
};

export const queryKeys = {
  overview: ({ chainId, walletAddress, range }: OverviewParams) =>
    ["overview", chainId, walletAddress ?? "", range] as const,
  overviewShell: ({ chainId, walletAddress, range }: OverviewParams) =>
    ["overview-shell", chainId, walletAddress ?? "", range] as const,
  overviewActivity: ({ chainId, walletAddress, range }: OverviewParams) =>
    ["overview-activity", chainId, walletAddress ?? "", range] as const,
  overviewChart: ({ chainId, walletAddress, range }: OverviewParams) =>
    ["overview-chart", chainId, walletAddress ?? "", range] as const,
  /** Every supported chain at once: each item of the response carries its own chainId. */
  walletChains: ({ walletAddress }: { walletAddress?: string }) => ["wallet-chains", walletAddress ?? ""] as const,
  overviewProtocolPositions: ({ chainId, walletAddress, range }: OverviewParams) =>
    ["overview-protocol-positions", chainId, walletAddress ?? "", range] as const,
  overviewBalanceCheck: ({ chainId, walletAddress }: BaseParams) =>
    ["overview-balance-check", chainId, walletAddress ?? ""] as const,
  overviewAeroBreakEven: ({ chainId, walletAddress }: BaseParams) =>
    ["overview-aero-break-even", chainId, walletAddress ?? ""] as const,
  /** Wallet result in underlying assets (spec 022); the range changes every figure but the quantities. */
  overviewWalletResult: ({ chainId, walletAddress, range }: OverviewParams) =>
    ["overview-wallet-result", chainId, walletAddress ?? "", range] as const,
  overviewScope: ({ chainId, walletAddress }: BaseParams) =>
    [
      ["overview", chainId, walletAddress ?? ""] as const,
      ["overview-shell", chainId, walletAddress ?? ""] as const,
      ["overview-activity", chainId, walletAddress ?? ""] as const,
      ["overview-chart", chainId, walletAddress ?? ""] as const,
      ["overview-protocol-positions", chainId, walletAddress ?? ""] as const,
      ["overview-balance-check", chainId, walletAddress ?? ""] as const,
      ["overview-aero-break-even", chainId, walletAddress ?? ""] as const,
      ["overview-wallet-result", chainId, walletAddress ?? ""] as const,
      ["rebalance-decision", chainId, walletAddress ?? ""] as const,
      // Positions (spec 019) and the kind-specific detail sections it shows.
      ["positions", chainId, walletAddress ?? ""] as const,
      ["position", chainId, walletAddress ?? ""] as const,
      ["deposit", chainId] as const,
      ["strategy", chainId] as const,
      // Every chain at once: refreshed with the overview of any selected chain.
      ["wallet-chains", walletAddress ?? ""] as const,
    ],
  /** One position's rebalance context; the token id only means something with its chain. */
  rebalanceContext: ({ chainId, walletAddress, tokenId }: BaseParams & { tokenId: string }) =>
    ["rebalance-context", chainId, walletAddress ?? "", tokenId] as const,
  /** One deposit's out-of-range decision panel (spec 020); identities carry the chain. */
  rebalanceDecision: ({ chainId, walletAddress, depositId, widenPct }: BaseParams & { depositId: string; widenPct: number }) =>
    ["rebalance-decision", chainId, walletAddress ?? "", depositId, widenPct] as const,
  rebalanceDecisionBadges: ({ chainId, walletAddress }: BaseParams) =>
    ["rebalance-decision", chainId, walletAddress ?? "", "badges"] as const,
  analysisStatus: ({ chainId, walletAddress }: BaseParams) =>
    ["analysis-status", chainId, walletAddress ?? ""] as const,
  pools: ({ chainId, walletAddress, filters }: PoolsParams) =>
    ["pools", chainId, walletAddress ?? "", JSON.stringify(filters ?? {})] as const,
  poolDetail: (chainId: number, poolId: string, range = "90d") =>
    ["pool", chainId, poolId, range] as const,
  /** The merged Positions list (spec 019); filters exclude the selection. */
  positions: ({ chainId, walletAddress, filters }: BaseParams & { filters?: Record<string, unknown> }) =>
    ["positions", chainId, walletAddress ?? "", JSON.stringify(filters ?? {})] as const,
  positionDetail: ({ chainId, walletAddress, positionKey }: BaseParams & { positionKey: string }) =>
    ["position", chainId, walletAddress ?? "", positionKey] as const,
  deposits: ({ chainId, walletAddress, filters }: BaseParams & { filters?: Record<string, unknown> }) =>
    ["deposits", chainId, walletAddress ?? "", JSON.stringify(filters ?? {})] as const,
  depositDetail: (chainId: number, depositId: string) =>
    ["deposit", chainId, depositId] as const,
  strategies: ({ chainId, walletAddress, filters }: StrategiesParams) =>
    ["strategies", chainId, walletAddress ?? "", JSON.stringify(filters ?? {})] as const,
  strategyDetail: (chainId: number, strategyId: string) =>
    ["strategy", chainId, strategyId] as const,
  rewards: ({ chainId, walletAddress, filters }: RewardsParams) =>
    ["rewards", chainId, walletAddress ?? "", JSON.stringify(filters ?? {})] as const,
  governance: ({ chainId, walletAddress, filters }: GovernanceParams) =>
    ["governance", chainId, walletAddress ?? "", JSON.stringify(filters ?? {})] as const,
  activity: ({ chainId, walletAddress, filters }: ActivityParams) =>
    ["activity", chainId, walletAddress ?? "", JSON.stringify(filters ?? {})] as const,
  settings: ({ chainId, walletAddress }: BaseParams) =>
    ["settings", chainId, walletAddress ?? ""] as const,
};
