/**
 * SYNTHETIC transaction builders for tests. Nothing here is real chain evidence:
 * calldata follows the verified command table and logs follow the NonfungiblePositionManager
 * ABI and the standard Transfer layout, with invented amounts, pools and wallet.
 * Real Metarouter transactions live in __fixtures__ (see metarouterFixtureTx.ts).
 */
import { encodeAbiParameters, encodeEventTopics, encodeFunctionData, parseAbi, toHex, type Abi, type Hex } from "viem";

import type { AbiRegistryEntry, Address, MoralisDecodedTransaction } from "@/server/analysis/decoded-history";
import { decodeTransactionLogs } from "@/server/history-source/decode-logs";
import { normalizeLog } from "@/server/history-source/normalize";
import { getBundledAbi, withBundledAbis } from "@/server/protocols/aero/bundledAbis";
import { METAROUTER_ADDRESS, METAROUTER_COMMANDS } from "@/server/protocols/aero/metarouterCommands";

export const WALLET = "0x000000000000000000000000000000000000a11e";
export const THIRD_PARTY = "0x000000000000000000000000000000000000dead";
export const POOL = "0x00000000000000000000000000000000000000aa";
export const SWAP_POOL = "0x00000000000000000000000000000000000000ab";
export const TOKEN_A = "0x00000000000000000000000000000000000000c1";
export const TOKEN_B = "0x00000000000000000000000000000000000000c2";
export const GAUGE = "0x14018f5afaeca44bb49d5036267d836723b57c91";
export const NPM = "0x4857db576ee0e45f10525ec59527bfd10beec60b";
export const AERO = "0x3f5bf3edac59d650d8fdf9657a71f2f904a3a4ee";
export const ROUTER = METAROUTER_ADDRESS;
export const SAERO = "0xbf7977e1521e9a3032bf7243ee4712f311f13915";
/** First Relay returned by the Autopilot RelayFactory. */
export const RELAY = "0xf588f86577c472d83e5f84403951aa0b92fc1dd6";
const ZERO = "0x0000000000000000000000000000000000000000";

export const registry = () => withBundledAbis(8453, new Map<Address, AbiRegistryEntry>());

type SyntheticLog = { address: string; topics: Array<string | null>; data: Hex };

const addressTopic = (address: string) => `0x${address.slice(2).padStart(64, "0")}`;
const TRANSFER_TOPIC = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";

export function erc20(token: string, from: string, to: string, amount: bigint): SyntheticLog {
  return { address: token, topics: [TRANSFER_TOPIC, addressTopic(from), addressTopic(to)], data: toHex(amount, { size: 32 }) };
}

export function nft(from: string, to: string, tokenId: bigint): SyntheticLog {
  return { address: NPM, topics: [TRANSFER_TOPIC, addressTopic(from), addressTopic(to), toHex(tokenId, { size: 32 })], data: "0x" };
}
export const nftMint = (to: string, tokenId: bigint) => nft(ZERO, to, tokenId);
export const nftBurn = (from: string, tokenId: bigint) => nft(from, ZERO, tokenId);
export const mintErc20 = (token: string, to: string, amount: bigint) => erc20(token, ZERO, to, amount);
export const burnErc20 = (token: string, from: string, amount: bigint) => erc20(token, from, ZERO, amount);

/** `EmissionsClaimed(address,uint256,address,uint256)` as the unverified CL gauges emit it. */
export function emissionsClaimed(gauge: string, wallet: string, tokenId: bigint, amount: bigint): SyntheticLog {
  return {
    address: gauge,
    topics: [
      "0x7b6bd720815adbeaaaed4fc759e1a535705901f33709fbb33e62ee9a89427bb1",
      addressTopic(wallet),
      toHex(tokenId, { size: 32 }),
      addressTopic(wallet),
    ],
    data: toHex(amount, { size: 32 }),
  };
}

/** MaxiRelay implementation: Relays are clones of it and share its events. */
const RELAY_IMPLEMENTATION = "0x3909f8b833a8beba57cef8c6e713e885b6c359ce";

function abiEvent(address: string, abiAddress: string, eventName: string, args: Record<string, unknown>): SyntheticLog {
  const abi = getBundledAbi(8453, abiAddress)!.abi as Abi;
  const event = abi.find((item) => item.type === "event" && item.name === eventName) as Extract<Abi[number], { type: "event" }>;
  const data = event.inputs.filter((input) => !input.indexed);
  return {
    address,
    topics: encodeEventTopics({ abi, eventName, args: args as never }) as string[],
    data: encodeAbiParameters(data, data.map((input) => args[input.name as string])),
  };
}

export const relayEvent = (
  eventName: "DepositRequested" | "DepositProcessed" | "WithdrawRegistered" | "WithdrawProcessed" | "RewardClaimed",
  args: Record<string, unknown>,
) => abiEvent(RELAY, RELAY_IMPLEMENTATION, eventName, args);

export const stakeRebalance = (
  sources: Array<{ tokenId: bigint; amount: bigint }>,
  destinations: Array<{ tokenId: bigint; amount: bigint; recipient: string }>,
) => abiEvent(SAERO, SAERO, "Rebalance", { sources, destinations });

/** The real AERO/USDC volatile pool of the fixtures. */
export const BASIC_POOL = "0xf634058dc94e6bf8e828e27621320c423bc8b18e";
/** Pools are clones of this verified implementation. */
const POOL_IMPLEMENTATION = "0x0526cf035c1156b5c598b0d3c2445e38af2e8bde";

export const poolClaimed = (account: string, recipient: string, amount0: bigint, amount1: bigint) =>
  abiEvent(BASIC_POOL, POOL_IMPLEMENTATION, "Claim", { caller: account, account, recipient, amount0, amount1 });

export function npmEvent(
  eventName: "IncreaseLiquidity" | "DecreaseLiquidity" | "Collect",
  tokenId: bigint,
  amount0: bigint,
  amount1: bigint,
  /** Named by `Collect` logs; a direct call collects to the wallet instead of the router. */
  recipient: string = ROUTER,
  /** Named by `IncreaseLiquidity` and `DecreaseLiquidity` logs. */
  liquidity = 1n,
): SyntheticLog {
  const abi = getBundledAbi(8453, NPM)!.abi as Abi;
  const event = abi.find((item) => item.type === "event" && item.name === eventName) as Extract<Abi[number], { type: "event" }>;
  const values: Record<string, unknown> = { tokenId, liquidity, recipient, amount0, amount1, tickLower: -10, tickUpper: 10 };
  const data = event.inputs.filter((input) => !input.indexed);
  return {
    address: NPM,
    topics: encodeEventTopics({ abi, eventName, args: { tokenId } as never }) as string[],
    data: encodeAbiParameters(data, data.map((input) => values[input.name as string])),
  };
}

/** Command input from the verified tuple layout; unspecified fields are zero. */
export function commandInput(commandId: number, overrides: Record<string, unknown> = {}): Hex {
  const zero = (param: { type: string; name?: string; components?: readonly never[] }): unknown => {
    if (param.name && param.name in overrides) return overrides[param.name];
    if (param.type === "tuple") return Object.fromEntries((param.components ?? []).map((item: never) => [(item as { name: string }).name, zero(item)]));
    if (param.type.endsWith("[]")) return [];
    if (param.type === "address") return ZERO;
    if (param.type === "bool") return false;
    if (param.type === "bytes") return "0x";
    if (param.type === "bytes32") return toHex(0, { size: 32 });
    return 0n;
  };
  const inputs = METAROUTER_COMMANDS[commandId]!.inputs;
  return encodeAbiParameters(inputs, inputs.map((param) => zero(param as never)));
}

export function buildTx(input: {
  hash?: string;
  to?: string;
  data: Hex;
  logs: SyntheticLog[];
  value?: string;
  from?: string;
}): MoralisDecodedTransaction {
  const hash = input.hash ?? "0xfeed";
  return decodeTransactionLogs({
    hash,
    from_address: input.from ?? WALLET,
    to_address: input.to ?? ROUTER,
    value: input.value ?? "0",
    input: input.data,
    receipt_status: "1",
    block_timestamp: "2026-11-01T00:00:00.000Z",
    block_number: "53000000",
    transaction_index: "0",
    logs: input.logs.map((log, index) => normalizeLog({
      transactionHash: hash,
      logIndex: BigInt(index),
      address: log.address,
      data: log.data,
      topics: log.topics,
    })),
  }, registry());
}

export function executeData(commands: Array<{ byte: number; input?: Hex }>): Hex {
  return encodeFunctionData({
    abi: parseAbi(["function execute(bytes commands, bytes[] inputs, uint256 deadline) payable"]),
    functionName: "execute",
    args: [
      `0x${commands.map((command) => command.byte.toString(16).padStart(2, "0")).join("")}`,
      commands.map((command) => command.input ?? commandInput(command.byte & 0x7f)),
      1n,
    ],
  });
}
