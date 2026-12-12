import assert from "node:assert/strict";
import test from "node:test";

import { assertSupportedChain, getChainByHyperlaneDomain, getExplorerTxUrl, isUsdStablecoin, listSupportedChains, usdStablecoinAddresses } from "@/chains/chains";

// F6-T1: chains() of the root Voter on Base, read 2026-12-11 (docs/aero-migration/fases/fase-6-multichain.md).
const AERO_CHAIN_IDS = [8453, 10, 1, 42161, 57073, 4663, 5042, 99901];

test("every chain Aero supports is configured, Base first", () => {
  assert.deepEqual(listSupportedChains().map((chain) => chain.chainId), AERO_CHAIN_IDS);
  for (const chainId of AERO_CHAIN_IDS) assert.equal(assertSupportedChain(chainId).chainId, chainId);
  assert.throws(() => assertSupportedChain(999_999), /UNSUPPORTED_CHAIN:999999/);
});

test("Base is the only root chain; the others are leaf chains with their own factory registry", () => {
  const roots = listSupportedChains().filter((chain) => chain.aero.role === "root");
  assert.deepEqual(roots.map((chain) => chain.chainId), [8453]);
  const ethereum = assertSupportedChain(1);
  assert.equal(ethereum.aero.factoryRegistry, "0xdd1705e23762f4d6e44d8c31bd8ea80c54612239");
  assert.equal(ethereum.aero.factoryRegistryFirstBlock, 26206275);
  assert.equal(ethereum.alchemyNetwork, "eth-mainnet");
  assert.equal(ethereum.hypersyncUrl, "https://eth.hypersync.xyz");
});

test("addresses are lowercase so lookups by chainId and address never miss on case", () => {
  for (const chain of listSupportedChains()) {
    const addresses = [chain.aero.factoryRegistry, chain.aero.clFactory, chain.aero.leafVoter, chain.aero.metarouter,
      chain.aero.receiptToken, ...chain.aero.positionManagers, chain.hyperlane.mailbox, chain.hyperlane.icaRouter, ...Object.keys(chain.coreTokens)];
    for (const address of addresses) assert.match(address, /^0x[0-9a-f]{40}$/, `${chain.key}: ${address}`);
  }
});

test("a Hyperlane domain resolves to its chain and an unknown one to nothing", () => {
  assert.equal(getChainByHyperlaneDomain(1)?.key, "ethereum");
  assert.equal(getChainByHyperlaneDomain(8453)?.key, "base");
  assert.equal(getChainByHyperlaneDomain(12345), undefined);
});

test("explorer links follow the chain", () => {
  assert.equal(getExplorerTxUrl(1, "0xabc"), "https://etherscan.io/tx/0xabc");
  assert.equal(getExplorerTxUrl(8453, "0xabc"), "https://basescan.org/tx/0xabc");
});

test("the native coin is priced through a verified wrapped token of its own chain, or not at all", async () => {
  const { nativePriceToken } = await import("@/chains/chains");
  assert.deepEqual(listSupportedChains().map((chain) => [chain.chainId, nativePriceToken(chain.chainId)]), [
    [8453, "0x4200000000000000000000000000000000000006"],
    [10, "0x4200000000000000000000000000000000000006"],
    [1, "0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2"],
    [42161, "0x82af49447d8a07e3bd95bd0d56f35241523fbab1"],
    // Ink has no Alchemy prices; Robinhood's wrapped token is not verified; Arc (USDC) and Elysium (HYPE) are not ETH.
    [57073, null],
    [4663, null],
    [5042, null],
    [99901, null],
  ]);
  assert.equal(nativePriceToken(999_999), null);
});

test("a wrapped native token is configured only where a WETH9 deployment was verified on chain", () => {
  assert.deepEqual(listSupportedChains().map((chain) => [chain.chainId, chain.wrappedNativeAddress]), [
    [8453, "0x4200000000000000000000000000000000000006"],
    [10, "0x4200000000000000000000000000000000000006"],
    [1, "0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2"],
    // Arbitrum's WETH emits no WETH9 Deposit/Withdrawal; Robinhood has none verified; Arc and Elysium are not ETH.
    [42161, null],
    [57073, "0x4200000000000000000000000000000000000006"],
    [4663, null],
    [5042, null],
    [99901, null],
  ]);
});

test("USD stablecoins are configured per chain: Base counts USDC, USDT and DAI, no other chain has a list", () => {
  assert.deepEqual([...(usdStablecoinAddresses(8453) ?? [])].sort(), [
    "0x50c5725949a6f0c72e6c4a641f24049a917db0cb",
    "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
    "0xfde4c96c8593536e31f229ea8f37b2ada2699bb2",
  ]);
  assert.equal(isUsdStablecoin(8453, "0x833589FCD6EDB6E08F4C7C32D4F71B54BDA02913"), true);
  // EURC is a euro token with its own price, not a dollar leg.
  assert.equal(isUsdStablecoin(8453, "0x60a3e35cc302bfa44cb288bc5a4f316fdb1adb42"), false);
  assert.equal(isUsdStablecoin(8453, null), false);
  for (const chain of listSupportedChains().filter((entry) => entry.chainId !== 8453)) assert.equal(usdStablecoinAddresses(chain.chainId), null);
});
