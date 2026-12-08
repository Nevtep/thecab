import assert from "node:assert/strict";
import test from "node:test";

import { platformName } from "./platform";
import { listProtocolContracts } from "./registry";

test("the platform of a token, an escrow or a position id comes from the registry only", () => {
  for (const [version, name] of [["aerodrome", "Aerodrome (legacy)"], ["aero", "Aero"]] as const) {
    const token = listProtocolContracts({ chainId: 8453, role: "aero_token", protocolVersion: version })[0]!;
    assert.equal(platformName(token.address), name);
    assert.equal(platformName(`8453:${token.address}:12`), name);
  }
  assert.equal(platformName("0x0000000000000000000000000000000000000001"), null);
  assert.equal(platformName("8453:basic_amm"), null);
});
