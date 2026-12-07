/**
 * Basic (volatile or stable) pool liquidity inside a Metarouter batch (S10).
 *
 * The pool is its own share token. An add names only the pair, so the pool is
 * the one contract that minted shares and received both tokens; a remove names
 * the pool, and the shares burned plus what the pool paid out are the evidence.
 * The calldata does not say volatile or stable, so that is left for enrichment
 * to read from the pool. Transfers of a pool that the same batch also swaps
 * against cannot be told apart, so no token quantities are claimed then.
 */
import type { MetarouterOperation } from "@/server/protocols/aero/metarouterDecoder";
import { METAROUTER_ADDRESS } from "@/server/protocols/aero/metarouterCommands";
import { ZERO_ADDRESS } from "@/server/analysis/decoded-history";

import { logIndexOf, quantity, toEventMovement, type Draft, type Movement } from "./aero-draft";
import { basicAmmIdentity } from "./basic-amm-identity";

const AMOUNTS_NOT_SEPARABLE = "v2_liquidity_amounts_not_separable";

const paramsOf = (operation: MetarouterOperation) => (operation.args?.params ?? {}) as Record<string, unknown>;
const lower = (value: unknown) => String(value).toLowerCase();

export function v2LiquidityDrafts(input: {
  chainId: number;
  wallet: string;
  movements: Movement[];
  operations: MetarouterOperation[];
  stakeGauges: Set<string>;
  /** The batch moved assets to an outsider, so only direct receipts are the wallet's. */
  sentOutside: boolean;
}) {
  const erc20 = input.movements.filter((movement) => movement.assetType === "erc20" && movement.tokenAddress);
  const swappedPools = new Set(input.operations
    .filter((operation) => operation.operationClass === "swap")
    .flatMap((operation) => ((paramsOf(operation).pools ?? []) as unknown[]).map(lower)));
  const walletSide = (movement: Movement) => movement.direction === "in" || movement.direction === "out";
  const total = (movements: Movement[]) => movements.reduce((sum, movement) => sum + BigInt(movement.amountRaw ?? "0"), 0n);

  const drafts: Draft[] = [];
  /** Pools whose shares this batch minted or burned for the wallet. */
  const pools = new Set<string>();
  const unexplained: MetarouterOperation[] = [];
  const seen = new Set<string>();

  const draft = (
    eventType: "manual_pool_deposit_router" | "manual_pool_withdraw_router",
    pool: string,
    shares: Movement[],
    tokens: Array<{ direction: "in" | "out"; token: string; amount: bigint }>,
    foreign: boolean,
  ) => {
    const separable = !swappedPools.has(pool);
    if (!foreign) pools.add(pool);
    drafts.push({
      eventType,
      eventFamily: "deposit",
      order: logIndexOf(shares[0]!),
      reasons: [
        ...(separable ? [] : [AMOUNTS_NOT_SEPARABLE]),
        ...(foreign ? ["metarouter_recipient_outside_wallet"] : []),
      ],
      movements: [
        ...(separable ? tokens.filter((item) => item.amount > 0n).map((item) => quantity(item.direction, item.token, item.amount)) : []),
        ...shares.filter(walletSide).map(toEventMovement),
      ],
      metadata: { sourceSurface: "deposit", ...(foreign ? {} : basicAmmIdentity(input.chainId, pool, null)) },
    });
  };

  for (const operation of input.operations) {
    if (operation.operationClass !== "v2_liquidity" || !operation.args) continue;
    const params = paramsOf(operation);

    if (operation.name === "ADD_LIQUIDITY") {
      const pair = [lower(params.tokenA), lower(params.tokenB)];
      const received = (pool: string, token: string) =>
        erc20.filter((movement) => movement.tokenAddress === token && movement.toAddress === pool);
      const minted = erc20.filter((movement) => movement.movementKind === "mint");
      const candidates = [...new Set(minted.map((movement) => movement.tokenAddress!))]
        .filter((pool) => pair.every((token) => received(pool, token).length > 0));
      if (candidates.length !== 1) {
        if (!operation.mayHaveReverted) unexplained.push(operation);
        continue;
      }
      const pool = candidates[0]!;
      if (seen.has(`add:${pool}`)) continue;
      seen.add(`add:${pool}`);
      const recipient = lower(params.recipient);
      // The router's own recipient sentinels never receive a transfer, so only a
      // named outsider that really got the shares makes the deposit foreign.
      const foreign = ![input.wallet, METAROUTER_ADDRESS, ZERO_ADDRESS].includes(recipient)
        && !input.stakeGauges.has(recipient)
        && minted.some((movement) => movement.tokenAddress === pool && movement.toAddress === recipient);
      draft(
        "manual_pool_deposit_router",
        pool,
        minted.filter((movement) => movement.tokenAddress === pool),
        pair.map((token) => ({ direction: "out" as const, token, amount: total(received(pool, token)) })),
        foreign,
      );
      continue;
    }

    const pool = lower(params.pool);
    const burned = erc20.filter((movement) => movement.tokenAddress === pool && movement.movementKind === "burn");
    const paid = erc20.filter((movement) => movement.fromAddress === pool && movement.tokenAddress !== pool);
    if (burned.length === 0 || paid.length === 0) {
      if (!operation.mayHaveReverted) unexplained.push(operation);
      continue;
    }
    if (seen.has(`remove:${pool}`)) continue;
    seen.add(`remove:${pool}`);
    const delivered = !input.sentOutside || paid.every((movement) => movement.direction === "in");
    const tokens = delivered ? [...new Set(paid.map((movement) => movement.tokenAddress!))] : [];
    draft(
      "manual_pool_withdraw_router",
      pool,
      // The wallet hands its shares to the pool, which burns them.
      [...burned, ...erc20.filter((movement) => movement.tokenAddress === pool && movement.toAddress === pool && walletSide(movement))],
      tokens.map((token) => ({
        direction: "in" as const,
        token,
        amount: total(paid.filter((movement) => movement.tokenAddress === token)),
      })),
      false,
    );
  }
  return { drafts, pools, unexplained };
}
