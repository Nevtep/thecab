/**
 * Fees a basic pool paid, read the same way for a router batch and a direct
 * `claimFees` call. The pool states the claim in its own `Claim` log; the tokens
 * are paid by its fee vault, not by the pool, right before that log. Fees accrue
 * to the pool's shares over time: a verified pool names the wallet's basic
 * deposit, and deposit accounting decides whether it is open.
 */
import { decodeEventLog, parseAbi, toEventSelector, type Hex } from "viem";

import type { MoralisDecodedTransaction } from "@/server/analysis/decoded-history";
import { NO_AERO_BASIC_FACTS, type AeroBasicFacts } from "@/server/protocols/aero/basicPools";

import { logIndexOf, positionFlow, quantity, type Draft, type Movement } from "./aero-draft";
import { basicAmmIdentity } from "./basic-amm-identity";

/** As in the verified `VolatilePool` ABI; matched by the full signature. */
const CLAIM_ABI = parseAbi([
  "event Claim(address indexed caller, address indexed account, address indexed recipient, uint256 amount0, uint256 amount1)",
]);
const CLAIM_TOPIC = toEventSelector(CLAIM_ABI[0]);

function decodeClaim(log: NonNullable<MoralisDecodedTransaction["logs"]>[number]) {
  if (log.topic0?.toLowerCase() !== CLAIM_TOPIC) return null;
  try {
    return decodeEventLog({
      abi: CLAIM_ABI,
      topics: [log.topic0, log.topic1, log.topic2, log.topic3] as [Hex, ...Hex[]],
      data: (log.data ?? "0x") as Hex,
    }).args;
  } catch {
    return null;
  }
}

/**
 * One draft per `Claim` log of the given pools that involves the wallet.
 * Quantities are booked only for the wallet's own fees paid to the wallet.
 */
export function poolFeeClaimDrafts(input: {
  tx: MoralisDecodedTransaction;
  chainId: number;
  wallet: string;
  movements: Movement[];
  pools: Set<string>;
  /** Reason of fees that are not the wallet's or did not reach it. */
  outsideReason: string;
  basicFacts?: AeroBasicFacts;
}) {
  const drafts: Draft[] = [];
  const claimedPools = new Set<string>();
  for (const [index, log] of (input.tx.logs ?? []).entries()) {
    const pool = log.address?.toLowerCase();
    const claim = pool && input.pools.has(pool) ? decodeClaim(log) : null;
    if (!pool || !claim) continue;
    const own = claim.account.toLowerCase() === input.wallet;
    const delivered = claim.recipient.toLowerCase() === input.wallet;
    if (!own && !delivered) continue;
    claimedPools.add(pool);
    const amounts: [bigint, bigint] = [claim.amount0, claim.amount1];
    const order = Number(log.log_index ?? index);
    const paid = amounts.some((amount) => amount > 0n);
    const flow = positionFlow({
      movements: input.movements, events: [{ amounts, order }], side: "fromAddress", excluded: [input.wallet],
    });
    const read = own && delivered && flow.transfers.length > 0 && flow.transfers.every((movement) => movement.direction === "in");
    const movements = read
      ? amounts.flatMap((amount, side) => (amount > 0n && flow.tokens[side] ? [quantity("in", flow.tokens[side]!, amount)] : []))
      : [];
    const poolId = `${input.chainId}:${pool}`;
    drafts.push({
      eventType: "manual_pool_fee_claim",
      eventFamily: "deposit",
      order: flow.transfers.length ? logIndexOf(flow.transfers[0]!) : order,
      reasons: [
        ...(paid ? [] : ["no_fees_received_by_wallet"]),
        ...(own && delivered ? [] : [input.outsideReason]),
        ...(paid && own && delivered && !read ? ["pool_fee_transfers_unresolved"] : []),
      ],
      movements,
      metadata: {
        sourceSurface: "deposit",
        ...(read && (input.basicFacts ?? NO_AERO_BASIC_FACTS).pools.has(pool) ? basicAmmIdentity(input.chainId, pool, null) : {}),
        poolAddress: pool,
        poolId,
        primaryPoolId: poolId,
        claimContract: pool,
        rewardId: `${input.tx.hash.toLowerCase()}:manual_pool_fee_claim${drafts.length ? `:${order}` : ""}`,
        rewardType: "fee_claim",
        rewardItems: movements.map((movement) => ({ tokenAddress: movement.tokenAddress, amountRaw: movement.amountRaw })),
      },
    });
  }
  return { drafts, claimedPools };
}
