import assert from "node:assert/strict";
import test from "node:test";

import { applyLiveEpochVotes, applyLiveGovernance } from "./governanceOverlay";

const AERO = "0x940181a94a35a4569e4529a3cdfb74e38fd98631";
const lock = (over: object = {}) => ({
  chainId: 8453, protocolVersion: "aerodrome", votingEscrow: "0xve", tokenId: "20366", lockedAmountRaw: "12742500000000000000000",
  endTimestamp: "0", isPermanent: true, votingPowerRaw: "12742500000000000000000", state: "normal", expired: false, reasonCodes: [],
  relay: { address: "0xrelay", name: "Autopilot" }, ...over,
});
const response = () => ({
  screenKind: "ready",
  summary: { lockedAero: { value: "x", coverageState: "full", reasonCodes: [] }, veAeroExposure: { value: null, coverageState: "full", reasonCodes: [] } },
  locks: { rows: [{ lockId: "10137", managedTokenId: "20366", lockExposureId: "lock:8453:0xve:10137", status: "active", lifecycle: [], createdAt: null }], primaryLockId: "lock:8453:0xve:10137", primaryLock: null },
}) as never;
const result = (locks: object[], reasonCodes: string[] = []) =>
  ({ status: "ok", snapshot: { chainId: 8453, locks, reasonCodes, tokenInfo: { [AERO]: { decimals: 18, price: { usd: 0.5 } } } } }) as never;

test("locked AERO, veAERO and the primary lock come from the chain, in real units", () => {
  const out = applyLiveGovernance(response(), result([lock()]));
  assert.equal(out.summary.lockedAero.value, "12742.5");
  assert.equal(out.summary.lockedAero.valueUsd, "6371.25");
  assert.equal(out.summary.veAeroExposure.value, "12742.5");
  assert.equal(out.locks.primaryLock?.lockId, "20366");
  assert.equal(out.locks.primaryLock?.lockKind, "managed_or_relay");
  assert.equal(out.locks.primaryLock?.lockExposureId, "lock:8453:0xve:10137");
});

test("an incomplete lock list keeps the persisted figures, flagged", () => {
  const out = applyLiveGovernance(response(), result([lock()], ["relay_enumeration_unavailable:aero"]));
  assert.equal(out.summary.lockedAero.value, "x");
  assert.equal(out.summary.lockedAero.coverageState, "partial");
});

test("the same token id in another escrow does not inherit that history", () => {
  const out = applyLiveGovernance(response(), result([lock({ votingEscrow: "0xother" })]));
  assert.equal(out.locks.primaryLock?.lockExposureId, "8453:0xother:20366");
});

test("a history the live list does not name stays listed, without a current amount", () => {
  const input = response() as unknown as { locks: { rows: object[] } };
  input.locks.rows = [{
    lockId: "10137", managedTokenId: null, lockExposureId: "lock:8453:0xve:10137", status: "partial", createdAt: null,
    lockedAeroAmount: "12742.7", lockedAeroValueUsd: "4000", veAeroExposure: "1", lifecycle: [{ eventType: "relay_joined" }],
  }];
  const out = applyLiveGovernance(input as never, result([lock()]));

  assert.deepEqual(out.locks.rows.map((row) => row.lockId), ["20366", "10137"]);
  assert.equal(out.locks.rows[1]!.lockedAeroAmount, null);
  assert.equal(out.locks.rows[1]!.lockedAeroValueUsd, null);
  assert.equal(out.locks.rows[1]!.veAeroExposure, null);
  assert.equal(out.locks.rows[1]!.lifecycle.length, 1);
});

test("figures from the last good read are not shown as fully covered", () => {
  const stale = { ...(result([lock()]) as unknown as object), status: "stale" } as never;
  const out = applyLiveGovernance(response(), stale);

  assert.equal(out.summary.lockedAero.coverageState, "partial");
  assert.equal(out.locks.primaryLock?.coverageState, "partial");
});

test("a Relay stake carries the history of the lock that joined that Relay, listed once", () => {
  const input = response() as unknown as { locks: { rows: object[] } };
  input.locks.rows = [{
    lockId: "10137", managedTokenId: null, lockExposureId: "lock:8453:0xve:10137", status: "partial", createdAt: "2026-01-01T00:00:00.000Z",
    relayAddresses: ["0xrelay"],
    lifecycle: [{ eventId: "join", eventType: "relay_joined", occurredAt: "2026-02-01T00:00:00.000Z" }],
  }];
  const out = applyLiveGovernance(input as never, result([lock()]));

  assert.deepEqual(out.locks.rows.map((row) => row.lockId), ["20366"]);
  assert.equal(out.locks.primaryLock?.lockExposureId, "lock:8453:0xve:10137");
  assert.equal(out.locks.primaryLock?.createdAt, "2026-01-01T00:00:00.000Z");
  assert.equal(out.locks.primaryLock?.lifecycle.length, 1);
});

test("live lock figures carry when they were read", () => {
  const live = result([lock()]) as unknown as { snapshot: Record<string, unknown> };
  live.snapshot.capturedAt = "2026-12-08T01:00:00.000Z";
  const out = applyLiveGovernance(response(), live as never);

  assert.equal(out.summary.lockedAero.asOf, "2026-12-08T01:00:00.000Z");
});

test("a Relay stake is marked delegated and, when its managed lock is permanent, perpetual", () => {
  const out = applyLiveGovernance(response(), result([lock({ votingPowerRaw: null })]));

  assert.deepEqual([out.locks.rows[0].delegated, out.locks.rows[0].permanent], [true, true]);
  assert.equal(out.summary.veAeroExposure.delegated, true);
  assert.equal(out.summary.lockExpiry.permanent, true);
});

test("an owned sAERO stake carries the lock its voting power is delegated to, as read live", () => {
  const delegated = applyLiveGovernance(response(), result([lock({ protocolVersion: "aero", relay: null, delegateTokenId: "77" })]));
  assert.equal(delegated.locks.rows[0].delegateTokenId, "77");
  const unread = applyLiveGovernance(response(), result([lock({ protocolVersion: "aero", relay: null, delegateTokenId: null })]));
  assert.equal(unread.locks.rows[0].delegateTokenId, null);
  const legacy = applyLiveGovernance(response(), result([lock({ relay: null })]));
  assert.equal(legacy.locks.rows[0].delegateTokenId, undefined);
});

const GAUGE_A = "0x74a30b3357121a822adb91a539f4b11b5fb7cb3f";
const GAUGE_B = "0x2f68e89ad5176d1fca1b4cac7265536a539807e7";
const POOL_A = "0x42609aa1e58c5dd7e5a012dc74118fff975f0eac";
const POOL_B = "0x2dbe0e264c7c246e05c6614794899937f264cf7b";
const voting = (gauges: Array<{ gauge: string; weightRaw: string }> | null, over: object = {}) => {
  const live = result([lock({ protocolVersion: "aero", votes: { kind: "chain_allocations", chains: [{ chainId: "8453", amountRaw: "100" }], gauges }, ...over })]) as unknown as { snapshot: Record<string, unknown> };
  // A Thursday 2026-12-10 read: the current epoch starts that day at 00:00 UTC.
  live.snapshot.capturedAt = "2026-12-10T15:00:00.000Z";
  return live as never;
};
const withEpochs = (epochs: object[]) => ({ ...(response() as object), epochTimeline: { epochs } }) as never;

test("the current epoch card lists the pools the lock's votes go to, read live and named through the gauge registry", () => {
  const gaugePools = new Map([[GAUGE_A, POOL_A], [GAUGE_B, POOL_B]]);
  const live = voting([{ gauge: GAUGE_A, weightRaw: "75" }, { gauge: GAUGE_B, weightRaw: "25" }]);
  const read = applyLiveGovernance(withEpochs([]), live);
  const out = applyLiveEpochVotes(read, live, { gaugePools });

  const [epoch] = out.epochTimeline.epochs;
  assert.equal(epoch?.epochId, "observed:2026-12-10");
  assert.equal(epoch?.epochLabel, "Observed week 2026-12-10");
  assert.equal(epoch?.epochStartAt, "2026-12-10T00:00:00.000Z");
  assert.deepEqual(epoch?.votedPools.map((pool) => [pool.poolId, pool.weightPercent]), [[`8453:${POOL_A}`, "75"], [`8453:${POOL_B}`, "25"]]);
  assert.equal(epoch?.voteMode, "relay");
  // The analysis has not covered this week yet: its rewards are not booked.
  assert.equal(epoch?.coverageState, "partial");
  assert.equal(epoch?.rewardState, "unknown");
});

test("a voted gauge the registry does not name is not given a pool, and the epoch says it is partial", () => {
  const live = voting([{ gauge: GAUGE_A, weightRaw: "2" }, { gauge: GAUGE_B, weightRaw: "1" }]);
  const out = applyLiveEpochVotes(applyLiveGovernance(withEpochs([]), live), live, { gaugePools: new Map([[GAUGE_A, POOL_A]]) });

  const [epoch] = out.epochTimeline.epochs;
  assert.deepEqual(epoch?.votedPools.map((pool) => [pool.poolId, pool.weightPercent]), [[`8453:${POOL_A}`, "66.6666"]]);
  assert.equal(epoch?.coverageState, "partial");
});

test("live votes fill the stored card of the same week and leave past weeks alone", () => {
  const stored = (id: string, start: string) => ({
    epochId: id, epochLabel: `Observed week ${start}`, epochStartAt: `${start}T00:00:00.000Z`, epochEndAt: null, votedPools: [], voteMode: "relay",
    resetState: "not_reset", rewardState: "claimed", feesUsd: null, bribesUsd: null, rebasesUsd: null, coverageState: "partial", confidence: "medium",
  });
  const live = voting([{ gauge: GAUGE_A, weightRaw: "1" }]);
  const out = applyLiveEpochVotes(
    applyLiveGovernance(withEpochs([stored("observed:2026-12-03", "2026-12-03"), stored("observed:2026-12-10", "2026-12-10")]), live),
    live,
    { gaugePools: new Map([[GAUGE_A, POOL_A]]) },
  );

  assert.deepEqual(out.epochTimeline.epochs.map((epoch) => [epoch.epochId, epoch.votedPools.length, epoch.rewardState]), [
    ["observed:2026-12-03", 0, "claimed"],
    ["observed:2026-12-10", 1, "claimed"],
  ]);
});

test("votes that cannot be read add no card and change nothing", () => {
  for (const live of [voting(null), result([lock({ protocolVersion: "aero", votes: null })]), null]) {
    const out = applyLiveEpochVotes(withEpochs([]), live as never, { gaugePools: new Map() });
    assert.deepEqual(out.epochTimeline.epochs, []);
  }
});

test("with a lock selected, only that lock's live votes reach the epoch cards", () => {
  const live = voting([{ gauge: GAUGE_A, weightRaw: "1" }]);
  const read = applyLiveGovernance(withEpochs([]), live);
  const options = { gaugePools: new Map([[GAUGE_A, POOL_A]]) };
  assert.equal(applyLiveEpochVotes(read, live, { ...options, lock: "lock:8453:0xve:other" }).epochTimeline.epochs.length, 0);
  assert.equal(applyLiveEpochVotes(read, live, { ...options, lock: "lock:8453:0xve:10137" }).epochTimeline.epochs.length, 1);
});

const storedWeek = (over: object = {}) => ({
  epochId: "observed:2026-12-10", epochLabel: "Observed week 2026-12-10", epochStartAt: "2026-12-10T00:00:00.000Z", epochEndAt: null,
  votedPools: [{ poolId: `8453:${POOL_B}`, label: "B", weightPercent: "100" }], voteMode: "manual", resetState: "not_reset", rewardState: "none",
  feesUsd: null, bribesUsd: null, rebasesUsd: null, coverageState: "full", confidence: "high", ...over,
});

test("an incomplete lock list keeps the stored ballot of the week", () => {
  const live = voting([{ gauge: GAUGE_A, weightRaw: "1" }]) as unknown as { snapshot: Record<string, unknown> };
  live.snapshot.reasonCodes = ["relay_enumeration_unavailable:aero"];
  const out = applyLiveEpochVotes(withEpochs([storedWeek()]), live as never, { gaugePools: new Map([[GAUGE_A, POOL_A]]) });
  assert.deepEqual(out.epochTimeline.epochs, [storedWeek()]);
});

test("a ballot read live with no votes clears the week's stored pools", () => {
  const live = voting([]);
  const out = applyLiveEpochVotes(withEpochs([storedWeek()]), live, { gaugePools: new Map() });
  assert.deepEqual(out.epochTimeline.epochs[0]?.votedPools, []);
  assert.equal(applyLiveEpochVotes(withEpochs([]), live, { gaugePools: new Map() }).epochTimeline.epochs.length, 0);
});

test("an empty ballot from a last-good read clears the week's pools but leaves it partial", () => {
  const live = { ...(voting([]) as object), status: "stale", source: "last_good", error: "rpc down" } as never;
  const [week] = applyLiveEpochVotes(withEpochs([storedWeek()]), live, { gaugePools: new Map() }).epochTimeline.epochs;
  assert.deepEqual(week?.votedPools, []);
  assert.equal(week?.coverageState, "partial");
  // A fresh empty ballot keeps what the analysis covered.
  assert.equal(applyLiveEpochVotes(withEpochs([storedWeek()]), voting([]), { gaugePools: new Map() }).epochTimeline.epochs[0]?.coverageState, "full");
});

test("a Relay ballot next to another lock's ballot gives no combined percentages", () => {
  const live = voting([{ gauge: GAUGE_A, weightRaw: "900" }]) as unknown as { snapshot: { locks: object[] } };
  live.snapshot.locks.push(lock({ protocolVersion: "aero", tokenId: "7", relay: undefined, votes: { kind: "chain_allocations", chains: [], gauges: [{ gauge: GAUGE_B, weightRaw: "100" }] } }));
  const out = applyLiveEpochVotes(withEpochs([]), live as never, { gaugePools: new Map([[GAUGE_A, POOL_A], [GAUGE_B, POOL_B]]) });
  assert.deepEqual(out.epochTimeline.epochs[0]?.votedPools.map((pool) => pool.weightPercent), [null, null]);
});
