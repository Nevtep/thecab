import assert from "node:assert/strict";
import test from "node:test";

import { resolveKnownProtocolAssetMatch } from "@/server/asset-trust/knownProtocolAssets";

const LEGACY_AERO = "0x940181a94a35a4569e4529a3cdfb74e38fd98631";
const NEW_AERO = "0x3f5bF3EdAc59d650D8fDf9657a71F2f904A3a4Ee";

test("legacy AERO keeps its Aerodrome trust match", () => {
  assert.deepEqual(resolveKnownProtocolAssetMatch(8453, LEGACY_AERO), {
    chainId: 8453,
    tokenAddress: LEGACY_AERO,
    protocol: "aerodrome",
    reasonCode: "knownAerodromeToken",
    source: "chain_bootstrap",
  });
});

test("new AERO is a known protocol asset without borrowing the Aerodrome label", () => {
  assert.deepEqual(resolveKnownProtocolAssetMatch(8453, NEW_AERO), {
    chainId: 8453,
    tokenAddress: NEW_AERO.toLowerCase(),
    protocol: "aero",
    reasonCode: "knownProtocolContract",
    source: "chain_bootstrap",
  });
});

test("the AERO tokens are only known on their own chain", () => {
  assert.equal(resolveKnownProtocolAssetMatch(1, LEGACY_AERO), null);
  assert.equal(resolveKnownProtocolAssetMatch(1, NEW_AERO), null);
});
