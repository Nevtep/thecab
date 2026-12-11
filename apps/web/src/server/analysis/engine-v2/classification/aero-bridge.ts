/**
 * Metarouter `BRIDGE_TOKEN` (odd/tasks/aero-fase-6-bridges.md S1-S4).
 *
 * The command names the token, the warp route, the destination domain and the
 * recipient; the warp route's `SentTransferRemote` log says what was really sent,
 * to whom and where. The receipt is the evidence, so the recipient comes from the
 * log, not from the calldata:
 * - recipient is the wallet: `bridge_transfer_out`, a transfer inside the wallet
 *   that leaves this chain; it never changes the capital contributed;
 * - recipient is the wallet's interchain account on the destination: also a
 *   transfer inside the wallet. The account is derived offline from this
 *   chain's Hyperlane domain and ICA router, the Metarouter as owner and the
 *   wallet as salt (protocols/aero/hyperlane.ts), so the destination's own
 *   history is not needed to recognise it;
 * - any other recipient stays unresolved (`bridge_recipient_unverified`), never
 *   a guessed cash out.
 * `SentTransferRemote` proves the dispatch, not the arrival: until the
 * destination's history records the delivery of its Hyperlane `messageId`
 * (`delivered`, read from the wallet's events on the other chains), the event is
 * partial (`bridge_delivery_pending`).
 * Commands sharing a route and a domain are paired with their logs in order only
 * when both counts match; otherwise none of them is attributed.
 * The event books what the wallet paid: the token sent to the warp route and the
 * native message fee. The warp route keeps a fee in the token, so the amount that
 * arrives (`deliveredAmountRaw`) is smaller than `sentAmountRaw`.
 * A required command without its log stays unexplained, hence unresolved.
 */
import { pad, type Hex } from "viem";

import { getChainByHyperlaneDomain, getSupportedChain } from "@/chains/chains";
import { METAROUTER_ADDRESS } from "@/server/protocols/aero/metarouterCommands";
import type { MetarouterOperation } from "@/server/protocols/aero/metarouterDecoder";
import { SENT_TRANSFER_REMOTE_TOPIC, walletInterchainAccount } from "@/server/protocols/aero/hyperlane";

import { logIndexOf, quantity, type Draft, type Movement } from "./aero-draft";

const DISPATCH_TOPIC = "0x769f711d20c679153d382254f59892613b58a97cc876b249134ac25c80f9c814";
const DISPATCH_ID_TOPIC = "0x788dbc1b7152732178210e7f4d9d010ef016f9eafbe66786bd7169f56e0c353a";

const asAddress = (topic: string | null | undefined) => (topic ? `0x${topic.slice(-40)}`.toLowerCase() : null);

/** The wallet's interchain account on the chain of `domain`, for Metarouter calls sent from `chainId`. */
export function walletAccountOnDomain(input: { chainId: number; domain: number; wallet: string }) {
  const local = getSupportedChain(input.chainId)?.hyperlane;
  const destination = getChainByHyperlaneDomain(input.domain);
  if (!local || !destination) return null;
  return walletInterchainAccount({
    chainId: destination.chainId, origin: local.domain, remoteRouter: pad(local.icaRouter as Hex), wallet: input.wallet,
  });
}

export function bridgeDrafts(input: {
  chainId: number;
  /** Hyperlane `messageId`s the wallet's history on other chains shows as delivered. */
  delivered?: ReadonlySet<string>;
  tx: { logs?: Array<{ address?: string | null; topic0?: string | null; topic1?: string | null; topic2?: string | null; data?: string | null; log_index?: string | number | null }> | null };
  wallet: string;
  movements: Movement[];
  operations: MetarouterOperation[];
}): { drafts: Draft[]; unexplained: MetarouterOperation[]; evidenced: MetarouterOperation[] } {
  const drafts: Draft[] = [];
  const evidenced: MetarouterOperation[] = [];
  const unexplained: MetarouterOperation[] = [];
  const logs = (input.tx.logs ?? []).map((log, index) => ({ log, index: Number(log.log_index ?? index) }));
  type Params = { token: string; bridge: string; messageFee: bigint; domain: number | bigint };
  const paramsOf = (operation: MetarouterOperation) => operation.args!.params as Params;
  const routeOf = (operation: MetarouterOperation) =>
    `${paramsOf(operation).bridge.toLowerCase()}:${BigInt(paramsOf(operation).domain)}`;
  const sentLogs = (route: string) => logs.filter(({ log }) => log.topic0?.toLowerCase() === SENT_TRANSFER_REMOTE_TOPIC
    && log.topic1 && `${log.address?.toLowerCase()}:${BigInt(log.topic1)}` === route);
  // Pair commands and logs of one route in order, only when the counts match.
  const pairs = new Map<MetarouterOperation, (typeof logs)[number]>();
  for (const route of new Set(input.operations.map(routeOf))) {
    const commands = input.operations.filter((operation) => routeOf(operation) === route);
    const sent = sentLogs(route);
    if (sent.length === commands.length) commands.forEach((operation, position) => pairs.set(operation, sent[position]!));
  }
  let previous = -1;

  for (const operation of input.operations) {
    const params = paramsOf(operation);
    const bridge = params.bridge.toLowerCase();
    const token = params.token.toLowerCase();
    const sent = pairs.get(operation);
    if (!sent) {
      // An unmatched route leaves every command of it, even an allowed revert, unexplained.
      if (!operation.mayHaveReverted || sentLogs(routeOf(operation)).length > 0) unexplained.push(operation);
      continue;
    }
    // What reached the warp route for this command: the token transfers into it since the previous bridge.
    const paid = input.movements.filter((movement) => movement.tokenAddress?.toLowerCase() === token
      && movement.toAddress === bridge
      && (movement.fromAddress === METAROUTER_ADDRESS || movement.fromAddress === input.wallet)
      && logIndexOf(movement) > previous && logIndexOf(movement) < sent.index);
    previous = sent.index;
    evidenced.push(operation);
    const sentAmount = paid.reduce((total, movement) => total + BigInt(movement.amountRaw ?? "0"), 0n);
    const delivered = BigInt(sent.log.data ?? "0x0");
    const recipient = asAddress(sent.log.topic2)!;
    const account = walletAccountOnDomain({ chainId: input.chainId, domain: Number(params.domain), wallet: input.wallet });
    const recipientKind = recipient === input.wallet ? "wallet" : recipient === account ? "interchain_account" : "unverified";
    const own = recipientKind !== "unverified";
    const dispatch = logs.find(({ log, index }) => index > sent.index
      && log.topic0?.toLowerCase() === DISPATCH_TOPIC && asAddress(log.topic1) === bridge);
    const dispatchId = dispatch && logs.find(({ log, index }) => index > dispatch.index
      && log.address === dispatch.log.address && log.topic0?.toLowerCase() === DISPATCH_ID_TOPIC);
    const messageId = dispatchId?.log.topic1?.toLowerCase() ?? null;
    const reasons = [
      ...(sentAmount < delivered ? ["bridge_amount_unexplained"] : []),
      ...(own ? [] : ["bridge_recipient_unverified"]),
      ...(messageId && input.delivered?.has(messageId) ? [] : ["bridge_delivery_pending"]),
    ];
    drafts.push({
      eventType: "bridge_transfer_out",
      eventFamily: "transfer",
      order: sent.index,
      reasons,
      unresolved: !own,
      movements: [
        quantity("out", token, sentAmount),
        ...(params.messageFee > 0n ? [{
          direction: "out", tokenAddress: null, tokenId: null, amountRaw: params.messageFee.toString(),
          valueUsdAtEvent: null, movementKind: "transfer", assetType: "native",
        }] : []),
      ],
      metadata: {
        tokenAddress: token,
        bridge,
        destinationDomain: Number(params.domain),
        recipient,
        recipientKind,
        sentAmountRaw: sentAmount.toString(),
        deliveredAmountRaw: delivered.toString(),
        bridgeFeeRaw: (sentAmount > delivered ? sentAmount - delivered : 0n).toString(),
        messageFeeRaw: params.messageFee.toString(),
        messageId,
      },
    });
  }
  return { drafts, unexplained, evidenced };
}

/** `RemoteCallDispatched(uint32 indexed destination, address indexed owner, bytes32 router, bytes32 ism, bytes32 salt)` of an ICA router. */
const REMOTE_CALL_DISPATCHED_TOPIC = "0xa82f02bdb198e6cca80598e390600aa519d0f9efca0322efa45096af14fa2087";
/** `CommitRevealDispatched(bytes32 indexed commitment)` of an ICA router. */
const COMMIT_REVEAL_DISPATCHED_TOPIC = "0x2a1e0d9efb303f9faca2f4484ea37adc72e0e9bee4e0def3d691e302a8319260";

const word = (data: string | null | undefined, index: number) => `0x${(data ?? "0x").slice(2 + index * 64, 2 + (index + 1) * 64)}`.toLowerCase();

/**
 * Metarouter `EXECUTE_CROSS_CHAIN`: the wallet asks its interchain account on the
 * destination to run a call (in the reference sequence, the swap that returns
 * cbBTC). The local ICA router logs `RemoteCallDispatched` with the Metarouter as
 * owner and the wallet as salt, followed by the command's commitment; that log is
 * the evidence the call is the wallet's own. The command moves no token here, only
 * the native message fee, which leaves as part of the wallet's own cross-chain
 * flow (`bridge_remote_call`, booked like a bridge-out). Commands are paired with
 * their logs in order only when both counts match, allowed reverts included; a
 * command without its log, with a custom destination ISM (the account derivation
 * assumes the default one) or with a token fee this reader cannot attribute, stays
 * unexplained.
 */
export function remoteCallDrafts(input: {
  chainId: number;
  tx: { logs?: Array<{ address?: string | null; topic0?: string | null; topic1?: string | null; topic2?: string | null; data?: string | null; log_index?: string | number | null }> | null };
  wallet: string;
  operations: MetarouterOperation[];
}): { drafts: Draft[]; unexplained: MetarouterOperation[] } {
  const hyperlane = getSupportedChain(input.chainId)?.hyperlane;
  const logs = (input.tx.logs ?? []).map((log, index) => ({ log, index: Number(log.log_index ?? index) }));
  type Params = { domain: number | bigint; commitment: string; messageFee: bigint; tokenFee: bigint };
  const paramsOf = (operation: MetarouterOperation) => operation.args!.params as Params;
  const dispatched = hyperlane ? logs.filter(({ log }) => log.address?.toLowerCase() === hyperlane.icaRouter
    && log.topic0?.toLowerCase() === REMOTE_CALL_DISPATCHED_TOPIC
    && asAddress(log.topic2) === METAROUTER_ADDRESS
    && word(log.data, 2) === pad(input.wallet as Hex).toLowerCase()) : [];
  // An allowed revert may still have run: pair every command when the counts match. Otherwise an
  // allowed revert is only dropped when no dispatch exists that could be its own.
  if (dispatched.length !== input.operations.length) {
    return { drafts: [], unexplained: input.operations.filter((operation) => !operation.mayHaveReverted || dispatched.length > 0) };
  }
  const drafts: Draft[] = [];
  const unexplained: MetarouterOperation[] = [];
  input.operations.forEach((operation, position) => {
    const params = paramsOf(operation);
    const call = dispatched[position]!;
    const commitment = logs.find(({ log, index }) => index > call.index && log.address === call.log.address
      && log.topic0?.toLowerCase() === COMMIT_REVEAL_DISPATCHED_TOPIC);
    const destination = getChainByHyperlaneDomain(Number(params.domain));
    if (!call.log.topic1 || Number(BigInt(call.log.topic1)) !== Number(params.domain)
      || commitment?.log.topic1?.toLowerCase() !== String(params.commitment).toLowerCase()
      || word(call.log.data, 0) !== (destination ? pad(destination.hyperlane.icaRouter as Hex).toLowerCase() : null)
      // The account is derived for the default (zero) ISM only; a custom ISM yields another account.
      || word(call.log.data, 1) !== `0x${"0".repeat(64)}`
      || BigInt(params.tokenFee) > 0n) {
      unexplained.push(operation);
      return;
    }
    const dispatchId = logs.find(({ log, index }) => index > call.index
      && log.address?.toLowerCase() === hyperlane!.mailbox && log.topic0?.toLowerCase() === DISPATCH_ID_TOPIC);
    drafts.push({
      eventType: "bridge_remote_call",
      eventFamily: "transfer",
      order: call.index,
      reasons: [],
      movements: BigInt(params.messageFee) > 0n ? [{
        direction: "out", tokenAddress: null, tokenId: null, amountRaw: BigInt(params.messageFee).toString(),
        valueUsdAtEvent: null, movementKind: "transfer", assetType: "native",
      }] : [],
      metadata: {
        destinationDomain: Number(params.domain),
        account: walletAccountOnDomain({ chainId: input.chainId, domain: Number(params.domain), wallet: input.wallet }),
        commitment: String(params.commitment).toLowerCase(),
        messageFeeRaw: BigInt(params.messageFee).toString(),
        messageId: dispatchId?.log.topic1?.toLowerCase() ?? null,
      },
    });
  });
  return { drafts, unexplained };
}
