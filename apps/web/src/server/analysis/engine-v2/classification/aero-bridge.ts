/**
 * Metarouter `BRIDGE_TOKEN` (odd/tasks/aero-fase-6-bridges.md S1-S4).
 *
 * The command names the token, the warp route, the destination domain and the
 * recipient; the warp route's `SentTransferRemote` log says what was really sent,
 * to whom and where. The receipt is the evidence, so the recipient comes from the
 * log, not from the calldata:
 * - recipient is the wallet: `bridge_transfer_out`, a transfer inside the wallet
 *   that leaves this chain; it never changes the capital contributed;
 * - any other recipient may still be the wallet's interchain account on the
 *   destination, which this chain cannot verify: the transfer stays unresolved
 *   (`bridge_recipient_unverified`), never a guessed cash out.
 * `SentTransferRemote` proves the dispatch, not the arrival: until destination
 * history confirms it, the event is partial (`bridge_delivery_pending`) and keeps
 * the Hyperlane `messageId` that links it to the delivery.
 * Commands sharing a route and a domain are paired with their logs in order only
 * when both counts match; otherwise none of them is attributed.
 * The event books what the wallet paid: the token sent to the warp route and the
 * native message fee. The warp route keeps a fee in the token, so the amount that
 * arrives (`deliveredAmountRaw`) is smaller than `sentAmountRaw`.
 * A required command without its log stays unexplained, hence unresolved.
 */
import { METAROUTER_ADDRESS } from "@/server/protocols/aero/metarouterCommands";
import type { MetarouterOperation } from "@/server/protocols/aero/metarouterDecoder";
import { SENT_TRANSFER_REMOTE_TOPIC } from "@/server/protocols/aero/hyperlane";

import { logIndexOf, quantity, type Draft, type Movement } from "./aero-draft";

const DISPATCH_TOPIC = "0x769f711d20c679153d382254f59892613b58a97cc876b249134ac25c80f9c814";
const DISPATCH_ID_TOPIC = "0x788dbc1b7152732178210e7f4d9d010ef016f9eafbe66786bd7169f56e0c353a";

const asAddress = (topic: string | null | undefined) => (topic ? `0x${topic.slice(-40)}`.toLowerCase() : null);

export function bridgeDrafts(input: {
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
    const own = recipient === input.wallet;
    const dispatch = logs.find(({ log, index }) => index > sent.index
      && log.topic0?.toLowerCase() === DISPATCH_TOPIC && asAddress(log.topic1) === bridge);
    const dispatchId = dispatch && logs.find(({ log, index }) => index > dispatch.index
      && log.address === dispatch.log.address && log.topic0?.toLowerCase() === DISPATCH_ID_TOPIC);
    const reasons = [
      ...(sentAmount < delivered ? ["bridge_amount_unexplained"] : []),
      ...(own ? [] : ["bridge_recipient_unverified"]),
      "bridge_delivery_pending",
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
        sentAmountRaw: sentAmount.toString(),
        deliveredAmountRaw: delivered.toString(),
        bridgeFeeRaw: (sentAmount > delivered ? sentAmount - delivered : 0n).toString(),
        messageFeeRaw: params.messageFee.toString(),
        messageId: dispatchId?.log.topic1?.toLowerCase() ?? null,
      },
    });
  }
  return { drafts, unexplained, evidenced };
}
