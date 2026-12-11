/** Rebalance API payloads as they travel: big numbers are decimal strings (fase 8). */

export type RebalanceTokenDto = { address: string; symbol: string; decimals: number; walletBalance: string; allowanceToRouter: string };

export type RebalanceStateDto = {
  chainId: number;
  block: string;
  walletAddress: string;
  position: { tokenId: string; staked: boolean; liquidity: string; tickLower: number; tickUpper: number; tokensOwed0: string; tokensOwed1: string; positionApproved: boolean };
  pool: { address: string; token0: RebalanceTokenDto; token1: RebalanceTokenDto; tickSpacing: number; feePips: number; sqrtPriceX96: string; tick: number; liquidity: string };
  gauge: { address: string; routerApproved: boolean; claimApproved: boolean; pendingEmissions: string | null; penalty: { active: boolean; blocksLeft: string } } | null;
};

export type RebalanceContextDto = {
  status: "ok";
  state: RebalanceStateDto;
  liquidity: Array<{ tickLower: number; tickUpper: number; liquidity: string }> | null;
  priceHistory: Array<{ timestamp: string; price: number }>;
};

export type RebalancePlanRequestBody = {
  chainId: number;
  walletAddress: string;
  tokenId: string;
  tickLower: number;
  tickUpper: number;
  slippageBps: number;
  maxImpactBps: number;
  funds: Array<{ token: string; amount: string }>;
  expectedSqrtPriceX96?: string;
};

export type SignableTxDto = { to: string; data: `0x${string}`; value: string };
export type PlanPermissionDto = SignableTxDto & { kind: "approve_token" | "approve_position" | "approve_gauge"; token?: string; amount?: string };
export type PlanBlocker = "PENALTY_ACTIVE" | "IMPACT_TOO_HIGH" | "PRICE_MOVED" | "NO_PRICE_PROTECTION" | "SIMULATION_FAILED";

export type RebalancePlanDto = {
  status: "ready";
  chainId: number;
  tokenId: string;
  block: string;
  deadline: string;
  sqrtPriceX96: string;
  tick: number;
  pool: RebalanceStateDto["pool"];
  currentRange: { tickLower: number; tickUpper: number };
  newRange: { tickLower: number; tickUpper: number };
  slippageBps: number;
  exit: { amount0: string; amount1: string; owed0: string; owed1: string; owedToWallet: boolean; amount0Min: string; amount1Min: string; pendingEmissions: string | null; emissionsTo: "wallet" | "router" | null; staked: boolean; penalty: { active: boolean; blocksLeft: string } };
  funds: Array<{ token: string; amount: string }>;
  swap: { tokenIn: string; tokenOut: string; sharePips: string; amountIn: string; quotedOut: string; minAmountOut: string; impactBps: number; ticksCrossed: number } | null;
  newPosition: { amount0: string; amount1: string; amount0Min: string; amount1Min: string; liquidity: string; staked: boolean; gauge: string | null };
  leftovers: { amount0: string; amount1: string };
  permissions: PlanPermissionDto[];
  execute: SignableTxDto;
  simulation: { status: "ok" } | { status: "failed"; reason: string };
  blockers: PlanBlocker[];
};
