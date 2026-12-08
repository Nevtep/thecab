/**
 * Pure decoder for Metarouter `execute(bytes,bytes[],uint256)` calldata.
 *
 * It describes what the batch requested, not what happened: amounts and effects
 * come from the receipt logs. The caller must check the target address.
 */
import { type AbiParameter, type Hex, decodeAbiParameters, decodeFunctionData, hexToBytes, parseAbi } from "viem";

import {
  COMMAND_TYPE_MASK,
  FLAG_ALLOW_REVERT,
  METAROUTER_COMMANDS,
  type MetarouterOperationClass,
} from "@/server/protocols/aero/metarouterCommands";

const EXECUTE_ABI = parseAbi(["function execute(bytes commands, bytes[] inputs, uint256 deadline) payable"]);
const EXECUTE_SELECTOR = "0x3593564c";

export type MetarouterOperation = {
  /** Position in the batch; sub plan operations append their own index. */
  path: number[];
  commandByte: number;
  commandId: number;
  allowRevert: boolean;
  /** True when this operation or an enclosing sub plan may revert silently. */
  mayHaveReverted: boolean;
  name: string | null;
  operationClass: MetarouterOperationClass | null;
  status: "decoded" | "unresolved";
  unresolvedReason: "unknown_command" | "input_decode_failed" | "length_mismatch" | null;
  args: Record<string, unknown> | null;
  /** Token id 0 means "the NFT produced earlier in this batch"; resolve it from logs. */
  tokenIdFromBatch: boolean;
  rawInput: Hex;
  operations: MetarouterOperation[];
};

export type MetarouterDecodeResult =
  | { status: "decoded"; deadline: bigint; operations: MetarouterOperation[] }
  | { status: "unresolved"; reason: "not_execute" | "malformed_calldata" | "length_mismatch" };

/** Commands whose token id 0 refers to the in-flight NFT. */
const IN_FLIGHT_TOKEN_ID_COMMANDS = new Set([
  "INCREASE_CL_LIQUIDITY",
  "DECREASE_CL_LIQUIDITY",
  "COLLECT_CL_FEES",
  "BURN_CL_POSITION",
  "DEPOSIT_RELAY",
  "TRANSFER_NFT",
]);

function decodeArgs(inputs: readonly AbiParameter[], data: Hex) {
  try {
    const values = decodeAbiParameters(inputs, data) as readonly unknown[];
    return Object.fromEntries(inputs.map((input, index) => [input.name as string, values[index]]));
  } catch {
    return null;
  }
}

function usesInFlightToken(name: string, args: Record<string, unknown>) {
  if (!IN_FLIGHT_TOKEN_ID_COMMANDS.has(name)) return false;
  const params = args.params as { tokenId?: bigint } | undefined;
  return (params?.tokenId ?? args.tokenId) === BigInt(0);
}

function decodeOperation(commandByte: number, rawInput: Hex, path: number[], tolerated: boolean): MetarouterOperation {
  const commandId = commandByte & COMMAND_TYPE_MASK;
  const allowRevert = (commandByte & FLAG_ALLOW_REVERT) !== 0;
  const command = METAROUTER_COMMANDS[commandId];
  const operation: MetarouterOperation = {
    path,
    commandByte,
    commandId,
    allowRevert,
    mayHaveReverted: tolerated || allowRevert,
    name: command?.name ?? null,
    operationClass: command?.operationClass ?? null,
    status: "unresolved",
    unresolvedReason: "unknown_command",
    args: null,
    tokenIdFromBatch: false,
    rawInput,
    operations: [],
  };
  if (!command) return operation;

  const args = decodeArgs(command.inputs, rawInput);
  if (!args) return { ...operation, unresolvedReason: "input_decode_failed" };

  const decoded: MetarouterOperation = {
    ...operation,
    status: "decoded",
    unresolvedReason: null,
    args,
    tokenIdFromBatch: usesInFlightToken(command.name, args),
  };
  if (command.operationClass !== "sub_plan") return decoded;

  const children = decodeCommands(args.commands as Hex, args.inputs as readonly Hex[], path, decoded.mayHaveReverted);
  return children
    ? { ...decoded, operations: children }
    : { ...decoded, status: "unresolved", unresolvedReason: "length_mismatch" };
}

function decodeCommands(commands: Hex, inputs: readonly Hex[], parentPath: number[], tolerated: boolean) {
  const bytes = commands === "0x" ? [] : Array.from(hexToBytes(commands));
  if (bytes.length !== inputs.length) return null;
  return bytes.map((byte, index) => decodeOperation(byte, inputs[index], [...parentPath, index], tolerated));
}

export function decodeMetarouterExecute(data: Hex): MetarouterDecodeResult {
  if (!data.toLowerCase().startsWith(EXECUTE_SELECTOR)) {
    return { status: "unresolved", reason: "not_execute" };
  }

  let call: readonly [Hex, readonly Hex[], bigint];
  try {
    call = decodeFunctionData({ abi: EXECUTE_ABI, data }).args;
  } catch {
    return { status: "unresolved", reason: "malformed_calldata" };
  }

  const [commands, inputs, deadline] = call;
  const operations = decodeCommands(commands, inputs, [], false);
  return operations
    ? { status: "decoded", deadline, operations }
    : { status: "unresolved", reason: "length_mismatch" };
}

/** Every operation of the batch in execution order, sub plans before their children. */
export function flattenMetarouterOperations(operations: readonly MetarouterOperation[]): MetarouterOperation[] {
  return operations.flatMap((operation) => [operation, ...flattenMetarouterOperations(operation.operations)]);
}
