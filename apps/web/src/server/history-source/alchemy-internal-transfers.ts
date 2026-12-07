import { alchemyRpc } from "@/server/providers/alchemy/rpc";

import { parseQuantity, type RawInternalTransfer } from "./normalize";
import type { InternalTransferLoader } from "./hypersync";

type AssetTransfer = {
  hash?: string;
  uniqueId?: string;
  from?: string | null;
  to?: string | null;
  rawContract?: { value?: string | null };
};

type AssetTransfersResult = {
  transfers: AssetTransfer[];
  pageKey?: string;
};

/**
 * Native ETH moved by contract calls (internal transfers) is not part of a
 * transaction's own fields or logs, and Base traces are unavailable on the
 * free tiers. `alchemy_getAssetTransfers` (category `internal`) is the
 * supported source. Amounts come from `rawContract.value` (exact hex wei),
 * never from the float `value` field. Transfers are deduplicated by `uniqueId`
 * (the same transfer is returned by both direction queries); a transfer without
 * one is rejected instead of guessed. Only confirmed zero-value transfers are
 * skipped: a transfer without a hash or an exact amount fails the collection.
 */
export const loadAlchemyInternalTransfers: InternalTransferLoader = async ({
  chainId,
  walletAddress,
  fromBlock,
  toBlock,
}) => {
  const wallet = walletAddress.toLowerCase();
  const collected = new Map<string, RawInternalTransfer>();

  for (const direction of ["fromAddress", "toAddress"] as const) {
    let pageKey: string | undefined;
    do {
      const result: AssetTransfersResult = await alchemyRpc<AssetTransfersResult>(
        "alchemy_getAssetTransfers",
        [{
          fromBlock: `0x${fromBlock.toString(16)}`,
          toBlock: `0x${toBlock.toString(16)}`,
          [direction]: wallet,
          category: ["internal"],
          excludeZeroValue: true,
          withMetadata: false,
          maxCount: "0x3e8",
          ...(pageKey ? { pageKey } : {}),
        }],
        { chainId },
      );
      collectInternalTransfers(collected, result.transfers ?? []);
      pageKey = result.pageKey;
    } while (pageKey);
  }
  return [...collected.values()];
};

/** Adds one page of internal transfers to `collected`, keyed by `uniqueId`. */
export function collectInternalTransfers(collected: Map<string, RawInternalTransfer>, transfers: AssetTransfer[]) {
  for (const transfer of transfers) {
    const value = parseQuantity(transfer.rawContract?.value);
    if (!transfer.hash || value === null) {
      throw new Error(`ALCHEMY_INTERNAL_TRANSFER_MALFORMED:${transfer.hash ?? transfer.uniqueId ?? "unknown"}`);
    }
    if (value === 0n) continue;
    // Two distinct internal transfers can share sender, recipient and amount;
    // only Alchemy's per-transfer identity tells them apart.
    if (!transfer.uniqueId) {
      throw new Error(`ALCHEMY_INTERNAL_TRANSFER_MISSING_UNIQUE_ID:${transfer.hash}`);
    }
    const key = transfer.uniqueId.toLowerCase();
    if (!collected.has(key)) {
      collected.set(key, { transactionHash: transfer.hash, from: transfer.from ?? null, to: transfer.to ?? null, value });
    }
  }
}
