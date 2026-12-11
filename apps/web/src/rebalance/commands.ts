/**
 * Metarouter command plan of a rebalance (fase 8, F8-T3). Calldata is encoded with the same `METAROUTER_COMMANDS`
 * table the classifier decodes with, and every plan must decode back, through the classifier's own decoder, to
 * exactly the operations it was built from; otherwise it is not signed.
 *
 * Command semantics, from the verified Metarouter source (docs/aero-migration/fases/fase-8-rebalanceo.md, F8-T1):
 * `UNSTAKE_GAUGE` withdraws through `gauge.withdrawFrom`, which pays the position's accrued AERO to the wallet
 * (to the router only with claim approval, which this plan never asks for); its boolean `allowPenalty` is ignored
 * by CL gauges and always false here. `DECREASE_CL_LIQUIDITY`'s boolean reads the live liquidity and removes all of
 * it. The router returns every tracked token to the signer at the end and reverts if it still holds a position.
 * `STAKE_GAUGE` with id 0 stakes the position minted earlier in the same batch.
 */
import { encodeAbiParameters, encodeFunctionData, parseAbi, type Hex } from "viem";

import { METAROUTER_COMMANDS } from "@/server/protocols/aero/metarouterCommands";
import { decodeMetarouterExecute, flattenMetarouterOperations } from "@/server/protocols/aero/metarouterDecoder";

import { PIPS } from "./amounts";

const EXECUTE_ABI = parseAbi(["function execute(bytes commands, bytes[] inputs, uint256 deadline) payable"]);
const MAX_UINT128 = (1n << 128n) - 1n;

export type RebalanceOp =
  | { name: "UNSTAKE_GAUGE"; gauge: string; tokenId: bigint }
  | { name: "DECREASE_CL_LIQUIDITY"; factory: string; tokenId: bigint; liquidity: bigint; amount0Min: bigint; amount1Min: bigint; deadline: bigint }
  | { name: "COLLECT_CL_FEES"; factory: string; tokenId: bigint; recipient: string }
  | { name: "BURN_CL_POSITION"; factory: string; tokenId: bigint }
  | { name: "FUND_ERC20"; token: string; amount: bigint }
  | { name: "CL_SWAP_EXACT_IN"; pool: string; tokenIn: string; sharePips: bigint; minAmountOut: bigint; recipient: string }
  | {
    name: "MINT_CL_POSITION";
    factory: string;
    token0: string;
    token1: string;
    tickSpacing: number;
    tickLower: number;
    tickUpper: number;
    amount0Min: bigint;
    amount1Min: bigint;
    recipient: string;
    deadline: bigint;
  }
  | { name: "STAKE_GAUGE"; gauge: string; tokenId: bigint };

export type RebalanceOpName = RebalanceOp["name"];

/** The only commands a rebalance plan may contain. */
export const REBALANCE_COMMANDS: readonly RebalanceOpName[] = [
  "UNSTAKE_GAUGE",
  "DECREASE_CL_LIQUIDITY",
  "COLLECT_CL_FEES",
  "BURN_CL_POSITION",
  "FUND_ERC20",
  "CL_SWAP_EXACT_IN",
  "MINT_CL_POSITION",
  "STAKE_GAUGE",
];

const tokenIdPayload = (tokenId: bigint) => encodeAbiParameters([{ type: "uint256" }], [tokenId]);

/** Arguments of an operation in the shape the decoder returns them (input name → value). */
function argsOf(op: RebalanceOp): Record<string, unknown> {
  switch (op.name) {
    case "UNSTAKE_GAUGE":
      return { gauge: op.gauge, payload: tokenIdPayload(op.tokenId), allowPenalty: false };
    case "DECREASE_CL_LIQUIDITY":
      return {
        factory: op.factory,
        params: { tokenId: op.tokenId, liquidity: op.liquidity, amount0Min: op.amount0Min, amount1Min: op.amount1Min, deadline: op.deadline },
        decreaseAllLiquidity: true,
      };
    case "COLLECT_CL_FEES":
      return { factory: op.factory, params: { tokenId: op.tokenId, recipient: op.recipient, amount0Max: MAX_UINT128, amount1Max: MAX_UINT128 } };
    case "BURN_CL_POSITION":
      return { factory: op.factory, tokenId: op.tokenId };
    case "FUND_ERC20":
      return { token: op.token, spend: { mode: 0, value: op.amount } };
    case "CL_SWAP_EXACT_IN":
      return {
        params: {
          pools: [op.pool],
          tokenIn: op.tokenIn,
          amountIn: { mode: 1, value: op.sharePips },
          payerIsUser: false,
          minAmountOut: op.minAmountOut,
          recipient: op.recipient,
        },
      };
    case "MINT_CL_POSITION":
      return {
        params: {
          factory: op.factory,
          token0: op.token0,
          token1: op.token1,
          tickSpacing: op.tickSpacing,
          tickLower: op.tickLower,
          tickUpper: op.tickUpper,
          spend0: { mode: 1, value: PIPS },
          spend1: { mode: 1, value: PIPS },
          payerIsUser0: false,
          payerIsUser1: false,
          amount0Min: op.amount0Min,
          amount1Min: op.amount1Min,
          recipient: op.recipient,
          sqrtPriceX96: 0n,
          deadline: op.deadline,
        },
      };
    case "STAKE_GAUGE":
      return { gauge: op.gauge, payload: tokenIdPayload(op.tokenId) };
  }
}

function commandIdOf(name: RebalanceOpName) {
  const entry = Object.entries(METAROUTER_COMMANDS).find(([, command]) => command.name === name);
  if (!entry) throw new Error(`UNKNOWN_COMMAND:${name}`);
  return { id: Number(entry[0]), inputs: entry[1].inputs };
}

export function encodeRebalanceOp(op: RebalanceOp): { commandByte: number; input: Hex } {
  const { id, inputs } = commandIdOf(op.name);
  const args = argsOf(op);
  return { commandByte: id, input: encodeAbiParameters(inputs, inputs.map((input) => args[input.name as string]) as never) };
}

export function encodeRebalanceExecute(ops: readonly RebalanceOp[], deadline: bigint): Hex {
  const encoded = ops.map(encodeRebalanceOp);
  const commands = `0x${encoded.map((entry) => entry.commandByte.toString(16).padStart(2, "0")).join("")}` as Hex;
  return encodeFunctionData({ abi: EXECUTE_ABI, functionName: "execute", args: [commands, encoded.map((entry) => entry.input), deadline] });
}

/** Comparable form: lowercase hex, bigint and numbers as decimal strings. */
function normalize(value: unknown): unknown {
  if (typeof value === "string") return value.startsWith("0x") ? value.toLowerCase() : value;
  if (typeof value === "bigint" || typeof value === "number") return value.toString();
  if (Array.isArray(value)) return value.map(normalize);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).sort(([left], [right]) => left.localeCompare(right)).map(([key, entry]) => [key, normalize(entry)]));
  }
  return value;
}

export type RoundTripResult =
  | { ok: true }
  | { ok: false; reason: "NOT_DECODED" | "DEADLINE_MISMATCH" | "LENGTH_MISMATCH" | "OPERATION_MISMATCH" };

/** Decodes the calldata with the classifier's decoder and requires exactly the planned operations. */
export function verifyRebalanceRoundTrip(calldata: Hex, ops: readonly RebalanceOp[], deadline: bigint): RoundTripResult {
  const decoded = decodeMetarouterExecute(calldata);
  if (decoded.status !== "decoded") return { ok: false, reason: "NOT_DECODED" };
  if (decoded.deadline !== deadline) return { ok: false, reason: "DEADLINE_MISMATCH" };
  const flat = flattenMetarouterOperations(decoded.operations);
  if (flat.length !== ops.length) return { ok: false, reason: "LENGTH_MISMATCH" };
  const same = flat.every((operation, index) => operation.status === "decoded"
    && !operation.allowRevert
    && operation.name === ops[index].name
    && JSON.stringify(normalize(operation.args)) === JSON.stringify(normalize(argsOf(ops[index]))));
  return same ? { ok: true } : { ok: false, reason: "OPERATION_MISMATCH" };
}

export type BuildRebalanceInput = {
  metarouter: string;
  clFactory: string;
  wallet: string;
  position: { tokenId: bigint; liquidity: bigint; gauge: string | null; staked: boolean };
  exitMinimums: { amount0Min: bigint; amount1Min: bigint };
  funds: ReadonlyArray<{ token: string; amount: bigint }>;
  swap: { pool: string; tokenIn: string; sharePips: bigint; minAmountOut: bigint } | null;
  mint: { token0: string; token1: string; tickSpacing: number; tickLower: number; tickUpper: number; amount0Min: bigint; amount1Min: bigint };
  stakeNewPosition: boolean;
  deadline: bigint;
};

/**
 * The batch: unstake when staked (pays the AERO), remove all liquidity, collect into the router, burn the empty
 * NFT, fund the chosen wallet balances, swap to the new proportion, mint with everything the router holds, and
 * stake the new position (id 0) when asked. The router returns the leftovers to the signer.
 */
/**
 * The exit alone: unstake when staked, remove all liquidity, collect into the router and burn. Simulated by itself
 * it shows what the router will hold before the swap, pending fees included.
 */
export function buildExitOps(input: Pick<BuildRebalanceInput, "metarouter" | "clFactory" | "position" | "exitMinimums" | "deadline">): RebalanceOp[] {
  const { position, clFactory: factory, metarouter, deadline } = input;
  if (position.staked && !position.gauge) throw new Error("NO_GAUGE");
  const ops: RebalanceOp[] = [];
  if (position.staked && position.gauge) ops.push({ name: "UNSTAKE_GAUGE", gauge: position.gauge, tokenId: position.tokenId });
  ops.push(
    { name: "DECREASE_CL_LIQUIDITY", factory, tokenId: position.tokenId, liquidity: position.liquidity, ...input.exitMinimums, deadline },
    { name: "COLLECT_CL_FEES", factory, tokenId: position.tokenId, recipient: metarouter },
    { name: "BURN_CL_POSITION", factory, tokenId: position.tokenId },
  );
  return ops;
}

export function buildRebalanceOps(input: BuildRebalanceInput): RebalanceOp[] {
  const { position, clFactory: factory, metarouter, deadline } = input;
  if (input.stakeNewPosition && !position.gauge) throw new Error("NO_GAUGE");

  const ops = buildExitOps(input);
  for (const fund of input.funds) {
    if (fund.amount > 0n) ops.push({ name: "FUND_ERC20", token: fund.token, amount: fund.amount });
  }
  if (input.swap) ops.push({ name: "CL_SWAP_EXACT_IN", ...input.swap, recipient: metarouter });
  ops.push({
    name: "MINT_CL_POSITION",
    factory,
    ...input.mint,
    recipient: input.stakeNewPosition ? metarouter : input.wallet,
    deadline,
  });
  if (input.stakeNewPosition && position.gauge) ops.push({ name: "STAKE_GAUGE", gauge: position.gauge, tokenId: 0n });
  return ops;
}
