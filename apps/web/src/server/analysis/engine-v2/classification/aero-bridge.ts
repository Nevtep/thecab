/**
 * Metarouter `BRIDGE_TOKEN` (odd/tasks/aero-fase-6-bridges.md S1-S4).
 *
 * The command names the token, the warp route, the destination domain and the
 * recipient; the warp route's `SentTransferRemote` log says what was really sent,
 * to whom and where. The receipt is the evidence, so the recipient comes from the
 * log, not from the calldata:
 * - recipient is the wallet: `bridge_transfer_out`, a transfer inside the wallet
 *   that leaves this chain; it never changes the capital contributed;
 * - any other recipient: `cash_out_bridge_transfer` (a transfer out of the wallet
 *   is a cash out, product spec).
 * The event books what the wallet paid: the token sent to the warp route and the
 * native message fee. The warp route keeps a fee in the token, so the amount that
 * arrives (`deliveredAmountRaw`) is smaller than `sentAmountRaw`.
 * A required command without its log stays unexplained, hence unresolved.
 */
import { METAROUTER_ADDRESS } from "@/server/protocols/aero/metarouterCommands";
import type { MetarouterOperation } from "@/server/protocols/aero/metarouterDecoder";
import { SENT_TRANSFER_REMOTE_TOPIC } from "@/server/protocols/aero/hyperlane";

import { logIndexOf, quantity, type Draft, type Movement } from "./aero-draft";

export const BRIDGE_EVENT_TYPES = ["bridge_transfer_out", "cash_out_bridge_transfer"];

const asAddress = (topic: string | null | undefined) => (topic ? `0x${topic.slice(-40)}`.toLowerCase() : null);

export function bridgeDrafts(input: {
  tx: { logs?: Array<{ address?: string | null; topic0?: string | null; topic1?: string | null; topic2?: string | null; data?: string | null; log_index?: string | number | null }> | null };
  wallet: string;
  movements: Movement[];
  operations: MetarouterOperation[];
}): { drafts: Draft[]; unexplained: MetarouterOperation[] } {
  const drafts: Draft[] = [];
  const unexplained: MetarouterOperation[] = [];
  const logs = (input.tx.logs ?? []).map((log, index) => ({ log, index: Number(log.log_index ?? index) }));
  const used = new Set<number>();
  let previous = -1;

  for (const operation of input.operations) {
    const params = operation.args!.params as {
      token: string; bridge: string; messageFee: bigint; domain: number | bigint;
    };
    const bridge = params.bridge.toLowerCase();
    const token = params.token.toLowerCase();
    const sent = logs.find(({ log, index }) => !used.has(index)
      && log.address?.toLowerCase() === bridge
      && log.topic0?.toLowerCase() === SENT_TRANSFER_REMOTE_TOPIC
      && log.topic1 && BigInt(log.topic1) === BigInt(params.domain));
    if (!sent) {
      if (!operation.mayHaveReverted) unexplained.push(operation);
      continue;
    }
    used.add(sent.index);
    // What reached the warp route for this command: the token transfers into it since the previous bridge.
    const paid = input.movements.filter((movement) => movement.tokenAddress?.toLowerCase() === token
      && movement.toAddress === bridge
      && (movement.fromAddress === METAROUTER_ADDRESS || movement.fromAddress === input.wallet)
      && logIndexOf(movement) > previous && logIndexOf(movement) < sent.index);
    previous = sent.index;
    const sentAmount = paid.reduce((total, movement) => total + BigInt(movement.amountRaw ?? "0"), 0n);
    const delivered = BigInt(sent.log.data ?? "0x0");
    const recipient = asAddress(sent.log.topic2)!;
    const own = recipient === input.wallet;
    const reasons = sentAmount < delivered ? ["bridge_amount_unexplained"] : [];
    drafts.push({
      eventType: own ? "bridge_transfer_out" : "cash_out_bridge_transfer",
      eventFamily: own ? "transfer" : "cashflow",
      order: sent.index,
      reasons,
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
      },
    });
  }
  return { drafts, unexplained };
}
