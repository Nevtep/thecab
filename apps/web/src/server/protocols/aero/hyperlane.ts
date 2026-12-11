/**
 * Hyperlane, the messaging layer of Metarouter cross-chain commands.
 *
 * A Metarouter call on another chain that sends funds back to this chain is
 * executed here by an interchain account (ICA). Hyperlane deploys each ICA with
 * CREATE2 from the local ICA router, so its address follows from the message
 * alone (`AbstractInterchainAccountRouter._getSalt` and
 * `_getLocalInterchainAccount`):
 *
 *   salt    = keccak256(abi.encodePacked(origin, owner, router, ism, userSalt))
 *   account = CREATE2(localIcaRouter, salt, bytecodeHash)
 *
 * The Metarouter dispatches as owner (the same address on every chain) with the
 * wallet as `userSalt` and no custom ISM. The origin domain and the remote router
 * come from the Mailbox `Process` log of the delivery transaction. An account
 * derived from the wallet therefore proves the delivery belongs to that wallet,
 * with no amount or time matching. Verified against Base tx
 * 0x033e5883…fb65: the derived account is 0x80904b15…aed6, which delivers the
 * cbBTC to the wallet (docs/aero-migration/fases/fase-6-multichain.md).
 */
import { encodePacked, getContractAddress, keccak256, pad, type Address, type Hex } from "viem";

import { getSupportedChain } from "@/chains/chains";
import type { MoralisDecodedTransaction } from "@/server/analysis/decoded-history";

import { METAROUTER_ADDRESS } from "./metarouterCommands";

/** `Process(uint32 indexed origin, bytes32 indexed sender, address indexed recipient)` of the Mailbox. */
export const MAILBOX_PROCESS_TOPIC = "0x0d381c2a574ae8f04e213db7cfb4df8df712cdbd427d9868ffef380660ca6574";

/** `SentTransferRemote(uint32 indexed destination, bytes32 indexed recipient, uint256 amount)` of a warp route. */
export const SENT_TRANSFER_REMOTE_TOPIC = "0xd229aacb94204188fe8042965fa6b269c62dc5818b21238779ab64bdd17efeec";

/** The chain's Mailbox, ICA router and its `bytecodeHash()`, from the chain configuration (F6-T1). */
function hyperlaneChain(chainId: number) {
  const config = getSupportedChain(chainId)?.hyperlane;
  return config ? { mailbox: config.mailbox, icaRouter: config.icaRouter as Address, icaBytecodeHash: config.icaBytecodeHash } : null;
}

const ZERO_BYTES32 = pad("0x0");

/** The local interchain account of a wallet's Metarouter calls made on `origin` through `remoteRouter`. */
export function walletInterchainAccount(input: {
  chainId: number;
  origin: number;
  remoteRouter: Hex;
  wallet: string;
}): Address | null {
  const config = hyperlaneChain(input.chainId);
  if (!config) return null;
  const salt = keccak256(encodePacked(
    ["uint32", "bytes32", "bytes32", "bytes32", "bytes32"],
    [input.origin, pad(METAROUTER_ADDRESS as Hex), pad(input.remoteRouter, { size: 32 }), ZERO_BYTES32, pad(input.wallet.toLowerCase() as Hex)],
  ));
  return getContractAddress({ opcode: "CREATE2", from: config.icaRouter, salt, bytecodeHash: config.icaBytecodeHash })
    .toLowerCase() as Address;
}

export type InterchainDelivery = {
  origin: number;
  remoteRouter: Hex;
  account: Address;
};

const topicAddress = (topic: string | null | undefined) =>
  topic ? `0x${topic.slice(-40)}`.toLowerCase() : null;

const logIndex = (log: { log_index?: string | number | null }, fallback: number) => Number(log.log_index ?? fallback);

/**
 * The deliveries of a transaction executed by the wallet's own interchain
 * account. The Mailbox emits `Process` before it hands the message to the ICA
 * router, so a delivery's execution is the logs after its `Process` and before
 * the next one. It belongs to the wallet only when the account derived for the
 * wallet emits a log in that range itself: a topic that merely names the account
 * proves nothing. Nothing marks when the account's call returns, so the range
 * ends at the last log only the account's own execution can produce: a log it
 * emits, or an ERC-20 Transfer or Approval whose sender or owner is the account.
 * A log that merely names the account (as recipient or spender) sets no bound,
 * and a later log may belong to the relayer. `fromLogIndex` is inclusive, `toLogIndex` exclusive.
 */
// ERC-20 Transfer (from) and Approval (owner): only the account itself moves or approves its own tokens.
const OWN_ACTION_TOPICS = new Set([
  "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef",
  "0x8c5be1e5ebec7d5bd14f71427d1e84f3dd0314c0f7b2291e5b200ac8c7c3b925",
]);

export function walletInterchainDeliveries(input: {
  tx: MoralisDecodedTransaction;
  chainId: number;
  wallet: string;
}): Array<InterchainDelivery & { fromLogIndex: number; toLogIndex: number }> {
  const config = hyperlaneChain(input.chainId);
  if (!config) return [];
  const logs = (input.tx.logs ?? []).map((log, index) => ({ log, index: logIndex(log, index) }));
  const isProcess = (log: (typeof logs)[number]["log"]) =>
    log.address?.toLowerCase() === config.mailbox && log.topic0?.toLowerCase() === MAILBOX_PROCESS_TOPIC;
  const processes = logs.filter(({ log }) => isProcess(log));
  const deliveries: Array<InterchainDelivery & { fromLogIndex: number; toLogIndex: number }> = [];
  for (const [position, { log, index }] of processes.entries()) {
    if (topicAddress(log.topic3) !== config.icaRouter || !log.topic1 || !log.topic2) continue;
    const origin = Number(BigInt(log.topic1));
    const remoteRouter = log.topic2 as Hex;
    const account = walletInterchainAccount({ chainId: input.chainId, origin, remoteRouter, wallet: input.wallet });
    const nextProcess = processes[position + 1]?.index ?? Number.POSITIVE_INFINITY;
    const inRange = logs.filter((entry) => entry.index > index && entry.index < nextProcess);
    const executed = inRange.some((entry) => entry.log.address?.toLowerCase() === account);
    const touched = inRange.filter((entry) => entry.log.address?.toLowerCase() === account
      || (OWN_ACTION_TOPICS.has(entry.log.topic0?.toLowerCase() ?? "") && topicAddress(entry.log.topic1) === account));
    if (account && executed) {
      deliveries.push({ origin, remoteRouter, account, fromLogIndex: index, toLogIndex: Math.max(...touched.map((entry) => entry.index)) + 1 });
    }
  }
  return deliveries;
}

/** `ProcessId(bytes32 indexed messageId)` of the Mailbox, logged right after `Process`. */
export const MAILBOX_PROCESS_ID_TOPIC = "0x1cae38cdd3d3919489272725a5ae62a4f48b2989b0dae843d3c279fee18073a9";
/** `ReceivedTransferRemote(uint32 indexed origin, bytes32 indexed recipient, uint256 amount)` of a warp route. */
export const RECEIVED_TRANSFER_REMOTE_TOPIC = "0xba20947a325f450d232530e5f5fce293e7963499d5309a07cee84a269f2f15a6";

export type WarpRouteDelivery = {
  origin: number;
  route: Address;
  messageId: string;
  /** Range of the delivery's logs: after its `Process`, before the next one. */
  fromLogIndex: number;
  toLogIndex: number;
};

/**
 * Warp-route transfers this transaction delivered to the wallet: a Mailbox
 * `Process` whose recipient (the route) then logs `ReceivedTransferRemote` naming
 * the wallet. The delivery proves where the message came from (origin domain and
 * `messageId`), not who sent it: only the `messageId` of one of the wallet's own
 * dispatches makes it a transfer inside the wallet.
 */
export function warpRouteDeliveries(input: { tx: MoralisDecodedTransaction; chainId: number; wallet: string }): WarpRouteDelivery[] {
  const config = hyperlaneChain(input.chainId);
  if (!config) return [];
  const wallet = input.wallet.toLowerCase();
  const logs = (input.tx.logs ?? []).map((log, index) => ({ log, index: logIndex(log, index) }));
  const processes = logs.filter(({ log }) =>
    log.address?.toLowerCase() === config.mailbox && log.topic0?.toLowerCase() === MAILBOX_PROCESS_TOPIC);
  const deliveries: WarpRouteDelivery[] = [];
  for (const [position, { log, index }] of processes.entries()) {
    const route = topicAddress(log.topic3);
    if (!route || !log.topic1) continue;
    const next = processes[position + 1]?.index ?? Number.POSITIVE_INFINITY;
    const inRange = logs.filter((entry) => entry.index > index && entry.index < next);
    const processId = inRange.find((entry) => entry.log.address?.toLowerCase() === config.mailbox
      && entry.log.topic0?.toLowerCase() === MAILBOX_PROCESS_ID_TOPIC);
    const received = inRange.some((entry) => entry.log.address?.toLowerCase() === route
      && entry.log.topic0?.toLowerCase() === RECEIVED_TRANSFER_REMOTE_TOPIC && topicAddress(entry.log.topic2) === wallet);
    if (!processId?.log.topic1 || !received) continue;
    deliveries.push({
      origin: Number(BigInt(log.topic1)),
      route: route as Address,
      messageId: processId.log.topic1.toLowerCase(),
      fromLogIndex: index,
      toLogIndex: next,
    });
  }
  return deliveries;
}
