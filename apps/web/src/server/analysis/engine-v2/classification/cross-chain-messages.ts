/**
 * The Hyperlane messages that link the two ends of the wallet's bridges across
 * chains (odd/tasks/aero-fase-6-multichain.md S9). Each chain is analyzed on its
 * own; a chain's classification reads what the wallet's other chains recorded:
 * - dispatched: `messageId`s of the wallet's own bridges (a bridge-out to the
 *   wallet or its interchain account, or its own remote call);
 * - delivered: `messageId`s whose delivery to the wallet was recorded (a
 *   warp-route arrival, linked or not).
 * The ends are linked by `messageId` only, never by amount or time.
 */
import type { CrossChainMessages } from "./chronological-classifier";

type EventRow = { eventType: string; metadataJson: Record<string, unknown> | null };

const OWN_DISPATCH_TYPES = new Set(["bridge_transfer_out", "bridge_remote_call"]);
/** Arrival events: a batched warp delivery records `messageIds` instead of one `messageId`. */
const ARRIVAL_TYPES = new Set(["bridge_transfer_in", "third_party_transaction_unattributed"]);

export function crossChainMessagesFromEvents(rows: EventRow[]): CrossChainMessages {
  const dispatched = new Set<string>();
  const delivered = new Set<string>();
  for (const row of rows) {
    const metadata = row.metadataJson ?? {};
    if (ARRIVAL_TYPES.has(row.eventType) && Array.isArray(metadata.messageIds)) {
      for (const id of metadata.messageIds) if (typeof id === "string") delivered.add(id.toLowerCase());
    }
    const messageId = typeof metadata.messageId === "string" ? metadata.messageId.toLowerCase() : null;
    if (!messageId) continue;
    if (OWN_DISPATCH_TYPES.has(row.eventType) && metadata.recipientKind !== "unverified") dispatched.add(messageId);
    else if (typeof metadata.originDomain === "number") delivered.add(messageId);
  }
  return { dispatched, delivered };
}
