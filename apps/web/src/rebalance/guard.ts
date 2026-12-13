/**
 * Whitelist every transaction must pass before The Cab asks the wallet to sign it (fase 8): the target is a contract
 * of the chain's registry (Metarouter, position manager), the gauge validated for the position, or a token of the
 * plan; each target accepts only its own selectors, and every permission goes to the Metarouter. An `execute` may
 * carry only the rebalance commands, each at most once (FUND_ERC20 once per token), with the router or the wallet as
 * recipients, minting exactly the reviewed range with the whole router balance, swapping exactly the plan's share and
 * with exactly the plan's minimums. The closing commands and one mint (and the stakes the plan asks for) must all be
 * there: a batch that only withdraws is not the reviewed rebalance.
 */
import { decodeAbiParameters, decodeFunctionData, parseAbi, type Hex } from "viem";

import type { RebalanceChain } from "@/chains/rebalance";
import { decodeMetarouterExecute, flattenMetarouterOperations } from "@/server/protocols/aero/metarouterDecoder";

import { REBALANCE_COMMANDS, type RebalanceOpName } from "./commands";

const PERMISSION_ABI = parseAbi([
  "function approve(address spender, uint256 amount)",
  "function setApprovalForAll(address operator, bool approved)",
]);
const SELECTORS = { execute: "0x3593564c", approve: "0x095ea7b3", setApprovalForAll: "0xa22cb465" } as const;

export type SignableTx = { to: string; data: Hex; value: bigint };
export type GuardContext = {
  chain: RebalanceChain;
  wallet: string;
  gauge: string | null;
  tokens: readonly string[];
  /** The pool the swap may use, the position being rebalanced and its pool's spacing. */
  pool: string;
  tokenId: bigint;
  tickSpacing: number;
  /** Exact amounts the wallet funds the batch with, by token; an allowance must match one. */
  fundAmounts: Readonly<Record<string, bigint>>;
  /** The range the user reviewed: the mint must use exactly these ticks. */
  range: { tickLower: number; tickUpper: number };
  /** The plan's slippage minimums; the calldata must carry these exact values. `swapOut` null: no swap allowed. */
  minimums: { exit0: bigint; exit1: bigint; swapOut: bigint | null; mint0: bigint; mint1: bigint };
  /** The plan's swap: its input token and the share of the router balance it is encoded with; null for no swap. */
  swap: { tokenIn: string; sharePips: bigint } | null;
  /** The position is staked (the batch must unstake it) and the new one is staked (the batch must stake it). */
  staked: boolean;
  stakeNew: boolean;
};
export type GuardResult =
  | { ok: true; kind: "execute" | "approve_token" | "approve_position" | "approve_gauge" }
  | {
    ok: false;
    reason:
      | "VALUE_NOT_ALLOWED"
      | "TARGET_NOT_ALLOWED"
      | "SELECTOR_NOT_ALLOWED"
      | "SPENDER_NOT_ALLOWED"
      | "NOT_DECODED"
      | "COMMAND_NOT_ALLOWED"
      | "RECIPIENT_NOT_ALLOWED"
      | "GAUGE_NOT_ALLOWED"
      | "TOKEN_NOT_ALLOWED"
      | "FACTORY_NOT_ALLOWED"
      | "AMOUNT_NOT_ALLOWED"
      | "POSITION_NOT_ALLOWED"
      | "POOL_NOT_ALLOWED"
      | "RANGE_NOT_ALLOWED"
      | "COMMAND_MISSING";
  };

const lower = (value: unknown) => String(value).toLowerCase();
const refuse = (reason: Extract<GuardResult, { ok: false }>["reason"]): GuardResult => ({ ok: false, reason });

function fundAmount(context: GuardContext, token: unknown) {
  const entry = Object.entries(context.fundAmounts).find(([address]) => lower(address) === lower(token));
  return entry ? entry[1] : null;
}

const ALL_PIPS = 1_000_000n;
const spendIs = (spend: unknown, mode: number, value: bigint) => {
  const entry = spend as { mode?: unknown; value?: unknown } | undefined;
  return Number(entry?.mode) === mode && entry?.value === value;
};

const payloadTokenId = (payload: unknown) => decodeAbiParameters([{ type: "uint256" }], payload as Hex)[0];

function guardPermission(tx: SignableTx, kind: "approve_token" | "approve_position" | "approve_gauge", context: GuardContext): GuardResult {
  const selector = kind === "approve_gauge" ? SELECTORS.setApprovalForAll : SELECTORS.approve;
  if (!tx.data.toLowerCase().startsWith(selector)) return refuse("SELECTOR_NOT_ALLOWED");
  const { args } = decodeFunctionData({ abi: PERMISSION_ABI, data: tx.data });
  if (lower(args[0]) !== lower(context.chain.metarouter)) return refuse("SPENDER_NOT_ALLOWED");
  if (kind === "approve_gauge" && args[1] !== true) return refuse("SPENDER_NOT_ALLOWED");
  if (kind === "approve_position" && args[1] !== context.tokenId) return refuse("POSITION_NOT_ALLOWED");
  if (kind === "approve_token" && args[1] !== fundAmount(context, tx.to)) return refuse("AMOUNT_NOT_ALLOWED");
  return { ok: true, kind };
}

type Args = Record<string, unknown> & { params?: Record<string, unknown> };

function guardExecute(data: Hex, context: GuardContext): GuardResult {
  const decoded = decodeMetarouterExecute(data);
  if (decoded.status !== "decoded") return refuse("NOT_DECODED");
  const router = lower(context.chain.metarouter);
  const factory = lower(context.chain.clFactory);
  const tokens = new Set(context.tokens.map(lower));
  const gauge = context.gauge ? lower(context.gauge) : null;

  const funded = new Set<string>();
  const seen = new Set<string>();
  for (const operation of flattenMetarouterOperations(decoded.operations)) {
    if (operation.status !== "decoded" || operation.allowRevert || !REBALANCE_COMMANDS.includes(operation.name as RebalanceOpName)) {
      return refuse("COMMAND_NOT_ALLOWED");
    }
    // A second swap or mint could move or lock the router's balance outside the reviewed plan.
    const name = operation.name as RebalanceOpName;
    if (name !== "FUND_ERC20") {
      if (seen.has(name)) return refuse("COMMAND_NOT_ALLOWED");
      seen.add(name);
    }
    const args = operation.args as Args;
    const params = args.params ?? {};
    switch (operation.name as RebalanceOpName) {
      case "UNSTAKE_GAUGE":
        if (!context.staked) return refuse("COMMAND_NOT_ALLOWED");
        if (args.allowPenalty !== false) return refuse("COMMAND_NOT_ALLOWED");
        if (lower(args.gauge) !== gauge) return refuse("GAUGE_NOT_ALLOWED");
        if (payloadTokenId(args.payload) !== context.tokenId) return refuse("POSITION_NOT_ALLOWED");
        break;
      case "STAKE_GAUGE":
        if (!context.stakeNew) return refuse("COMMAND_NOT_ALLOWED");
        if (lower(args.gauge) !== gauge) return refuse("GAUGE_NOT_ALLOWED");
        // 0 is the position minted in this batch.
        if (payloadTokenId(args.payload) !== 0n) return refuse("POSITION_NOT_ALLOWED");
        break;
      case "DECREASE_CL_LIQUIDITY":
        if (lower(args.factory) !== factory) return refuse("FACTORY_NOT_ALLOWED");
        if (params.tokenId !== context.tokenId) return refuse("POSITION_NOT_ALLOWED");
        if (params.amount0Min !== context.minimums.exit0 || params.amount1Min !== context.minimums.exit1) return refuse("AMOUNT_NOT_ALLOWED");
        break;
      case "BURN_CL_POSITION":
        if (lower(args.factory) !== factory) return refuse("FACTORY_NOT_ALLOWED");
        if (args.tokenId !== context.tokenId) return refuse("POSITION_NOT_ALLOWED");
        break;
      case "COLLECT_CL_FEES":
        if (lower(args.factory) !== factory) return refuse("FACTORY_NOT_ALLOWED");
        if (params.tokenId !== context.tokenId) return refuse("POSITION_NOT_ALLOWED");
        if (lower(params.recipient) !== router) return refuse("RECIPIENT_NOT_ALLOWED");
        break;
      case "FUND_ERC20": {
        if (!tokens.has(lower(args.token))) return refuse("TOKEN_NOT_ALLOWED");
        // Exact amounts only: mode 1 would spend a share of the whole wallet balance.
        const spend = args.spend as { mode?: unknown; value?: unknown } | undefined;
        if (spend?.mode !== 0 || spend.value !== fundAmount(context, args.token)) return refuse("AMOUNT_NOT_ALLOWED");
        // One pull per token: a repeated command would spend the reviewed amount twice.
        if (funded.has(lower(args.token))) return refuse("AMOUNT_NOT_ALLOWED");
        funded.add(lower(args.token));
        break;
      }
      case "CL_SWAP_EXACT_IN":
        if (params.payerIsUser !== false) return refuse("COMMAND_NOT_ALLOWED");
        if (!Array.isArray(params.pools) || params.pools.length !== 1 || lower(params.pools[0]) !== lower(context.pool)) return refuse("POOL_NOT_ALLOWED");
        if (!context.swap || context.minimums.swapOut === null) return refuse("COMMAND_NOT_ALLOWED");
        if (lower(params.tokenIn) !== lower(context.swap.tokenIn)) return refuse("TOKEN_NOT_ALLOWED");
        if (lower(params.recipient) !== router) return refuse("RECIPIENT_NOT_ALLOWED");
        // The share the plan quoted, as a share of the router balance (mode 1), not any other amount.
        if (!spendIs(params.amountIn, 1, context.swap.sharePips)) return refuse("AMOUNT_NOT_ALLOWED");
        if (params.minAmountOut !== context.minimums.swapOut) return refuse("AMOUNT_NOT_ALLOWED");
        break;
      case "MINT_CL_POSITION":
        if (lower(params.factory) !== factory) return refuse("FACTORY_NOT_ALLOWED");
        if (Number(params.tickSpacing) !== context.tickSpacing) return refuse("COMMAND_NOT_ALLOWED");
        if (params.payerIsUser0 !== false || params.payerIsUser1 !== false || params.sqrtPriceX96 !== 0n) return refuse("COMMAND_NOT_ALLOWED");
        if (!tokens.has(lower(params.token0)) || !tokens.has(lower(params.token1))) return refuse("TOKEN_NOT_ALLOWED");
        if (![router, lower(context.wallet)].includes(lower(params.recipient))) return refuse("RECIPIENT_NOT_ALLOWED");
        if (Number(params.tickLower) !== context.range.tickLower || Number(params.tickUpper) !== context.range.tickUpper) return refuse("RANGE_NOT_ALLOWED");
        if (params.amount0Min !== context.minimums.mint0 || params.amount1Min !== context.minimums.mint1) return refuse("AMOUNT_NOT_ALLOWED");
        // The whole router balance of both tokens, as the preview assumes.
        if (!spendIs(params.spend0, 1, ALL_PIPS) || !spendIs(params.spend1, 1, ALL_PIPS)) return refuse("AMOUNT_NOT_ALLOWED");
        break;
    }
  }
  const required: RebalanceOpName[] = ["DECREASE_CL_LIQUIDITY", "COLLECT_CL_FEES", "BURN_CL_POSITION", "MINT_CL_POSITION"];
  if (context.staked) required.push("UNSTAKE_GAUGE");
  if (context.stakeNew) required.push("STAKE_GAUGE");
  if (context.swap) required.push("CL_SWAP_EXACT_IN");
  if (required.some((name) => !seen.has(name))) return refuse("COMMAND_MISSING");
  return { ok: true, kind: "execute" };
}

export function guardRebalanceTx(tx: SignableTx, context: GuardContext): GuardResult {
  if (tx.value !== 0n) return refuse("VALUE_NOT_ALLOWED");
  const target = lower(tx.to);
  if (target === lower(context.chain.metarouter)) {
    return tx.data.toLowerCase().startsWith(SELECTORS.execute) ? guardExecute(tx.data, context) : refuse("SELECTOR_NOT_ALLOWED");
  }
  if (target === lower(context.chain.positionManager)) return guardPermission(tx, "approve_position", context);
  if (context.gauge && target === lower(context.gauge)) return guardPermission(tx, "approve_gauge", context);
  if (context.tokens.some((token) => lower(token) === target)) return guardPermission(tx, "approve_token", context);
  return refuse("TARGET_NOT_ALLOWED");
}
