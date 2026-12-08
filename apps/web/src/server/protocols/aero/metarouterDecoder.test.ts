import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";

import { type Abi, type Hex, encodeAbiParameters, encodeFunctionData, parseAbiParameters, toFunctionSelector } from "viem";

import {
  COMMAND_TYPE_MASK,
  FLAG_ALLOW_REVERT,
  METAROUTER_COMMANDS,
} from "@/server/protocols/aero/metarouterCommands";
import {
  decodeMetarouterExecute,
  flattenMetarouterOperations,
} from "@/server/protocols/aero/metarouterDecoder";

// No full Metarouter transaction hash is recorded in the repository, so every
// calldata below is SYNTHETIC: built from the tuples of the verified source.

const abi = (
  JSON.parse(
    readFileSync(
      resolve(process.cwd(), "../../docs/api-research/abis/base-8453/0x0fef9e88a7b76bcdbf451780c6774fe32965ee98.json"),
      "utf8",
    ),
  ) as { abi: Abi }
).abi;

const TOKEN = "0x1111111111111111111111111111111111111111";
const OTHER = "0x2222222222222222222222222222222222222222";

const execute = (commands: Hex, inputs: Hex[]) =>
  encodeFunctionData({ abi, functionName: "execute", args: [commands, inputs, BigInt(123)] });

const sweepInput = encodeAbiParameters(parseAbiParameters("address, address, uint256"), [TOKEN, OTHER, BigInt(5)]);

function decodeOk(data: Hex) {
  const result = decodeMetarouterExecute(data);
  assert.equal(result.status, "decoded");
  if (result.status !== "decoded") throw new Error("unreachable");
  return result;
}

test("the command table carries the ids and flags of the verified source", () => {
  assert.equal(FLAG_ALLOW_REVERT, 0x80);
  assert.equal(COMMAND_TYPE_MASK, 0x7f);
  const table = Object.fromEntries(
    Object.entries(METAROUTER_COMMANDS).map(([id, command]) => [command.name, Number(id)]),
  );
  assert.deepEqual(table, {
    CL_SWAP_EXACT_IN: 0x00,
    CL_SWAP_EXACT_OUT: 0x01,
    SWEEP: 0x04,
    TRANSFER: 0x05,
    V2_SWAP_EXACT_IN: 0x08,
    V2_SWAP_EXACT_OUT: 0x09,
    WRAP_ETH: 0x0b,
    UNWRAP_WETH: 0x0c,
    BALANCE_CHECK: 0x0e,
    FUND_ERC20: 0x0f,
    BRIDGE_TOKEN: 0x12,
    EXECUTE_CROSS_CHAIN: 0x13,
    REDEEM: 0x14,
    EXECUTE_SUB_PLAN: 0x21,
    ADD_LIQUIDITY: 0x22,
    REMOVE_LIQUIDITY: 0x23,
    MINT_CL_POSITION: 0x24,
    INCREASE_CL_LIQUIDITY: 0x25,
    DECREASE_CL_LIQUIDITY: 0x26,
    COLLECT_CL_FEES: 0x27,
    BURN_CL_POSITION: 0x28,
    STAKE_GAUGE: 0x29,
    UNSTAKE_GAUGE: 0x2a,
    CLAIM_GAUGE_REWARDS: 0x2d,
    CLAIM_V2_POOL_FEES: 0x2f,
    CREATE_STAKE: 0x30,
    DEPOSIT_RELAY: 0x32,
    TRANSFER_NFT: 0x34,
  });
});

test("the execute selector matches the verified ABI", () => {
  assert.equal(toFunctionSelector("execute(bytes,bytes[],uint256)"), "0x3593564c");
  assert.equal(execute("0x04", [sweepInput]).slice(0, 10), "0x3593564c");
});

test("every command decodes an encoding of its own tuple", () => {
  for (const [id, command] of Object.entries(METAROUTER_COMMANDS)) {
    if (command.name === "EXECUTE_SUB_PLAN") continue;
    const zero = (param: { type: string; components?: readonly unknown[] }): unknown => {
      if (param.type === "tuple") return (param.components as Array<{ type: string }>).map(zero);
      if (param.type.endsWith("[]")) return [];
      if (param.type === "address") return TOKEN;
      if (param.type === "bool") return false;
      if (param.type === "bytes32") return `0x${"00".repeat(32)}`;
      if (param.type === "bytes") return "0x";
      return param.type.endsWith("int8") || param.type.endsWith("int24") || param.type.endsWith("int32") ? 0 : BigInt(0);
    };
    const toValue = (param: { type: string; components?: readonly { type: string; name?: string }[] }): unknown =>
      param.type === "tuple"
        ? Object.fromEntries((param.components ?? []).map((child) => [child.name, toValue(child)]))
        : zero(param);
    const input = encodeAbiParameters(command.inputs, command.inputs.map((param) => toValue(param)) as never);
    const byte = `0x${Number(id).toString(16).padStart(2, "0")}` as Hex;
    const [operation] = decodeOk(execute(byte, [input])).operations;
    assert.equal(operation.status, "decoded", command.name);
    assert.equal(operation.name, command.name);
  }
});

test("operations keep their order and the allow-revert flag", () => {
  const mint = encodeAbiParameters(
    parseAbiParameters(
      "(address factory, address token0, address token1, int24 tickSpacing, int24 tickLower, int24 tickUpper, (uint8 mode, uint256 value) spend0, (uint8 mode, uint256 value) spend1, bool payerIsUser0, bool payerIsUser1, uint256 amount0Min, uint256 amount1Min, address recipient, uint160 sqrtPriceX96, uint256 deadline)",
    ),
    [
      {
        factory: OTHER,
        token0: TOKEN,
        token1: OTHER,
        tickSpacing: 100,
        tickLower: -198700,
        tickUpper: -198000,
        spend0: { mode: 0, value: BigInt(7) },
        spend1: { mode: 1, value: BigInt(8) },
        payerIsUser0: true,
        payerIsUser1: false,
        amount0Min: BigInt(1),
        amount1Min: BigInt(2),
        recipient: OTHER,
        sqrtPriceX96: BigInt(0),
        deadline: BigInt(9),
      },
    ],
  );
  const result = decodeOk(execute("0x24a8", [mint, encodeAbiParameters(parseAbiParameters("address, uint256"), [TOKEN, BigInt(0)])]));
  assert.equal(result.deadline, BigInt(123));
  const [first, second] = result.operations;
  assert.equal(first.name, "MINT_CL_POSITION");
  assert.equal(first.operationClass, "cl_position");
  assert.equal(first.allowRevert, false);
  const params = first.args?.params as { tickLower: number; spend1: { mode: number; value: bigint } };
  assert.equal(params.tickLower, -198700);
  assert.deepEqual(params.spend1, { mode: 1, value: BigInt(8) });
  assert.equal(second.name, "BURN_CL_POSITION");
  assert.equal(second.commandByte, 0xa8);
  assert.equal(second.commandId, 0x28);
  assert.equal(second.allowRevert, true);
  assert.equal(second.mayHaveReverted, true);
  assert.equal(second.tokenIdFromBatch, true);
});

test("sub plans are decoded recursively and inherit the revert tolerance", () => {
  const inner = encodeAbiParameters(parseAbiParameters("bytes, bytes[]"), ["0x04", [sweepInput]]);
  const middle = encodeAbiParameters(parseAbiParameters("bytes, bytes[]"), ["0x0421", [sweepInput, inner]]);
  const result = decodeOk(execute("0xa104", [middle, sweepInput]));
  assert.deepEqual(
    flattenMetarouterOperations(result.operations).map((op) => [op.path.join("."), op.name, op.mayHaveReverted]),
    [
      ["0", "EXECUTE_SUB_PLAN", true],
      ["0.0", "SWEEP", true],
      ["0.1", "EXECUTE_SUB_PLAN", true],
      ["0.1.0", "SWEEP", true],
      ["1", "SWEEP", false],
    ],
  );
});

test("an unknown command stays unresolved and keeps its raw input", () => {
  const [unknown, known] = decodeOk(execute("0x7e04", ["0xdeadbeef", sweepInput])).operations;
  assert.equal(unknown.status, "unresolved");
  assert.equal(unknown.unresolvedReason, "unknown_command");
  assert.equal(unknown.name, null);
  assert.equal(unknown.operationClass, null);
  assert.equal(unknown.args, null);
  assert.equal(unknown.rawInput, "0xdeadbeef");
  assert.equal(known.name, "SWEEP");
});

test("a known command with an undecodable input is unresolved, not guessed", () => {
  const [operation] = decodeOk(execute("0x24", ["0x01"])).operations;
  assert.equal(operation.name, "MINT_CL_POSITION");
  assert.equal(operation.status, "unresolved");
  assert.equal(operation.unresolvedReason, "input_decode_failed");
  assert.equal(operation.args, null);
});

test("calldata that is not a well formed execute call is unresolved", () => {
  assert.deepEqual(decodeMetarouterExecute("0x095ea7b3"), { status: "unresolved", reason: "not_execute" });
  assert.deepEqual(decodeMetarouterExecute("0x3593564c00"), { status: "unresolved", reason: "malformed_calldata" });
  assert.deepEqual(decodeMetarouterExecute(execute("0x0404", [sweepInput])), {
    status: "unresolved",
    reason: "length_mismatch",
  });
});
