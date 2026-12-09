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

const TRANSFER_DIRECTIONS: Record<string, "in" | "out"> = {
  strategy_share_transfer_in: "in",
  strategy_share_redeem_transfer: "out",
};

/** Inbound contents keep the plain key; outbound ones are told apart. */
export function shareContentsKey(eventId: string, wrapperAddress: string, eventType: string) {
  return `${eventId}:${wrapperAddress}${TRANSFER_DIRECTIONS[eventType] === "out" ? ":out" : ""}`;
}

function transferredSharesRaw(evidenceJson: unknown, wrapperAddress: string, direction: "in" | "out") {
  const movements = records((evidenceJson as { movements?: unknown } | null)?.movements);
  return movements.reduce((total, movement) => (
    String(movement.tokenAddress).toLowerCase() === wrapperAddress
      && movement.direction === direction
      && /^\d+$/.test(String(movement.amountRaw))
      ? total + BigInt(String(movement.amountRaw))
      : total
  ), 0n);
}

/**
 * Strategy shares moved by plain transfer carry no underlying movements,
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
      const direction = TRANSFER_DIRECTIONS[entry.eventType];
      if (!direction || !entry.eventId) return [];
      const shares = transferredSharesRaw(eventsById.get(entry.eventId)?.evidenceJson, wrapperAddress, direction);
      return shares > 0n
        ? [{ key: shareContentsKey(entry.eventId, wrapperAddress, entry.eventType), txHash: entry.txHash, wrapperAddress, sharesRaw: shares.toString() }]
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

type PoolShareAccounting = {
  events: Array<{ id?: string | null; eventType?: string; txHash?: string; occurredAt?: Date; evidenceJson?: unknown }>;
  deposits: Array<{ depositId: string; poolId: string | null; closedAt: Date | null }>;
};

const WALLET_TRANSFER_EVENTS = new Set(["cash_in_token_transfer", "cash_out_token_transfer"]);

/**
 * Basic pool shares moved by plain transfer. The share token is the pool itself. With more
 * than one deposit in the pool no episode is chosen: `depositId` stays null.
 */
export function poolShareTransfers(accounting: PoolShareAccounting) {
  const depositsByPool = Map.groupBy(
    accounting.deposits.filter((deposit) => deposit.depositId.includes(":basic_amm:")),
    (deposit) => deposit.depositId.split(":basic_amm:")[1]!.split(":")[0]!.toLowerCase(),
  );
  return [...depositsByPool].flatMap(([poolAddress, deposits]) => {
    const only = deposits.length === 1 ? deposits[0]! : null;
    return accounting.events.flatMap((event) => {
      const { id, eventType, txHash, occurredAt } = event;
      if (!id || !eventType || !txHash || !occurredAt || !WALLET_TRANSFER_EVENTS.has(eventType)) return [];
      if (deposits.every((deposit) => deposit.closedAt && occurredAt > deposit.closedAt)) return [];
      const direction = eventType === "cash_in_token_transfer" ? "in" as const : "out" as const;
      const shares = transferredSharesRaw(event.evidenceJson, poolAddress, direction);
      return shares > 0n
        ? [{ key: `${id}:${poolAddress}`, depositId: only?.depositId ?? null, poolId: deposits[0]!.poolId, eventId: id, txHash, occurredAt, direction, poolAddress, sharesRaw: shares.toString() }]
        : [];
    });
  });
}

/** What received pool shares held, read from the pool at the block of the transfer. */
export async function resolveTransferredPoolShareContents(input: PoolShareAccounting & {
  readBlockNumbers: (txHashes: string[]) => Promise<Map<string, bigint>>;
  readContents: (request: { poolAddress: string; sharesRaw: string; blockNumber: bigint }) => Promise<HeldQuantity[]>;
}) {
  const arrivals = poolShareTransfers(input).filter((transfer) => transfer.direction === "in" && transfer.depositId);
  const contents = new Map<string, HeldQuantity[]>();
  const arrivedAtByKey = new Map<string, Date>();
  if (arrivals.length === 0) return { contents, arrivedAtByKey };

  const blockNumbers = await input.readBlockNumbers([...new Set(arrivals.map((arrival) => arrival.txHash))]);
  for (const arrival of arrivals) {
    const blockNumber = blockNumbers.get(arrival.txHash);
    if (blockNumber === undefined) continue;
    try {
      contents.set(arrival.key, await input.readContents({ poolAddress: arrival.poolAddress, sharesRaw: arrival.sharesRaw, blockNumber }));
      arrivedAtByKey.set(arrival.key, arrival.occurredAt);
    } catch {
      // Left unknown on purpose.
    }
  }
  return { contents, arrivedAtByKey };
}
