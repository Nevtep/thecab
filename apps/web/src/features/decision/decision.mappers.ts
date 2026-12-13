/**
 * View models of the position cockpit (spec 020): the server computed every number; these mappers only format,
 * label, attach the formula tooltips (FR-011) and decide which buttons are enabled (FR-008, FR-010).
 */
import { formatNumber, formatPercent, formatSignedPercent, formatSignedUsd, formatTokenAmount, formatUnit, formatUsd } from "@/i18n/formatters";
import type { ReRangeOption, StatusBadge, WaitOption } from "@/rebalance/decision/options";
import type { DecisionView } from "@/server/rebalance/decision.service";

export type Translate = (key: string, options?: Record<string, unknown>) => string;
export type DecisionTone = "success" | "warning" | "danger" | "neutral" | "info";
export type Timeframe = "h1" | "h4" | "d1";
export type DecisionSection = "status" | "market" | "options";

export type FigureViewModel = { key: string; label: string; value: string; tooltip: string };
export type OptionViewModel = {
  key: string;
  title: string;
  leading: boolean;
  rows: FigureViewModel[];
  action: { label: string; disabled: boolean; disabledReason: string | null; range: { tickLower: number; tickUpper: number } | null };
  reasons: string[];
};

const EMPTY = "—";
const NS = "rebalance:decision";
/** Inputs without which the model numbers are unavailable and re-range buttons stay disabled (FR-010). */
const BLOCKING = new Set(["reward_rate_unavailable", "volatility_unavailable", "volatility_not_positive", "quote_price_unavailable"]);
const UNSUPPORTED_MANAGER = "rebalance_manager_unsupported";

function formatters(locale: string) {
  const pct = (value: number | null | undefined) => (value === null || value === undefined ? EMPTY : formatPercent(value, locale));
  return {
    pct,
    usd: (value: number | null | undefined) => (value === null || value === undefined ? EMPTY : formatUsd(value, locale)),
    signed: (value: number | null | undefined) => (value === null || value === undefined ? EMPTY : formatSignedUsd(value, locale)),
    price: (value: number | null | undefined) => (value === null || value === undefined ? EMPTY : formatNumber(value, locale, { maximumSignificantDigits: 6 })),
    amount: (value: number | null | undefined) => (value === null || value === undefined ? EMPTY : formatTokenAmount(value, locale, { maximumFractionDigits: 4 })),
    days: (value: number | null | undefined) => (value === null || value === undefined ? EMPTY : formatUnit(value, locale, "day", { maximumFractionDigits: 2 })),
    ratio: (value: number | null | undefined) => (value === null || value === undefined ? EMPTY : formatNumber(value, locale, { maximumFractionDigits: 2 })),
  };
}

const figure = (t: Translate, key: string, value: string, options?: Record<string, unknown>): FigureViewModel => ({
  key,
  label: t(`${NS}.figures.${key}.label`, options),
  value,
  tooltip: t(`${NS}.figures.${key}.tooltip`, options),
});

const reasonTexts = (t: Translate, codes: string[]) => [...new Set(codes)].map((code) => t(`coverage:reasons.${code}`, { defaultValue: code }));

/** FR-001 status strip: side, distance, time since the exit, the token held, and the reward rate lost so far. */
export function mapStatusStrip(view: DecisionView, locale: string, t: Translate, now: Date) {
  const f = formatters(locale);
  const { position } = view;
  if (position.inRange) return { tone: "success" as DecisionTone, text: t(`${NS}.strip.inRange`) };
  const hours = position.exitedAt ? (now.getTime() - Date.parse(position.exitedAt)) / 3_600_000 : null;
  const value0 = position.amounts.amount0 * position.price;
  const total = value0 + position.amounts.amount1;
  const share0 = total > 0 ? value0 / total : null;
  const held = share0 === null ? EMPTY : share0 >= 0.5
    ? `${f.pct(share0)} ${view.tokens.token0.symbol}`
    : `${f.pct(1 - share0)} ${view.tokens.token1.symbol}`;
  const lost = hours !== null && view.rewardRate.perDayUsd !== null ? (view.rewardRate.perDayUsd / 24) * hours : null;
  return {
    tone: "warning" as DecisionTone,
    text: t(`${NS}.strip.outOfRange`, {
      side: t(`${NS}.side.${position.exitSide ?? "below"}`),
      distance: f.pct(position.distancePct),
      since: hours === null ? t(`${NS}.strip.sinceUnknown`) : t(`${NS}.strip.since`, { elapsed: formatUnit(Math.max(0, Math.round(hours)), locale, "hour") }),
      held,
    }),
    lost: t(`${NS}.strip.lost`, { amount: f.usd(lost) }),
    reasons: reasonTexts(t, position.exitReasonCode ? [position.exitReasonCode] : []),
  };
}

/** Age of the live position state; a last-good copy (the live read failed) says so. */
export function mapLiveAge(view: DecisionView, locale: string, t: Translate) {
  const minutes = view.live.ageSeconds / 60;
  const age = minutes < 1
    ? formatUnit(Math.max(0, Math.round(view.live.ageSeconds)), locale, "second")
    : formatUnit(Math.round(minutes), locale, "minute");
  return t(view.live.source === "last_good" ? `${NS}.live.lastGood` : `${NS}.live.fresh`, { age, block: view.live.blockNumber });
}

/** FR-002: the four "where you stand" tiles, each with its formula. */
export function mapWhereYouStand(view: DecisionView, locale: string, t: Translate): FigureViewModel[] {
  const f = formatters(locale);
  const stand = view.whereYouStand;
  /** The price with its percentage and status, or why there is none (reason codes keep their meaning, spec 018). */
  const breakEvenText = (item: { value: number | null; reasonCodes: string[]; status: string | null }, pct: number | null, kind: "capital" | "asset") => {
    if (item.value === null) return t(`${NS}.unavailable`, { reason: reasonTexts(t, item.reasonCodes).join(" · ") });
    const status = item.status && item.status !== "unavailable" ? t(`${NS}.breakEven.${kind}.${item.status}`, { defaultValue: "" }) : "";
    const move = pct === null ? "" : t(`${NS}.breakEven.${kind}Pct`, { pct: formatSignedPercent(pct, locale) });
    return [f.price(item.value), move, status].filter((part) => part !== "").join(" · ");
  };
  const orReasons = (value: number | null, reasonCodes: string[], text: string) => (value === null
    ? t(`${NS}.unavailable`, { reason: reasonTexts(t, reasonCodes).join(" · ") })
    : text);
  return [
    {
      ...figure(t, "againstCapital", orReasons(
        stand.resultVsCapitalUsd.withAero.value,
        stand.resultVsCapitalUsd.withAero.reasonCodes,
        f.signed(stand.resultVsCapitalUsd.withAero.value),
      )),
      tooltip: t(`${NS}.figures.againstCapital.tooltip`, { withoutAero: f.signed(stand.resultVsCapitalUsd.withoutAero.value) }),
    },
    figure(t, "againstHolding", orReasons(
      stand.differenceVsHoldingUsd.value,
      stand.differenceVsHoldingUsd.reasonCodes,
      f.signed(stand.differenceVsHoldingUsd.value),
    ), { il: f.signed(stand.ilUsd) }),
    figure(t, "capitalBreakEven", breakEvenText(stand.capitalBreakEven, stand.capitalBreakEven.movePct, "capital"), { symbol: stand.breakEvenAsset.symbol ?? EMPTY }),
    figure(t, "assetBreakEven", breakEvenText(stand.assetBreakEven, stand.assetBreakEven.marginPct, "asset"), { symbol: stand.breakEvenAsset.symbol ?? EMPTY }),
    figure(t, "pendingAero", stand.pendingAero.amount === null
      ? EMPTY
      : t(`${NS}.figures.pendingAero.value`, { amount: f.amount(stand.pendingAero.amount), usd: f.usd(stand.pendingAero.usd) })),
  ];
}

/** FR-003 to FR-005: realized volatility of both windows next to σ*, with the below/near/above state. */
export function mapVolatility(view: DecisionView, locale: string, t: Translate) {
  const f = formatters(locale);
  const { volatility } = view.market;
  const row = (window: "day" | "week") => {
    const value = volatility[window];
    const state = view.decision.sigmaStates[window];
    return {
      ...figure(t, window === "day" ? "volatilityDay" : "volatilityWeek", value.status === "ok" ? f.pct(value.sigmaAnnual) : EMPTY),
      state: state ? t(`${NS}.state.${state}`) : null,
      tone: (state === "above" ? "danger" : state === "near" ? "warning" : state === "below" ? "success" : "neutral") as DecisionTone,
      asOf: value.status === "ok" ? value.asOf : null,
      // Stored prices may be hours old next to live position state: the window's end is always shown.
      asOfLabel: value.status === "ok"
        ? t(`${NS}.market.asOf`, { time: new Date(value.asOf).toLocaleString(locale, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }) })
        : null,
      reasons: value.status === "ok" ? [] : reasonTexts(t, [value.reasonCode]),
    };
  };
  return {
    rows: [row("day"), row("week")],
    sigmaStar: figure(t, "sigmaStar", f.pct(view.decision.sigmaStar)),
    widthNote: t(`${NS}.widthNote`),
    // Amendment (Q3): the 24 h window decides the badge; the 7-day one disagreeing is stated, never hidden.
    weekNote: view.badge.kind === "volatility_above_break_even" && view.badge.weekDisagrees ? t(`${NS}.badge.weekDisagrees`) : null,
  };
}

/** FR-003: chart rows of one timeframe; the range edges and the entry price are constant lines. */
export function mapChartRows(view: DecisionView, timeframe: Timeframe, locale: string) {
  return view.market.candles[timeframe].map((candle) => ({
    time: new Date(candle.time).toLocaleString(locale, timeframe === "d1" ? { month: "short", day: "numeric" } : { month: "short", day: "numeric", hour: "2-digit" }),
    price: candle.price,
    rangeLower: view.position.range.lower,
    rangeUpper: view.position.range.upper,
    entry: view.position.entryPrice.value,
    bbLower: candle.bollinger?.lower ?? null,
    bbUpper: candle.bollinger?.upper ?? null,
    ma7: candle.ma[7],
    ma30: candle.ma[30],
    ma99: candle.ma[99],
    ema7: candle.ema[7],
    ema30: candle.ema[30],
    ema99: candle.ema[99],
  }));
}

/** FR-006: the new range's capital break-even price with its move, or the reason codes of spec 018 FR-015. */
function newCapitalText(option: ReRangeOption, view: DecisionView, locale: string, t: Translate) {
  const f = formatters(locale);
  const item = view.newCapitalBreakEven[option.kind];
  if (!item || item.value === null) return t(`${NS}.unavailable`, { reason: reasonTexts(t, item?.reasonCodes ?? ["break_even_inputs_not_materialized"]).join(" · ") });
  return item.movePct === null
    ? f.price(item.value)
    : `${f.price(item.value)} · ${t(`${NS}.breakEven.capitalPct`, { pct: formatSignedPercent(item.movePct, locale) })}`;
}

function reRangeRows(option: ReRangeOption, view: DecisionView, locale: string, t: Translate): FigureViewModel[] {
  const f = formatters(locale);
  const symbol = (token: 0 | 1) => (token === 0 ? view.tokens.token0.symbol : view.tokens.token1.symbol);
  return [
    figure(t, "range", `${f.price(option.range.lower)} – ${f.price(option.range.upper)}`),
    figure(t, "swap", option.swap
      ? t(`${NS}.figures.swap.value`, { amount: f.amount(option.swap.amountIn), symbol: symbol(option.swap.sellToken), fee: f.usd(option.swap.feeCostUsd) })
      : t(`${NS}.figures.swap.none`)),
    figure(t, "exposure", `${f.amount(option.exposure.amount0)} ${view.tokens.token0.symbol} + ${f.amount(option.exposure.amount1)} ${view.tokens.token1.symbol}`),
    figure(t, "rewardRate", option.rewardRatePerDayUsd === null ? EMPTY : t(`${NS}.perDay`, { amount: f.usd(option.rewardRatePerDayUsd) })),
    figure(t, "ilEdges", t(`${NS}.figures.ilEdges.value`, { below: f.usd(option.ilUsd.below), above: f.usd(option.ilUsd.above) })),
    figure(t, "daysToCover", t(`${NS}.figures.daysToCover.value`, { below: f.days(option.daysToCover.below), above: f.days(option.daysToCover.above) })),
    figure(t, "expectedDays", t(`${NS}.windows`, { day: f.days(option.expectedDays.day), week: f.days(option.expectedDays.week) })),
    figure(t, "coverage", t(`${NS}.windows`, { day: f.ratio(option.coverage.day), week: f.ratio(option.coverage.week) })),
    figure(t, "newCapitalBreakEven", newCapitalText(option, view, locale, t), { symbol: view.whereYouStand.breakEvenAsset.symbol ?? EMPTY }),
  ];
}

function waitRows(option: WaitOption, view: DecisionView, locale: string, t: Translate): FigureViewModel[] {
  const f = formatters(locale);
  const touch = (hours: 6 | 24 | 72) => t(`${NS}.windows`, { day: f.pct(option.touch.day[hours]), week: f.pct(option.touch.week[hours]) });
  return [
    figure(t, "rateLost", option.rateLostPerHourUsd === null ? EMPTY : t(`${NS}.perHour`, { amount: f.usd(option.rateLostPerHourUsd) })),
    figure(t, "touch6", touch(6)),
    figure(t, "touch24", touch(24)),
    figure(t, "touch72", touch(72)),
    figure(t, "exposure", `${f.amount(option.exposure.amount0)} ${view.tokens.token0.symbol} + ${f.amount(option.exposure.amount1)} ${view.tokens.token1.symbol}`),
  ];
}

/** FR-006 to FR-008: one card per option, in the server's coverage order; the leader is highlighted only by its number. */
/**
 * `canTransact` is transaction eligibility (the chain's rebalance position manager); read-only analysis does not
 * depend on it, only the signing buttons do.
 */
export function mapOptions(view: DecisionView, locale: string, t: Translate, eligibility: { canTransact: boolean }): OptionViewModel[] {
  const leader = view.decision.options.find((option) => option.kind !== "wait" && option.kind !== "exit");
  const cards = view.decision.options.map((option): OptionViewModel => {
    if (option.kind === "wait") {
      return {
        key: "wait",
        title: t(`${NS}.options.wait`),
        leading: false,
        rows: waitRows(option, view, locale, t),
        action: { label: t(`${NS}.actions.wait`), disabled: true, disabledReason: t(`${NS}.actions.noTransaction`), range: null },
        reasons: reasonTexts(t, option.reasonCodes),
      };
    }
    if (option.kind === "exit") {
      return {
        key: "exit",
        title: t(`${NS}.options.exit`),
        leading: false,
        rows: [figure(t, "exposure", `${formatters(locale).amount(option.exposure.amount0)} ${view.tokens.token0.symbol} + ${formatters(locale).amount(option.exposure.amount1)} ${view.tokens.token1.symbol}`)],
        action: { label: t(`${NS}.actions.exit`), disabled: true, disabledReason: t("coverage:reasons.action_not_in_rebalance_plan"), range: null },
        reasons: [],
      };
    }
    const blocked = [
      ...option.reasonCodes.filter((code) => BLOCKING.has(code)),
      ...(eligibility.canTransact ? [] : [UNSUPPORTED_MANAGER]),
    ];
    return {
      key: option.kind,
      title: t(`${NS}.options.${option.kind}`, { distance: formatPercent(view.widenDistancePct, locale) }),
      leading: option === leader && (option.coverage.day !== null || option.coverage.week !== null),
      rows: reRangeRows(option, view, locale, t),
      action: {
        label: t(option.kind === "widened" ? `${NS}.actions.widen` : `${NS}.actions.reRange`),
        disabled: blocked.length > 0,
        disabledReason: blocked.length > 0 ? reasonTexts(t, blocked).join(" · ") : null,
        range: { tickLower: option.range.tickLower, tickUpper: option.range.tickUpper },
      },
      reasons: reasonTexts(t, option.reasonCodes),
    };
  });
  const unavailable = view.decision.unavailableOptions.map((option): OptionViewModel => ({
    key: option.kind,
    title: t(`${NS}.options.${option.kind}`, { distance: formatPercent(view.widenDistancePct, locale) }),
    leading: false,
    rows: [],
    action: { label: t(`${NS}.actions.reRange`), disabled: true, disabledReason: reasonTexts(t, option.reasonCodes).join(" · "), range: null },
    reasons: reasonTexts(t, option.reasonCodes),
  }));
  return [...cards, ...unavailable];
}

/** FR-007: the deciding numbers in one sentence, never a bare "recommended". */
export function mapSummary(view: DecisionView, locale: string, t: Translate) {
  const f = formatters(locale);
  const summary = view.summary;
  if (!summary) return null;
  return t(`${NS}.summary`, {
    option: t(`${NS}.options.${summary.leader}`, { distance: formatPercent(view.widenDistancePct, locale) }),
    sigmaDay: f.pct(summary.sigmaDay),
    coverageDay: f.pct(summary.bestCoverageDay),
    sigmaWeek: f.pct(summary.sigmaWeek),
    coverageWeek: f.pct(summary.bestCoverageWeek),
    waitCost: f.usd(summary.waitCostPerHourUsd),
    distance: f.pct(summary.distancePct),
  });
}

/** FR-009: the user's other closed positions in this pool. */
export function mapHistory(view: DecisionView, locale: string, t: Translate) {
  const f = formatters(locale);
  return {
    note: t(view.history.isHint ? `${NS}.history.hint` : `${NS}.history.rule`, { count: view.history.closedCount }),
    rows: view.history.rows.map((row) => ({
      key: row.depositId,
      label: `#${row.depositId.split(":").at(-1)}`,
      width: f.pct(row.widthPct),
      duration: f.days(row.durationDays),
      volatility: f.pct(row.volatilityAtEntry),
      coverage: f.ratio(row.coverageAchieved),
      netLp: f.signed(row.netLpResultUsd),
      reasons: reasonTexts(t, row.reasonCodes).join(" · "),
    })),
  };
}

/** FR-012 badge: a fact with its number, never an order. */
export function mapStatusBadge(badge: StatusBadge, locale: string, t: Translate): { label: string; tone: DecisionTone; section: DecisionSection; note: string | null } {
  const pct = (value: number) => formatPercent(value, locale);
  switch (badge.kind) {
    case "in_range":
      return {
        label: badge.covers === null || badge.sigmaDay === null
          ? t(`${NS}.badge.inRange`)
          : t(badge.covers ? `${NS}.badge.inRangeCovers` : `${NS}.badge.inRangeNotCovers`, { sigma: pct(badge.sigmaDay) }),
        tone: "success",
        section: "market",
        note: null,
      };
    case "near_range":
      return { label: t(`${NS}.badge.nearRange`, { chance: pct(badge.touch24h) }), tone: "info", section: "status", note: null };
    case "rerange_covers":
      return { label: t(`${NS}.badge.reRangeCovers`), tone: "warning", section: "options", note: null };
    case "volatility_above_break_even":
      return { label: t(`${NS}.badge.volatilityAbove`), tone: "danger", section: "market", note: badge.weekDisagrees ? t(`${NS}.badge.weekDisagrees`) : null };
    default:
      return { label: t(`${NS}.badge.unavailable`, { reason: reasonTexts(t, badge.reasonCodes).join(" · ") }), tone: "neutral", section: "status", note: null };
  }
}
