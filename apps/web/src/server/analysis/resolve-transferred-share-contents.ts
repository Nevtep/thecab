export type HeldQuantity = { tokenAddress: string; amountRaw: string };

type ShareTransferAccounting = {
  events: Array<{ id?: string | null; evidenceJson?: unknown }>;
  strategies: Array<{
    wrapperAddress: string | null;
    lifecycle: Array<{ eventId: string | null; eventType: string; txHash: string }>;
  }>;
};

function records(value: unknown): Array<Record<string, unknown>> {
  return Array.isArray(value)
    ? value.filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === "object")
    : [];
}

function receivedSharesRaw(evidenceJson: unknown, wrapperAddress: string) {
  const movements = records((evidenceJson as { movements?: unknown } | null)?.movements);
  return movements.reduce((total, movement) => (
    String(movement.tokenAddress).toLowerCase() === wrapperAddress
      && movement.direction === "in"
      && /^\d+$/.test(String(movement.amountRaw))
      ? total + BigInt(String(movement.amountRaw))
      : total
  ), 0n);
}

/**
 * Strategy shares that arrived by plain transfer carry no underlying movements,
 * so their contents are read from the wrapper at the block of the transfer.
 * Whatever cannot be read is absent from the result and stays unknown.
 */
export async function resolveTransferredShareContents(input: ShareTransferAccounting & {
  readBlockNumbers: (txHashes: string[]) => Promise<Map<string, bigint>>;
  readContents: (request: { wrapperAddress: string; sharesRaw: string; blockNumber: bigint }) => Promise<HeldQuantity[]>;
}) {
  const eventsById = new Map(input.events.map((event) => [event.id, event]));
  const transfers = input.strategies.flatMap((strategy) => {
    const wrapperAddress = strategy.wrapperAddress?.toLowerCase();
    if (!wrapperAddress) return [];
    return strategy.lifecycle.flatMap((entry) => {
      if (entry.eventType !== "strategy_share_transfer_in" || !entry.eventId) return [];
      const shares = receivedSharesRaw(eventsById.get(entry.eventId)?.evidenceJson, wrapperAddress);
      return shares > 0n
        ? [{ key: `${entry.eventId}:${wrapperAddress}`, txHash: entry.txHash, wrapperAddress, sharesRaw: shares.toString() }]
        : [];
    });
  });

  const contents = new Map<string, HeldQuantity[]>();
  if (transfers.length === 0) return contents;

  const blockNumbers = await input.readBlockNumbers([...new Set(transfers.map((transfer) => transfer.txHash))]);
  for (const transfer of transfers) {
    const blockNumber = blockNumbers.get(transfer.txHash);
    if (blockNumber === undefined) continue;
    try {
      contents.set(transfer.key, await input.readContents({
        wrapperAddress: transfer.wrapperAddress,
        sharesRaw: transfer.sharesRaw,
        blockNumber,
      }));
    } catch {
      // Left unknown on purpose.
    }
  }
  return contents;
}
