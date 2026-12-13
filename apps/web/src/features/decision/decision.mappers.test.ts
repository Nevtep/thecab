import assert from "node:assert/strict";
import test from "node:test";

import { deps, input, NOW } from "@/server/rebalance/__fixtures__/decisionReference";
import { readDecision, type DecisionView } from "@/server/rebalance/decision.service";

import { mapLiveAge, mapOptions, mapStatusBadge, mapStatusStrip, mapSummary, mapVolatility, mapWhereYouStand, mapHistory } from "./decision.mappers";

const t = (key: string, options?: Record<string, unknown>) => (options ? `${key}${JSON.stringify(options)}` : key);
const reference = async () => {
  const view = await readDecision(input, deps());
  assert.ok(view.status === "ok");
  return view as DecisionView;
};

test("the status strip states the side, distance, time since the exit, the held token and the rate lost", async () => {
  const strip = mapStatusStrip(await reference(), "en-US", t, new Date(NOW.getTime() + 2 * 3_600_000));
  assert.equal(strip.tone, "warning");
  assert.match(strip.text, /decision\.strip\.outOfRange/);
  assert.match(strip.text, /"distance":"0\.5%"/);
  assert.match(strip.text, /100% WETH/);
  assert.ok(strip.text.includes("2 hr"));
  assert.match(strip.lost ?? "", /"amount":"\$\d+/);
});

test("where you stand shows −$789 against capital, +$129 against holding, and pending AERO with its USD value", async () => {
  const tiles = mapWhereYouStand(await reference(), "en-US", t);
  assert.deepEqual(tiles.map((tile) => tile.key), ["againstCapital", "againstHolding", "capitalBreakEven", "assetBreakEven", "pendingAero"]);
  assert.match(tiles[0].value, /^-\$789/);
  assert.match(tiles[1].value, /^\+\$128|^\+\$129/);
  assert.match(tiles[2].value, /break_even_inputs_not_materialized/);
  assert.match(tiles[4].value, /"amount":"1,169\.65","usd":"\$382/);
  assert.ok(tiles.every((tile) => tile.tooltip.includes(".tooltip")));
});

test("volatility shows both windows with their state against σ*", async () => {
  const volatility = mapVolatility(await reference(), "en-US", t);
  assert.equal(volatility.rows[0].value, "81%");
  assert.equal(volatility.rows[1].value, "40.5%");
  assert.equal(volatility.rows[0].tone, "warning");
  assert.match(volatility.sigmaStar.value, /^79/);
});

test("each volatility window states when its measurement was taken", async () => {
  const view = await reference();
  const volatility = mapVolatility(view, "en-US", t);
  const asOf = view.market.volatility.day.status === "ok" ? view.market.volatility.day.asOf : null;
  assert.ok(asOf !== null);
  assert.equal(volatility.rows[0].asOfLabel, `rebalance:decision.market.asOf${JSON.stringify({ time: new Date(asOf).toLocaleString("en-US", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }) })}`);
});

test("a position the rebalance plan cannot sign keeps its analysis with the actions disabled", async () => {
  const cards = mapOptions(await reference(), "en-US", t, { canTransact: false });
  const reRanges = cards.filter((card) => card.action.range);
  assert.ok(reRanges.length > 0);
  for (const card of reRanges) {
    assert.equal(card.action.disabled, true);
    assert.match(card.action.disabledReason ?? "", /rebalance_manager_unsupported/);
  }
  assert.ok(reRanges[0]!.rows.length > 0);
});

test("options keep the server order, highlight only the leader with a number, and gate buttons on missing inputs", async () => {
  const view = await reference();
  const cards = mapOptions(view, "en-US", t, { canTransact: true });
  assert.equal(cards[0].leading, true);
  assert.equal(cards.filter((card) => card.leading).length, 1);
  assert.deepEqual(cards[0].action.range, { tickLower: view.decision.options[0].kind === "wait" || view.decision.options[0].kind === "exit" ? 0 : view.decision.options[0].range.tickLower, tickUpper: view.decision.options[0].kind === "wait" || view.decision.options[0].kind === "exit" ? 0 : view.decision.options[0].range.tickUpper });
  assert.equal(cards[0].action.disabled, false);
  const exit = cards.find((card) => card.key === "exit")!;
  assert.equal(exit.action.disabled, true);
  const wait = cards.find((card) => card.key === "wait")!;
  assert.deepEqual(wait.rows.map((row) => row.key), ["rateLost", "touch6", "touch24", "touch72", "exposure"]);

  const blocked = mapOptions({ ...view, decision: { ...view.decision, options: view.decision.options.map((option) => (option.kind === "wait" || option.kind === "exit" ? option : { ...option, reasonCodes: ["reward_rate_unavailable"] })) } }, "en-US", t, { canTransact: true });
  assert.ok(blocked.filter((card) => card.action.range).every((card) => card.action.disabled));
});

test("the summary states both windows and the wait cost; it is absent without a coverage", async () => {
  const view = await reference();
  assert.match(mapSummary(view, "en-US", t) ?? "", /decision\.summary.*"sigmaDay":"81%"/);
  assert.equal(mapSummary({ ...view, summary: null }, "en-US", t), null);
});

test("the history marks fewer than 10 closed positions as a hint", async () => {
  const history = mapHistory(await reference(), "en-US", t);
  assert.match(history.note, /decision\.history\.hint/);
  assert.equal(history.rows[0].coverage, "0.5");
});

test("badges state a fact with its number and link to their section", () => {
  assert.deepEqual(mapStatusBadge({ kind: "near_range", touch24h: 0.908 }, "en-US", t), { label: 'rebalance:decision.badge.nearRange{"chance":"90.8%"}', tone: "info", section: "status", note: null });
  assert.equal(mapStatusBadge({ kind: "in_range", sigmaDay: 0.81, covers: false }, "en-US", t).label, 'rebalance:decision.badge.inRangeNotCovers{"sigma":"81%"}');
  assert.equal(mapStatusBadge({ kind: "rerange_covers", sigmaDay: 0.3, sigmaStar: 0.79 }, "en-US", t).section, "options");
  assert.equal(mapStatusBadge({ kind: "volatility_above_break_even", sigmaDay: 1, sigmaWeek: 1, sigmaStar: 0.5, weekDisagrees: false }, "en-US", t).tone, "danger");
  assert.match(mapStatusBadge({ kind: "unavailable", reasonCodes: ["volatility_unavailable"] }, "en-US", t).label, /volatility_unavailable/);
});

test("the live state states its block and age, and says when it is the last good copy", async () => {
  const view = await reference();
  assert.equal(mapLiveAge(view, "en-US", t), 'rebalance:decision.live.fresh{"age":"30 sec","block":"100"}');
  const stale = { ...view, live: { ...view.live, source: "last_good" as const, ageSeconds: 900 } };
  assert.equal(mapLiveAge(stale, "en-US", t), 'rebalance:decision.live.lastGood{"age":"15 min","block":"100"}');
});

test("the capital break-even tile names the volatile asset it prices, not the pool's first token", async () => {
  const view = await reference();
  const priced = { ...view, whereYouStand: { ...view.whereYouStand, breakEvenAsset: { address: "0xv", symbol: "CBBTC" } } };
  assert.match(mapWhereYouStand(priced, "en-US", t)[2].label, /"symbol":"CBBTC"/);
  const unknown = { ...view, whereYouStand: { ...view.whereYouStand, breakEvenAsset: { address: null, symbol: null } } };
  assert.doesNotMatch(mapWhereYouStand(unknown, "en-US", t)[2].label, new RegExp(`"symbol":"${view.tokens.token0.symbol}"`));
});

test("unavailable capital and holding tiles show their translated reasons", async () => {
  const view = await reference();
  const unavailable = {
    ...view,
    whereYouStand: {
      ...view.whereYouStand,
      resultVsCapitalUsd: {
        withAero: { value: null, reasonCodes: ["position_cost_incomplete"] },
        withoutAero: { value: null, reasonCodes: ["position_cost_incomplete"] },
      },
      differenceVsHoldingUsd: { value: null, reasonCodes: ["il_unavailable"] },
    },
  };
  const tiles = mapWhereYouStand(unavailable, "en-US", t);
  assert.match(tiles[0].value, /coverage:reasons\.position_cost_incomplete/);
  assert.match(tiles[1].value, /coverage:reasons\.il_unavailable/);
});

test("the break-even tiles show the price with its move and status, or the reason code's text (spec 020 Q7)", async () => {
  const view = await reference();
  const stand = {
    ...view.whereYouStand,
    capitalBreakEven: { value: 1_495, reasonCodes: [], status: "not_covered", movePct: 0.023 },
    assetBreakEven: { value: 1_446, reasonCodes: [], status: "ahead", marginPct: 0.011 },
  };
  const tiles = mapWhereYouStand({ ...view, whereYouStand: stand }, "en-US", t);
  assert.match(tiles[2].value, /^1,495 · .*capitalPct.*"pct":"\+2\.3%".* · .*breakEven\.capital\.not_covered/);
  assert.match(tiles[3].value, /^1,446 · .*assetPct.*"pct":"\+1\.1%".* · .*breakEven\.asset\.ahead/);
  // A status with no price is the reason itself, never a number.
  const reasons = {
    ...view,
    whereYouStand: {
      ...stand,
      capitalBreakEven: { value: null, reasonCodes: ["break_even_covered_at_any_price"], status: "covered_at_any_price", movePct: null },
      assetBreakEven: { value: null, reasonCodes: ["volatile_asset_is_aero"], status: "unavailable", marginPct: null },
    },
  };
  const unavailable = mapWhereYouStand(reasons, "en-US", t);
  assert.match(unavailable[2].value, /break_even_covered_at_any_price/);
  assert.match(unavailable[3].value, /volatile_asset_is_aero/);
});

test("each re-range card shows its new capital break-even price or why it has none (spec 020 Q7)", async () => {
  const view = await reference();
  const withFigures = {
    ...view,
    newCapitalBreakEven: {
      widened: { value: 1_508, reasonCodes: [], status: "not_covered", movePct: 0.0316 },
      centered: { value: null, reasonCodes: ["break_even_unreachable"], status: "unreachable", movePct: null },
    },
  };
  const cards = mapOptions(withFigures, "en-US", t, { canTransact: true });
  const row = (key: string) => cards.find((card) => card.key === key)!.rows.find((item) => item.key === "newCapitalBreakEven")!.value;
  assert.match(row("widened"), /^1,508 · .*"pct":"\+3\.16%"/);
  assert.match(row("centered"), /break_even_unreachable/);
  assert.doesNotMatch(row("centered"), /not_implemented/);
  // No figure for an option at all: the deposit's capital is not materialized.
  assert.match(row("band_1h"), /break_even_inputs_not_materialized/);
});

test("a badge decided by the 24 h window while the 7-day one disagrees says so, without a new badge (spec 020 Q3)", async () => {
  const disagree = mapStatusBadge({ kind: "volatility_above_break_even", sigmaDay: 1.25, sigmaWeek: 0.1, sigmaStar: 0.5, weekDisagrees: true }, "en-US", t);
  assert.equal(disagree.label, "rebalance:decision.badge.volatilityAbove");
  assert.equal(disagree.note, "rebalance:decision.badge.weekDisagrees");
  assert.equal(mapStatusBadge({ kind: "volatility_above_break_even", sigmaDay: 1, sigmaWeek: 1, sigmaStar: 0.5, weekDisagrees: false }, "en-US", t).note, null);
  const view = await reference();
  const above = { ...view, badge: { kind: "volatility_above_break_even" as const, sigmaDay: 1.25, sigmaWeek: 0.1, sigmaStar: 0.5, weekDisagrees: true } };
  assert.equal(mapVolatility(above, "en-US", t).weekNote, "rebalance:decision.badge.weekDisagrees");
  assert.equal(mapVolatility(view, "en-US", t).weekNote, null);
});
