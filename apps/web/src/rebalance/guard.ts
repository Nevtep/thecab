/**
 * Whitelist every transaction must pass before The Cab asks the wallet to sign it (fase 8): the target is a contract
 * of the chain's registry (Metarouter, position manager), the gauge validated for the position, or a token of the
 * plan; each target accepts only its own selectors, and every permission goes to the Metarouter. An `execute` may
 * carry only the rebalance commands, with the router or the wallet as recipients.
 */
import { decodeFunctionData, parseAbi, type Hex } from "viem";

import type { RebalanceChain } from "@/chains/rebalance";
import { decodeMetarouterExecute, flattenMetarouterOperations } from "@/server/protocols/aero/metarouterDecoder";

import { REBALANCE_COMMANDS, type RebalanceOpName } from "./commands";

const PERMISSION_ABI = parseAbi([
  "function approve(address spender, uint256 amount)",
  "function setApprovalForAll(address operator, bool approved)",
]);
const SELECTORS = { execute: "0x3593564c", approve: "0x095ea7b3", setApprovalForAll: "0xa22cb465" } as const;

export type SignableTx = { to: string; data: Hex; value: bigint };
export type GuardContext = { chain: RebalanceChain; wallet: string; gauge: string | null; tokens: readonly string[] };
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
      | "FACTORY_NOT_ALLOWED";
  };

const lower = (value: unknown) => String(value).toLowerCase();
const refuse = (reason: Extract<GuardResult, { ok: false }>["reason"]): GuardResult => ({ ok: false, reason });

function guardPermission(tx: SignableTx, kind: "approve_token" | "approve_position" | "approve_gauge", context: GuardContext): GuardResult {
  const selector = kind === "approve_gauge" ? SELECTORS.setApprovalForAll : SELECTORS.approve;
  if (!tx.data.toLowerCase().startsWith(selector)) return refuse("SELECTOR_NOT_ALLOWED");
  const { args } = decodeFunctionData({ abi: PERMISSION_ABI, data: tx.data });
  if (lower(args[0]) !== lower(context.chain.metarouter)) return refuse("SPENDER_NOT_ALLOWED");
  if (kind === "approve_gauge" && args[1] !== true) return refuse("SPENDER_NOT_ALLOWED");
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

  for (const operation of flattenMetarouterOperations(decoded.operations)) {
    if (operation.status !== "decoded" || operation.allowRevert || !REBALANCE_COMMANDS.includes(operation.name as RebalanceOpName)) {
      return refuse("COMMAND_NOT_ALLOWED");
    }
    const args = operation.args as Args;
    const params = args.params ?? {};
    switch (operation.name as RebalanceOpName) {
      case "UNSTAKE_GAUGE":
        if (args.allowPenalty !== false) return refuse("COMMAND_NOT_ALLOWED");
        if (lower(args.gauge) !== gauge) return refuse("GAUGE_NOT_ALLOWED");
        break;
      case "STAKE_GAUGE":
        if (lower(args.gauge) !== gauge) return refuse("GAUGE_NOT_ALLOWED");
        break;
      case "DECREASE_CL_LIQUIDITY":
      case "BURN_CL_POSITION":
        if (lower(args.factory) !== factory) return refuse("FACTORY_NOT_ALLOWED");
        break;
      case "COLLECT_CL_FEES":
        if (lower(args.factory) !== factory) return refuse("FACTORY_NOT_ALLOWED");
        if (lower(params.recipient) !== router) return refuse("RECIPIENT_NOT_ALLOWED");
        break;
      case "FUND_ERC20":
        if (!tokens.has(lower(args.token))) return refuse("TOKEN_NOT_ALLOWED");
        break;
      case "CL_SWAP_EXACT_IN":
        if (params.payerIsUser !== false) return refuse("COMMAND_NOT_ALLOWED");
        if (!tokens.has(lower(params.tokenIn))) return refuse("TOKEN_NOT_ALLOWED");
        if (lower(params.recipient) !== router) return refuse("RECIPIENT_NOT_ALLOWED");
        break;
      case "MINT_CL_POSITION":
        if (lower(params.factory) !== factory) return refuse("FACTORY_NOT_ALLOWED");
        if (params.payerIsUser0 !== false || params.payerIsUser1 !== false || params.sqrtPriceX96 !== 0n) return refuse("COMMAND_NOT_ALLOWED");
        if (!tokens.has(lower(params.token0)) || !tokens.has(lower(params.token1))) return refuse("TOKEN_NOT_ALLOWED");
        if (![router, lower(context.wallet)].includes(lower(params.recipient))) return refuse("RECIPIENT_NOT_ALLOWED");
        break;
    }
  }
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
