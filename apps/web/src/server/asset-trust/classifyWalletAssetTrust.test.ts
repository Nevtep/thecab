import assert from "node:assert/strict";
import test from "node:test";

import { classifyWalletAssetTrust } from "@/server/asset-trust/classifyWalletAssetTrust";
import type { AssetTrustClassifierInput } from "@/server/asset-trust/assetTrust.types";

const base: AssetTrustClassifierInput = {
  walletAddress: "0x00000000000000000000000000000000000000aa", chainId: 8453,
  tokenAddress: "0x0000000000000000000000000000000000000d01", symbol: "TKN", name: "Token",
  balanceRaw: "1", balanceFormatted: "1", valueUsd: null, hasReliableAlchemyPrice: false,
  hasLogo: true, hasMetadata: true, isKnownProtocolAsset: false, isNativeAsset: false, isDustValue: false,
  classifierVersion: "test",
};

test("no provider supplies spam or verification signals, so an unpriced asset with metadata is 'unknown' and visible", () => {
  const result = classifyWalletAssetTrust(base);
  assert.equal(result.trustStatus, "unknown");
  assert.equal(result.isHiddenByDefault, false);
  assert.ok(result.trustReasonCodes.includes("alchemyMissingPrice"));
  assert.ok(!result.trustReasonCodes.some((code) => String(code).startsWith("moralis")));
});

test("a reliably priced asset with sound metadata is 'priced'", () => {
  const result = classifyWalletAssetTrust({ ...base, valueUsd: 10, hasReliableAlchemyPrice: true });
  assert.equal(result.trustStatus, "priced");
  assert.equal(result.isHiddenByDefault, false);
});

test("an unpriced asset without metadata or with a suspicious name is hidden as low confidence", () => {
  assert.equal(classifyWalletAssetTrust({ ...base, hasMetadata: false }).isHiddenByDefault, true);
  const suspicious = classifyWalletAssetTrust({ ...base, name: "Claim your airdrop" });
  assert.equal(suspicious.trustStatus, "low_confidence");
  assert.equal(suspicious.isHiddenByDefault, true);
});

test("a known protocol asset is never hidden by the heuristics", () => {
  const result = classifyWalletAssetTrust({ ...base, isKnownProtocolAsset: true, hasMetadata: false });
  assert.equal(result.trustStatus, "known_protocol");
  assert.equal(result.isHiddenByDefault, false);
});
