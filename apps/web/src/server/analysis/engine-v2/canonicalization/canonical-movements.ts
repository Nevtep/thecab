import { eq } from "drizzle-orm";

import { topicAddress, ZERO_ADDRESS, type MoralisDecodedLog, type MoralisDecodedTransaction } from "@/server/analysis/decoded-history";
import { getSupportedChain } from "@/chains/chains";
import { canonicalAssetMovements } from "@/server/db/schema";

import type { EngineV2Db } from "../repositories/types";

function getDecodedParam(log: MoralisDecodedLog, name: string) {
  return log.decoded_event?.params?.find((param) => param.name === name)?.value ?? null;
}

/**
 * Direction of a movement relative to the wallet. A wallet-to-wallet movement
 * changes no balance, so it is recorded as internal (kept as evidence, no
 * economic effect) instead of an inflow.
 */
function movementDirection(from: string | null | undefined, to: string | null | undefined, walletAddress: string) {
  const sender = from?.toLowerCase() ?? null;
  const recipient = to?.toLowerCase() ?? null;
  if (sender === walletAddress && recipient === walletAddress) return "internal";
  if (recipient === walletAddress) return "in";
  return sender === walletAddress ? "out" : "internal";
}

// WETH9 `Deposit(address indexed dst, uint256 wad)` and `Withdrawal(address indexed src, uint256 wad)`.
const WRAP_TOPIC = "0xe1fffcc4923d04b559f4d29a8bfc6cda04eb5b0d3c460751c2402c5c5cc9109c";
const UNWRAP_TOPIC = "0x7fcf532c15f0a6db0bd6d0e038bea71d30d808c7d98cb3bf7268a95bf5081b65";

/**
 * A wrap or unwrap emits no `Transfer`: the wrapped token is minted to, or burned
 * from, the account named in the event. Only the wallet's own count.
 */
function wrapMovement(log: MoralisDecodedLog, walletAddress: string, wrappedNativeAddress: string | null) {
  if (!wrappedNativeAddress || log.address?.toLowerCase() !== wrappedNativeAddress) return null;
  const topic = log.topic0?.toLowerCase();
  if (topic !== WRAP_TOPIC && topic !== UNWRAP_TOPIC) return null;
  if (!log.topic1 || topicAddress(log.topic1).toLowerCase() !== walletAddress || !log.data) return null;
  return {
    direction: topic === WRAP_TOPIC ? "in" as const : "out" as const,
    movementKind: topic === WRAP_TOPIC ? "wrap" : "unwrap",
    amountRaw: BigInt(log.data).toString(),
  };
}

export function extractCanonicalMovements(input: {
  walletAddress: string;
  transaction: MoralisDecodedTransaction;
  /** Needed to recognise wraps and unwraps of the chain's native coin. */
  chainId?: number;
}) {
  const wrappedNativeAddress = input.chainId === undefined
    ? null
    : getSupportedChain(input.chainId)?.wrappedNativeAddress.toLowerCase() ?? null;
  const walletAddress = input.walletAddress.toLowerCase();
  const movements: Array<Omit<
    typeof canonicalAssetMovements.$inferInsert,
    "id" | "canonicalTransactionId" | "chainId" | "walletAddress"
  >> = [];
  const tx = input.transaction;

  if (tx.value && tx.value !== "0") {
    movements.push({
      assetType: "native",
      txHash: tx.hash.toLowerCase(),
      movementIndex: movements.length,
      fromAddress: tx.from_address?.toLowerCase() ?? null,
      toAddress: tx.to_address?.toLowerCase() ?? null,
      amountRaw: tx.value,
      // A transaction fetched only for its internal transfers can move value
      // between two unrelated addresses; that is never a wallet outflow.
      direction: movementDirection(tx.from_address, tx.to_address, walletAddress),
      movementKind: "native_transfer",
      evidenceJson: { source: "transaction.value" },
    });
  }

  for (const log of tx.logs ?? []) {
    const wrap = wrapMovement(log, walletAddress, wrappedNativeAddress);
    if (wrap) {
      movements.push({
        assetType: "erc20",
        txHash: tx.hash.toLowerCase(),
        movementIndex: movements.length,
        tokenAddress: wrappedNativeAddress,
        fromAddress: wrap.direction === "in" ? null : walletAddress,
        toAddress: wrap.direction === "in" ? walletAddress : null,
        amountRaw: wrap.amountRaw,
        direction: wrap.direction,
        movementKind: wrap.movementKind,
        evidenceJson: { logIndex: log.log_index ?? null, topic0: log.topic0 ?? null },
      });
      continue;
    }
    if (log.decoded_event?.label !== "Transfer") continue;
    const from = (getDecodedParam(log, "from") ?? topicAddress(log.topic1)).toLowerCase();
    const to = (getDecodedParam(log, "to") ?? topicAddress(log.topic2)).toLowerCase();
    const amount = getDecodedParam(log, "amount") ?? getDecodedParam(log, "value") ?? null;
    const tokenId = getDecodedParam(log, "tokenId") ?? (log.topic3 ? BigInt(log.topic3).toString() : null);
    const isErc721 = amount === null && tokenId !== null;

    movements.push({
      assetType: isErc721 ? "erc721" : "erc20",
      txHash: tx.hash.toLowerCase(),
      movementIndex: movements.length,
      tokenAddress: log.address?.toLowerCase() ?? null,
      tokenId,
      fromAddress: from || null,
      toAddress: to || null,
      amountRaw: amount ?? (isErc721 ? "1" : null),
      direction: movementDirection(from, to, walletAddress),
      movementKind: from === ZERO_ADDRESS ? "mint" : to === ZERO_ADDRESS ? "burn" : "transfer",
      evidenceJson: { logIndex: log.log_index ?? null, decodedEvent: log.decoded_event },
    });
  }

  for (const internalTx of tx.internal_transactions ?? []) {
    if (!internalTx.value || internalTx.value === "0") continue;
    movements.push({
      assetType: "native",
      txHash: tx.hash.toLowerCase(),
      movementIndex: movements.length,
      fromAddress: internalTx.from?.toLowerCase() ?? null,
      toAddress: internalTx.to?.toLowerCase() ?? null,
      amountRaw: internalTx.value,
      direction: movementDirection(internalTx.from, internalTx.to, walletAddress),
      movementKind: internalTx.error ? "failed_internal_transfer" : "internal_transfer",
      evidenceJson: { source: "internal_transaction", error: internalTx.error ?? null },
    });
  }

  return movements;
}

export async function persistCanonicalMovements(input: {
  db: EngineV2Db;
  canonicalTransactionId: string;
  chainId: number;
  walletAddress: string;
  transaction: MoralisDecodedTransaction;
}) {
  const movements = extractCanonicalMovements({
    chainId: input.chainId,
    walletAddress: input.walletAddress,
    transaction: input.transaction,
  });

  // Indexes follow extraction order, so a movement the extraction learned to see
  // shifts the ones after it: the transaction's set is replaced as a whole.
  await input.db.transaction(async (tx) => {
    await tx
      .delete(canonicalAssetMovements)
      .where(eq(canonicalAssetMovements.canonicalTransactionId, input.canonicalTransactionId));
    if (movements.length === 0) return;
    await tx
      .insert(canonicalAssetMovements)
      .values(movements.map((movement) => ({
        ...movement,
        canonicalTransactionId: input.canonicalTransactionId,
        chainId: input.chainId,
        walletAddress: input.walletAddress.toLowerCase(),
      })))
      .onConflictDoNothing();
  });

  return { movementCount: movements.length };
}
