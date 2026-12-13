/**
 * Read surfaces the rebalance flow uses. Interface facts only, from the verified sources named in
 * docs/aero-migration/fases/fase-8-rebalanceo.md (F8-T1): Slipstream position manager and pool, the Aero CL gauge
 * and gauge factory (metadex-slipstream-public), and the Slipstream Metaquoter.
 */
import { parseAbi } from "viem";

export const rebalanceNpmAbi = parseAbi([
  "function positions(uint256) view returns (uint96 nonce,address operator,address token0,address token1,int24 tickSpacing,int24 tickLower,int24 tickUpper,uint128 liquidity,uint256 feeGrowthInside0LastX128,uint256 feeGrowthInside1LastX128,uint128 tokensOwed0,uint128 tokensOwed1)",
  "function ownerOf(uint256) view returns (address)",
  "function getApproved(uint256) view returns (address)",
  "function isApprovedForAll(address,address) view returns (bool)",
  "function approve(address,uint256)",
]);

export const rebalanceClFactoryAbi = parseAbi(["function getPool(address,address,int24) view returns (address)"]);

export const rebalancePoolAbi = parseAbi([
  "function slot0() view returns (uint160 sqrtPriceX96,int24 tick,uint16 observationIndex,uint16 observationCardinality,uint16 observationCardinalityNext,bool unlocked)",
  "function liquidity() view returns (uint128)",
  "function fee() view returns (uint24)",
  "function gauge() view returns (address)",
  "function ticks(int24) view returns (uint128 liquidityGross,int128 liquidityNet,int128 stakedLiquidityNet,uint256 feeGrowthOutside0X128,uint256 feeGrowthOutside1X128,uint256 rewardGrowthOutsideX128,int56 tickCumulativeOutside,uint160 secondsPerLiquidityOutsideX128,uint32 secondsOutside,bool initialized)",
]);

export const rebalanceGaugeAbi = parseAbi([
  "function pool() view returns (address)",
  "function nft() view returns (address)",
  "function gaugeFactory() view returns (address)",
  "function stakedContains(address,uint256) view returns (bool)",
  "function depositBlock(uint256) view returns (uint256)",
  "function isApprovedForAll(address,address) view returns (bool)",
  "function approvedForClaim(address,address) view returns (bool)",
  "function earned(address,uint256[]) view returns (uint256)",
  "function setApprovalForAll(address,bool)",
]);

export const rebalanceGaugeFactoryAbi = parseAbi([
  "function effectivePenaltyConfig(address) view returns ((uint256 minStakeBlocks, uint256 penaltyRate))",
]);

export const rebalanceErc20Abi = parseAbi([
  "function symbol() view returns (string)",
  "function decimals() view returns (uint8)",
  "function balanceOf(address) view returns (uint256)",
  "function allowance(address,address) view returns (uint256)",
  "function approve(address,uint256)",
]);

export const metaquoterAbi = parseAbi([
  "function quoteExactInputSingleV3(address pool, address tokenIn, uint256 amountIn, uint160 sqrtPriceLimitX96) returns (uint256 amountOut, uint160 sqrtPriceX96After, uint32 initializedTicksCrossed)",
]);

/** Metarouter and position-manager errors a simulation may revert with (verified `IMetarouter`). */
export const rebalanceErrorAbi = parseAbi([
  "error Expired()",
  "error InsufficientBalance(address _asset)",
  "error InsufficientAmount0()",
  "error InsufficientAmount1()",
  "error InsufficientLiquidityMinted(uint256 _minimum, uint256 _minted)",
  "error InvalidPips(uint256 _pips)",
  "error InvalidRecipient()",
  "error GaugeNotRegistered()",
  "error NftNotInCustody()",
  "error NftNotCleared()",
  "error NotPositionOwner()",
  "error PoolNotRegistered()",
  "error TooLittleReceived(uint256 _minimum, uint256 _received)",
  "error TooMuchRequested()",
]);
