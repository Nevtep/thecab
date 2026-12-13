import assert from "node:assert/strict";
import { mock, test } from "node:test";

import { withBundledAbis } from "@/server/protocols/aero/bundledAbis";
import { METAROUTER_FIXTURE_WALLET, metarouterTx } from "@/server/protocols/aero/metarouterFixtureTx";

import { runEngineV2ClassifyChronological } from "./engine-v2-classification.task";

const BASE_BRIDGE_MESSAGE = "0x33d84c0505376a5f128ee2d3bf540435d604d0a1e2f37b46dfde10ccd95e55b5";

test("classification links a chain's bridge arrivals with the messages the wallet's other chains recorded", async () => {
  const spies = (["info", "log"] as const).map((name) => mock.method(console, name, () => undefined));
  const asked: Array<{ chainId: number; walletAddress: string }> = [];
  let persisted: Array<{ classification: { eventType: string } }> = [];
  try {
    await runEngineV2ClassifyChronological({ chainId: 1, walletAddress: METAROUTER_FIXTURE_WALLET }, {
      loadTransactions: async () => [metarouterTx("ethereum-bridge-in")],
      loadRegistry: async () => withBundledAbis(1, new Map()),
      loadCrossChainMessages: async (input) => {
        asked.push(input);
        return { dispatched: new Set([BASE_BRIDGE_MESSAGE]), delivered: new Set() };
      },
      persistClassifications: async (items) => { persisted = items; },
      trigger: async () => undefined,
    });
  } finally {
    spies.forEach((spy) => spy.mock.restore());
  }
  assert.deepEqual(asked, [{ chainId: 1, walletAddress: METAROUTER_FIXTURE_WALLET }]);
  assert.deepEqual(persisted.map((item) => item.classification.eventType), ["bridge_transfer_in"]);
});
