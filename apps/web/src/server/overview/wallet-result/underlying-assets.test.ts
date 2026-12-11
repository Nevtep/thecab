import assert from "node:assert/strict";
import test from "node:test";

import { NATIVE_TOKEN_ADDRESS } from "@/chains/chains";

import { CBBTC_AS_BTC_ASSUMPTION, referencePriceToken, resolveUnderlyingAsset, USD_REFERENCE } from "./underlying-assets";

const BASE = 8453;
const WETH = "0x4200000000000000000000000000000000000006";
const CBBTC = "0xcbb7c0000ab88b473b1f5afd9ef808440eed33bf";
const USDC = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913";

test("native ETH and the chain's wrapped ETH are one ETH asset priced by the configured token", () => {
  const native = resolveUnderlyingAsset(BASE, NATIVE_TOKEN_ADDRESS, "ETH");
  const wrapped = resolveUnderlyingAsset(BASE, WETH.toUpperCase().replace("0X", "0x"), "WETH");
  assert.deepEqual(native, { assetKey: "ETH", label: "ETH", priceTokenAddress: WETH, assumptionCodes: [] });
  assert.deepEqual(wrapped, native);
});

test("the chain's configured cbBTC counts as BTC exposure and is labeled as an assumption", () => {
  assert.deepEqual(resolveUnderlyingAsset(BASE, CBBTC, "cbBTC"), {
    assetKey: "BTC", label: "BTC", priceTokenAddress: CBBTC, assumptionCodes: [CBBTC_AS_BTC_ASSUMPTION],
  });
});

test("unmapped tokens, stablecoins included, are shown as themselves", () => {
  assert.deepEqual(resolveUnderlyingAsset(BASE, USDC, null), {
    assetKey: `token:${USDC}`, label: "USDC", priceTokenAddress: USDC, assumptionCodes: [],
  });
  const other = "0x1111111111111111111111111111111111111111";
  assert.equal(resolveUnderlyingAsset(BASE, other, "FOO").label, "FOO");
  assert.equal(resolveUnderlyingAsset(BASE, other, null).label, "0x1111…1111");
});

test("a reference key resolves to the token whose stored price values it", () => {
  assert.equal(referencePriceToken(BASE, USD_REFERENCE), null);
  assert.equal(referencePriceToken(BASE, "ETH"), WETH);
  assert.equal(referencePriceToken(BASE, "BTC"), CBBTC);
  assert.equal(referencePriceToken(BASE, `token:${USDC}`), USDC);
  assert.equal(referencePriceToken(BASE, "token:nonsense"), null);
  // Ethereum has no configured cbBTC, so BTC cannot be priced there.
  assert.equal(referencePriceToken(1, "BTC"), null);
});
