import { parseAbi } from "viem";

// Slipstream (Uniswap V3 fork) ABIs. Verified for the legacy Aerodrome family;
// Aero (new) gauges are unverified until F2-T0, so reads degrade per call.
export const npmAbi = parseAbi([
  "function balanceOf(address) view returns (uint256)",
  "function tokenOfOwnerByIndex(address,uint256) view returns (uint256)",
  "function factory() view returns (address)",
  "function positions(uint256) view returns (uint96 nonce,address operator,address token0,address token1,int24 tickSpacing,int24 tickLower,int24 tickUpper,uint128 liquidity,uint256 feeGrowthInside0LastX128,uint256 feeGrowthInside1LastX128,uint128 tokensOwed0,uint128 tokensOwed1)",
]);
export const clFactoryAbi = parseAbi([
  "function getPool(address,address,int24) view returns (address)",
  "function allPoolsLength() view returns (uint256)",
  "function allPools(uint256) view returns (address)",
]);
export const poolGaugeAbi = parseAbi(["function gauge() view returns (address)"]);
export const clPoolAbi = parseAbi([
  "function slot0() view returns (uint160 sqrtPriceX96,int24 tick,uint16 observationIndex,uint16 observationCardinality,uint16 observationCardinalityNext,bool unlocked)",
  "function feeGrowthGlobal0X128() view returns (uint256)",
  "function feeGrowthGlobal1X128() view returns (uint256)",
  "function ticks(int24) view returns (uint128 liquidityGross,int128 liquidityNet,int128 stakedLiquidityNet,uint256 feeGrowthOutside0X128,uint256 feeGrowthOutside1X128,uint256 rewardGrowthOutsideX128,int56 tickCumulativeOutside,uint160 secondsPerLiquidityOutsideX128,uint32 secondsOutside,bool initialized)",
]);
export const voterAbi = parseAbi([
  "function length() view returns (uint256)",
  "function pools(uint256) view returns (address)",
  "function gauges(address) view returns (address)",
]);
export const clGaugeAbi = parseAbi([
  "function rewardToken() view returns (address)",
  "function nft() view returns (address)",
  "function stakedValues(address) view returns (uint256[])",
  "function earned(address,uint256) view returns (uint256)",
  // Aero (new) gauges only expose the wallet-level form (verified on Base, 2026-12-06).
  "function earned(address) view returns (uint256)",
]);
export const erc20Abi = parseAbi(["function balanceOf(address) view returns (uint256)", "function decimals() view returns (uint8)"]);
/** Aerodrome (legacy) VotingEscrow. */
export const veAbi = parseAbi([
  "function balanceOf(address) view returns (uint256)",
  "function tokenOfOwnerByIndex(address,uint256) view returns (uint256)",
  "function locked(uint256) view returns (int128 amount,uint256 end,bool isPermanent)",
  "function balanceOfNFT(uint256) view returns (uint256)",
  "function escrowType(uint256) view returns (uint8)",
]);

/** Aero sAERO VotingEscrow (verified source): no `locked`/`escrowType`; a stake is read with `staked`. */
export const stakedVeAbi = parseAbi([
  "function balanceOf(address) view returns (uint256)",
  "function tokenOfOwnerByIndex(address,uint256) view returns (uint256)",
  "function staked(uint256) view returns (uint128 amount,uint48 end,bool isPermanent)",
  "function balanceOfNFT(uint256) view returns (uint256)",
  // The sAERO id this one delegates its voting power to.
  "function delegates(uint256) view returns (uint256)",
]);

/** Autopilot Relays pool sAERO stakes; holders own a principal token (PT) share of the backing. */
export const relayFactoryAbi = parseAbi([
  "function allRelaysLength() view returns (uint256)",
  "function allRelays(uint256,uint256) view returns (address[])",
]);

export const relayAbi = parseAbi([
  "function principalToken() view returns (address)",
  "function totalBacking() view returns (uint256)",
  "function rewardTokens() view returns (address[])",
  "function claimable(address,address) view returns (uint256)",
  "function relayConfig() view returns ((uint256 tokenId, uint256 minDeposit, uint256 keeperWindow, uint256 entrypointTimelock, uint48 lockWeeks, uint48 evacuationWindow, string name, string symbol))",
]);

export const shareTokenAbi = parseAbi([
  "function balanceOf(address) view returns (uint256)",
  "function totalSupply() view returns (uint256)",
]);

/** Aerodrome Voter: per-NFT votes (verified source). */
export const veVoterAbi = parseAbi([
  "function lastVoted(uint256) view returns (uint256)",
  "function poolVote(uint256,uint256) view returns (address)",
  "function votes(uint256,address) view returns (uint256)",
]);

/** Aero LeafVoter of one chain: AERO allocated per gauge (verified source). */
export const leafVoterAbi = parseAbi([
  "function allocatedGauges(uint256) view returns (address[])",
  "function allocations(uint256,address) view returns (uint128)",
]);

/** Aero root Voter: AERO allocated per chain (verified source). */
export const rootVoterAbi = parseAbi([
  "function allocationChainIds(uint256) view returns (uint256[])",
  "function allocationChainAmounts(uint256,uint256) view returns (uint128)",
]);
