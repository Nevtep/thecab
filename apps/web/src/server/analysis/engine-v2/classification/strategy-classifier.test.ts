import assert from "node:assert/strict";
import test from "node:test";
import { encodeFunctionData, toEventSelector } from "viem";

import type { AbiRegistryEntry } from "@/server/analysis/decoded-history";

import { classifyStrategyTransaction } from "./strategy-classifier";

const walletAddress = "0x0000000000000000000000000000000000000001";
const wrapper = "0x0000000000000000000000000000000000000002";
const abi = [{
  type: "function",
  name: "mint",
  stateMutability: "nonpayable",
  inputs: [],
  outputs: [],
}] as const;

test("classifyStrategyTransaction keeps Mellow wrapper activity out of manual deposits", () => {
  const entry: AbiRegistryEntry = {
    chainId: 8453,
    address: wrapper,
    label: "Mellow Strategy Wrapper",
    protocol: "mellow",
    expectedKind: "strategy-wrapper",
    fetchedAt: "2026-01-01T00:00:00.000Z",
    sources: { basescanApi: "", basescanCode: "" },
    source: {
      contractName: "LpWrapper",
      compilerVersion: null,
      optimizationUsed: null,
      runs: null,
      constructorArguments: null,
      evmVersion: null,
      library: null,
      licenseType: null,
      proxy: false,
      implementation: null,
      swarmSource: null,
    },
    abi,
    warnings: [],
  };
  const result = classifyStrategyTransaction({
    walletAddress,
    registry: new Map([[wrapper, entry]]),
    tx: {
      hash: "0x1",
      from_address: walletAddress,
      to_address: wrapper,
      receipt_status: "1",
      input: encodeFunctionData({ abi, functionName: "mint" }),
    },
  });

  assert.equal(result?.eventType, "strategy_deposit");
  assert.equal(result?.evidence.manualDepositExcluded, true);
});


// Spec 021 D7: the wrapper's `Withdraw` amounts are persisted in the event evidence.
test("a strategy withdrawal persists the wrapper's Withdraw amounts, and an empty list when none exists", () => {
  const withdrawAbi = [{ type: "function", name: "withdraw", stateMutability: "nonpayable", inputs: [], outputs: [] }] as const;
  const pool = "0x0000000000000000000000000000000000000009";
  const topic = (address: string) => `0x${address.slice(2).padStart(64, "0")}`;
  const entry = {
    chainId: 8453, address: wrapper, label: "Mellow Strategy Wrapper", protocol: "mellow", expectedKind: "strategy-wrapper", fetchedAt: "2026-01-01T00:00:00.000Z",
    sources: { basescanApi: "", basescanCode: "" },
    source: { contractName: "LpWrapper", compilerVersion: null, optimizationUsed: null, runs: null, constructorArguments: null, evmVersion: null, library: null, licenseType: null, proxy: false, implementation: null, swarmSource: null },
    abi: withdrawAbi, warnings: [],
  } as AbiRegistryEntry;
  const words = [1000n * 10n ** 18n, 3700n * 10n ** 6n, 10n, 100n];
  const data = `0x${words.map((word) => word.toString(16).padStart(64, "0")).join("")}`;
  const withdrawLog = (overrides: Record<string, unknown> = {}) => ({
    log_index: "7", address: wrapper, data,
    topic0: toEventSelector("Withdraw(address,address,address,uint256,uint256,uint256,uint256)"),
    topic1: topic(walletAddress), topic2: topic(walletAddress), topic3: topic(pool), ...overrides,
  });
  const classify = (logs: unknown[]) => classifyStrategyTransaction({
    walletAddress, registry: new Map([[wrapper, entry]]),
    tx: { hash: "0x1", from_address: walletAddress, to_address: wrapper, receipt_status: "1", input: encodeFunctionData({ abi: withdrawAbi, functionName: "withdraw" }), logs } as never,
  });

  const result = classify([withdrawLog(), { ...withdrawLog({ address: "0x00000000000000000000000000000000000000ee" }) }]);
  assert.equal(result?.eventType, "strategy_withdraw");
  // Every Withdraw log is kept with its emitter; the IL method picks the one of the exposure's wrapper.
  const quantities = { amount0Raw: words[0]!.toString(), amount1Raw: words[1]!.toString() };
  assert.deepEqual(result?.evidence.wrapperWithdraws, [
    { wrapperAddress: wrapper, recipientIsWallet: true, logIndex: 7, ...quantities },
    { wrapperAddress: "0x00000000000000000000000000000000000000ee", recipientIsWallet: true, logIndex: 7, ...quantities },
  ]);
  assert.deepEqual(classify([])?.evidence.wrapperWithdraws, []);
  const other = classify([withdrawLog({ topic2: topic("0x00000000000000000000000000000000000000ff") })]);
  assert.equal((other?.evidence.wrapperWithdraws as Array<{ recipientIsWallet: boolean }>)[0]!.recipientIsWallet, false);
});
