/**
 * Metarouter command table (Base 8453, 0x0fEf9e88A7b76BCDBF451780C6774FE32965Ee98).
 *
 * Command ids and input tuples come from the Sourcify-verified contract. They
 * are interface facts; the licence-restricted source itself is not copied.
 * Names are the contract's own constant names.
 */
import type { AbiParameter } from "viem";

export const METAROUTER_CHAIN_ID = 8453;
export const METAROUTER_ADDRESS = "0x0fef9e88a7b76bcdbf451780c6774fe32965ee98";

/** High bit of a command byte: a revert of that command does not revert the batch. */
export const FLAG_ALLOW_REVERT = 0x80;
export const COMMAND_TYPE_MASK = 0x7f;

export type MetarouterOperationClass =
  | "swap"
  | "payment"
  | "assertion"
  | "sub_plan"
  | "v2_liquidity"
  | "cl_position"
  | "gauge_stake"
  | "claim"
  | "crosschain"
  | "stake"
  | "relay";

export type MetarouterCommand = {
  name: string;
  operationClass: MetarouterOperationClass;
  inputs: readonly AbiParameter[];
};

const param = (type: string, name: string): AbiParameter => ({ type, name });
const tuple = (name: string, components: AbiParameter[]): AbiParameter => ({ type: "tuple", name, components });

const address = (name: string) => param("address", name);
const bool = (name: string) => param("bool", name);
const uint = (name: string, bits = 256) => param(`uint${bits}`, name);
const int24 = (name: string) => param("int24", name);

/** `mode` 0 is an exact amount, 1 is a share in pips. */
const spend = (name: string) => tuple(name, [uint("mode", 8), uint("value")]);
const icaConfig = tuple("icaConfig", [address("router"), address("ism")]);

const swapExactIn = [
  tuple("params", [
    param("address[]", "pools"),
    address("tokenIn"),
    spend("amountIn"),
    bool("payerIsUser"),
    uint("minAmountOut"),
    address("recipient"),
  ]),
];

const swapExactOut = [
  tuple("params", [
    param("address[]", "pools"),
    address("tokenIn"),
    uint("amountOut"),
    bool("payerIsUser"),
    uint("maxAmountIn"),
    address("recipient"),
  ]),
];

const command = (
  name: string,
  operationClass: MetarouterOperationClass,
  inputs: readonly AbiParameter[],
): MetarouterCommand => ({ name, operationClass, inputs });

export const METAROUTER_COMMANDS: Readonly<Record<number, MetarouterCommand>> = {
  0x00: command("CL_SWAP_EXACT_IN", "swap", swapExactIn),
  0x01: command("CL_SWAP_EXACT_OUT", "swap", swapExactOut),
  0x04: command("SWEEP", "payment", [address("token"), address("recipient"), uint("minAmount")]),
  0x05: command("TRANSFER", "payment", [address("token"), address("recipient"), spend("spend")]),
  0x08: command("V2_SWAP_EXACT_IN", "swap", swapExactIn),
  0x09: command("V2_SWAP_EXACT_OUT", "swap", swapExactOut),
  0x0b: command("WRAP_ETH", "payment", [spend("spend")]),
  0x0c: command("UNWRAP_WETH", "payment", [address("recipient"), spend("spend")]),
  0x0e: command("BALANCE_CHECK", "assertion", [address("asset"), address("owner"), uint("minBalance")]),
  0x0f: command("FUND_ERC20", "payment", [address("token"), spend("spend")]),
  0x12: command("BRIDGE_TOKEN", "crosschain", [
    tuple("params", [
      address("token"),
      address("bridge"),
      spend("spend"),
      uint("messageFee"),
      spend("maxFee"),
      uint("domain", 32),
      address("recipient"),
      icaConfig,
      param("bytes32", "targetRouter"),
    ]),
  ]),
  0x13: command("EXECUTE_CROSS_CHAIN", "crosschain", [
    tuple("params", [
      uint("domain", 32),
      param("bytes32", "commitment"),
      uint("messageFee"),
      uint("tokenFee"),
      address("hook"),
      param("bytes", "hookMetadata"),
      icaConfig,
    ]),
  ]),
  0x14: command("REDEEM", "crosschain", [
    tuple("params", [
      spend("spend"),
      bool("payerIsUser"),
      address("recipient"),
      uint("gasLimit"),
      address("refundRecipient"),
      uint("messageFee"),
    ]),
  ]),
  0x21: command("EXECUTE_SUB_PLAN", "sub_plan", [param("bytes", "commands"), param("bytes[]", "inputs")]),
  0x22: command("ADD_LIQUIDITY", "v2_liquidity", [
    tuple("params", [
      address("factory"),
      address("tokenA"),
      address("tokenB"),
      bool("createPool"),
      spend("spendA"),
      spend("spendB"),
      bool("payerAIsUser"),
      bool("payerBIsUser"),
      uint("amountAMin"),
      uint("amountBMin"),
      address("recipient"),
      uint("liquidityMin"),
    ]),
  ]),
  0x23: command("REMOVE_LIQUIDITY", "v2_liquidity", [
    tuple("params", [
      address("pool"),
      spend("lpSpend"),
      bool("payerIsUser"),
      uint("amount0Min"),
      uint("amount1Min"),
      address("recipient"),
    ]),
  ]),
  0x24: command("MINT_CL_POSITION", "cl_position", [
    tuple("params", [
      address("factory"),
      address("token0"),
      address("token1"),
      int24("tickSpacing"),
      int24("tickLower"),
      int24("tickUpper"),
      spend("spend0"),
      spend("spend1"),
      bool("payerIsUser0"),
      bool("payerIsUser1"),
      uint("amount0Min"),
      uint("amount1Min"),
      address("recipient"),
      uint("sqrtPriceX96", 160),
      uint("deadline"),
    ]),
  ]),
  0x25: command("INCREASE_CL_LIQUIDITY", "cl_position", [
    tuple("params", [
      address("factory"),
      uint("tokenId"),
      spend("spend0"),
      spend("spend1"),
      bool("payerIsUser0"),
      bool("payerIsUser1"),
      uint("amount0Min"),
      uint("amount1Min"),
      uint("deadline"),
    ]),
  ]),
  0x26: command("DECREASE_CL_LIQUIDITY", "cl_position", [
    address("factory"),
    tuple("params", [
      uint("tokenId"),
      uint("liquidity", 128),
      uint("amount0Min"),
      uint("amount1Min"),
      uint("deadline"),
    ]),
    bool("decreaseAllLiquidity"),
  ]),
  0x27: command("COLLECT_CL_FEES", "cl_position", [
    address("factory"),
    tuple("params", [uint("tokenId"), address("recipient"), uint("amount0Max", 128), uint("amount1Max", 128)]),
  ]),
  0x28: command("BURN_CL_POSITION", "cl_position", [address("factory"), uint("tokenId")]),
  // `payload` depends on the gauge type (CL token id or V2 amount), which the
  // calldata does not state, so it stays raw.
  0x29: command("STAKE_GAUGE", "gauge_stake", [address("gauge"), param("bytes", "payload")]),
  0x2a: command("UNSTAKE_GAUGE", "gauge_stake", [address("gauge"), param("bytes", "payload"), bool("allowPenalty")]),
  0x2d: command("CLAIM_GAUGE_REWARDS", "claim", [
    address("gauge"),
    address("recipient"),
    param("uint256[]", "tokenIds"),
    bool("allowPenalty"),
  ]),
  0x2f: command("CLAIM_V2_POOL_FEES", "claim", [address("pool"), address("recipient"), bool("claimRouterFees")]),
  0x30: command("CREATE_STAKE", "stake", [
    spend("spend"),
    bool("payerIsUser"),
    uint("stakingWeeks", 48),
    bool("isPermanent"),
    address("recipient"),
  ]),
  0x32: command("DEPOSIT_RELAY", "relay", [uint("tokenId"), uint("amount"), address("relay"), address("recipient")]),
  0x34: command("TRANSFER_NFT", "payment", [address("collection"), uint("tokenId"), address("recipient")]),
};
