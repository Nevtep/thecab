/**
 * Basic (volatile or stable) pool liquidity inside a Metarouter batch (S10).
 *
 * The pool is its own share token. An add names only the pair, so the pool is
 * the one contract that minted shares and received both tokens; a remove names
 * the pool. Each operation owns one share mint or burn of that pool, in order:
 * an add also owns the pair the pool received before its mint, a remove what the
 * pool paid out after its burn. When mints or burns do not match the operations,
 * nothing is booked. A deposit is the wallet's only when its shares end in the
 * wallet or in a gauge the batch stakes into.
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
/** Where a pool locks its minimum liquidity: nobody's shares. */
const SHARE_SINKS = new Set([ZERO_ADDRESS, "0x0000000000000000000000000000000000000001"]);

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
  const unexplain = (operation: MetarouterOperation) => {
    if (!operation.mayHaveReverted) unexplained.push(operation);
  };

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
      metadata: {
        sourceSurface: "deposit",
        // The shares this operation minted or burned: what deposit accounting counts to close the deposit.
        ...(foreign ? {} : { ...basicAmmIdentity(input.chainId, pool, null), poolShareAmountRaw: shares[0]!.amountRaw }),
      },
    });
  };

  const minted = erc20.filter((movement) => movement.movementKind === "mint" && !SHARE_SINKS.has(movement.toAddress ?? ""));
  /** Share mints and burns of a pool, in execution order. */
  const shareEvents = (pool: string) => erc20
    .filter((movement) => movement.tokenAddress === pool
      && (movement.movementKind === "burn" || minted.includes(movement)))
    .sort((left, right) => logIndexOf(left) - logIndexOf(right));
  /** Log range between a share event and its neighbours of the same pool. */
  const neighbours = (pool: string, share: Movement) => {
    const events = shareEvents(pool);
    const index = events.indexOf(share);
    return {
      after: index > 0 ? logIndexOf(events[index - 1]!) : -1,
      before: index + 1 < events.length ? logIndexOf(events[index + 1]!) : Number.MAX_SAFE_INTEGER,
    };
  };
  const within = (movement: Movement, from: number, to: number) => logIndexOf(movement) > from && logIndexOf(movement) < to;

  /** Whether the shares of a mint end with the wallet or staked for it. */
  const endsWithWallet = (pool: string, share: Movement) => {
    const holder = share.toAddress ?? "";
    if (input.stakeGauges.has(holder)) return true;
    if (holder !== input.wallet && holder !== METAROUTER_ADDRESS) return false;
    const all = erc20.filter((movement) => movement.tokenAddress === pool);
    const leaves = (from: string) => all.filter((movement) => movement.fromAddress === from
      && movement.movementKind !== "burn" && movement.toAddress !== pool && !input.stakeGauges.has(movement.toAddress ?? ""));
    const escaped = [input.wallet, METAROUTER_ADDRESS].some((from) => leaves(from)
      .some((movement) => movement.toAddress !== input.wallet && movement.toAddress !== METAROUTER_ADDRESS));
    const keptByRouter = total(all.filter((movement) => movement.toAddress === METAROUTER_ADDRESS))
      > total(all.filter((movement) => movement.fromAddress === METAROUTER_ADDRESS));
    if (!escaped && !keptByRouter) return true;
    // Shares minted straight to the wallet stay its own unless it sent shares away.
    return holder === input.wallet && leaves(input.wallet).length === 0;
  };

  /** Operations of one kind on one pool: they share its mints or burns. */
  const groups = new Map<string, { name: string; pool: string; operations: MetarouterOperation[] }>();
  for (const operation of input.operations) {
    if (operation.operationClass !== "v2_liquidity" || !operation.args) continue;
    const params = paramsOf(operation);
    let pool: string | null;
    if (operation.name === "ADD_LIQUIDITY") {
      const pair = [lower(params.tokenA), lower(params.tokenB)];
      const candidates = [...new Set(minted.map((movement) => movement.tokenAddress!))]
        .filter((candidate) => pair.every((token) => erc20.some((movement) => movement.tokenAddress === token && movement.toAddress === candidate)));
      pool = candidates.length === 1 ? candidates[0]! : null;
    } else {
      pool = lower(params.pool);
    }
    if (!pool) {
      unexplain(operation);
      continue;
    }
    const key = `${operation.name}:${pool}`;
    const group = groups.get(key) ?? { name: operation.name!, pool, operations: [] };
    group.operations.push(operation);
    groups.set(key, group);
  }

  for (const { name, pool, operations } of groups.values()) {
    const add = name === "ADD_LIQUIDITY";
    const shares = shareEvents(pool).filter((movement) => (movement.movementKind === "burn") !== add);
    const required = operations.filter((operation) => !operation.mayHaveReverted);
    const ran = shares.length === required.length ? required : shares.length === operations.length ? operations : null;
    if (!ran) {
      // Which operation moved what cannot be told, so none is booked to the deposit.
      if (shares.length === 0) required.forEach(unexplain);
      else unexplained.push(...operations);
      continue;
    }
    for (const [index, operation] of ran.entries()) {
      const share = shares[index]!;
      const { after, before } = neighbours(pool, share);
      if (add) {
        const params = paramsOf(operation);
        const pair = [lower(params.tokenA), lower(params.tokenB)];
        const received = pair.map((token) => erc20.filter((movement) => movement.tokenAddress === token
          && movement.toAddress === pool && within(movement, after, logIndexOf(share))));
        if (received.some((movements) => movements.length === 0)) {
          unexplain(operation);
          continue;
        }
        draft(
          "manual_pool_deposit_router",
          pool,
          [share],
          pair.map((token, side) => ({ direction: "out" as const, token, amount: total(received[side]!) })),
          !endsWithWallet(pool, share),
        );
        continue;
      }
      const paid = erc20.filter((movement) => movement.fromAddress === pool && movement.tokenAddress !== pool
        && within(movement, logIndexOf(share), before));
      if (paid.length === 0) {
        unexplain(operation);
        continue;
      }
      const delivered = !input.sentOutside || paid.every((movement) => movement.direction === "in");
      const tokens = delivered ? [...new Set(paid.map((movement) => movement.tokenAddress!))] : [];
      draft(
        "manual_pool_withdraw_router",
        pool,
        // The wallet hands its shares to the pool, which burns them.
        [share, ...erc20.filter((movement) => movement.tokenAddress === pool && movement.toAddress === pool
          && walletSide(movement) && within(movement, after, logIndexOf(share)))],
        tokens.map((token) => ({
          direction: "in" as const,
          token,
          amount: total(paid.filter((movement) => movement.tokenAddress === token)),
        })),
        false,
      );
    }
  }
  return { drafts, pools, unexplained };
}
