import assert from "node:assert/strict";
import test from "node:test";

import { deps, input, NOW } from "@/server/rebalance/__fixtures__/decisionReference";
import { readDecision, type DecisionView } from "@/server/rebalance/decision.service";

import { mapOptions, mapStatusBadge, mapStatusStrip, mapSummary, mapVolatility, mapWhereYouStand, mapHistory } from "./decision.mappers";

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
  assert.deepEqual(tiles.map((tile) => tile.key), ["againstCapital", "againstHolding", "capitalBreakEven", "pendingAero"]);
  assert.match(tiles[0].value, /^-\$789/);
  assert.match(tiles[1].value, /^\+\$128|^\+\$129/);
  assert.match(tiles[2].value, /break_even_price_not_implemented/);
  assert.match(tiles[3].value, /"amount":"1,169\.65","usd":"\$382/);
  assert.ok(tiles.every((tile) => tile.tooltip.includes(".tooltip")));
});

test("volatility shows both windows with their state against σ*", async () => {
  const volatility = mapVolatility(await reference(), "en-US", t);
  assert.equal(volatility.rows[0].value, "81%");
  assert.equal(volatility.rows[1].value, "0%");
  assert.equal(volatility.rows[0].tone, "warning");
  assert.match(volatility.sigmaStar.value, /^79/);
});

test("options keep the server order, highlight only the leader with a number, and gate buttons on missing inputs", async () => {
  const view = await reference();
  const cards = mapOptions(view, "en-US", t);
  assert.equal(cards[0].leading, true);
  assert.equal(cards.filter((card) => card.leading).length, 1);
  assert.deepEqual(cards[0].action.range, { tickLower: view.decision.options[0].kind === "wait" || view.decision.options[0].kind === "exit" ? 0 : view.decision.options[0].range.tickLower, tickUpper: view.decision.options[0].kind === "wait" || view.decision.options[0].kind === "exit" ? 0 : view.decision.options[0].range.tickUpper });
  assert.equal(cards[0].action.disabled, false);
  const exit = cards.find((card) => card.key === "exit")!;
  assert.equal(exit.action.disabled, true);
  const wait = cards.find((card) => card.key === "wait")!;
  assert.deepEqual(wait.rows.map((row) => row.key), ["rateLost", "touch6", "touch24", "touch72", "exposure"]);

  const blocked = mapOptions({ ...view, decision: { ...view.decision, options: view.decision.options.map((option) => (option.kind === "wait" || option.kind === "exit" ? option : { ...option, reasonCodes: ["reward_rate_unavailable"] })) } }, "en-US", t);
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
  assert.deepEqual(mapStatusBadge({ kind: "near_range", touch24h: 0.908 }, "en-US", t), { label: 'rebalance:decision.badge.nearRange{"chance":"90.8%"}', tone: "info", section: "status" });
  assert.equal(mapStatusBadge({ kind: "in_range", sigmaDay: 0.81, covers: false }, "en-US", t).label, 'rebalance:decision.badge.inRangeNotCovers{"sigma":"81%"}');
  assert.equal(mapStatusBadge({ kind: "rerange_covers", sigmaDay: 0.3, sigmaStar: 0.79 }, "en-US", t).section, "options");
  assert.equal(mapStatusBadge({ kind: "volatility_above_break_even", sigmaDay: 1, sigmaWeek: 1, sigmaStar: 0.5 }, "en-US", t).tone, "danger");
  assert.match(mapStatusBadge({ kind: "unavailable", reasonCodes: ["volatility_unavailable"] }, "en-US", t).label, /volatility_unavailable/);
});
