import assert from "node:assert/strict";
import test from "node:test";

import { accountStrategies } from "./strategy-accounting";

const WRAPPER = "0x00000000000000000000000000000000000000dd";
const movement = (direction: string, amountRaw: string) => ({ tokenAddress: WRAPPER, direction, amountRaw });
const event = (id: string, eventType: string, eventFamily: string, evidenceJson: unknown, metadataJson: unknown = {}) => ({
  id, eventType, eventFamily, evidenceJson, metadataJson,
  txHash: `0x${id}`, occurredAt: new Date("2026-07-01T00:00:00.000Z"), coverageStatus: "full", confidence: "high", reasonCodes: [],
});

test("repeated transfers of one wrapper in an event make one lifecycle entry per direction", () => {
  const [strategy] = accountStrategies({
    events: [
      event("a", "strategy_deposit", "strategy", {}, { strategyExposureId: "exposure", wrapperAddress: WRAPPER, sharesRaw: "100" }),
      event("b", "token_transfer", "transfer", { movements: [movement("in", "20"), movement("in", "10"), movement("out", "5"), movement("out", "1")] }),
    ] as never,
  });

  assert.equal(strategy.currentSharesRaw, "124");
  assert.deepEqual(
    strategy.lifecycle.filter((entry) => entry.eventId === "b").map((entry) => entry.eventType),
    ["strategy_share_transfer_in", "strategy_share_redeem_transfer"],
  );
});

test("shares sent to another wallet leave no balance in the source exposure", () => {
  const wrapper = "0x00000000000000000000000000000000000000ee";
  const base = { chainId: 8453, walletAddress: "0x0000000000000000000000000000000000000001", coverageStatus: "full", confidence: "high", reasonCodes: [], sequenceIndex: 0 };
  const [strategy] = accountStrategies({
    events: [
      { ...base, id: "d", eventFamily: "strategy", eventType: "strategy_deposit", txHash: "0xd", occurredAt: new Date("2026-01-01T00:00:00.000Z"), metadataJson: { strategyExposureId: "s", wrapperAddress: wrapper, sharesRaw: "1000", valueUsd: "100" } },
      { ...base, id: "t", eventFamily: "cash", eventType: "cash_out_transfer", txHash: "0xt", occurredAt: new Date("2026-01-02T00:00:00.000Z"), metadataJson: {}, evidenceJson: { movements: [{ direction: "out", tokenAddress: wrapper, amountRaw: "1000" }] } },
    ],
  });

  assert.equal(strategy?.currentSharesRaw, "0");
});
