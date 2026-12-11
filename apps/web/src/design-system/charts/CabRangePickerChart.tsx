"use client";

import { useMemo, useRef, useState } from "react";
import {
  Area,
  CartesianGrid,
  ComposedChart,
  Line,
  LineChart,
  ReferenceArea,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";

import { CabChartFrame } from "@/design-system/charts/CabChartFrame";
import { CabButton } from "@/design-system/primitives/CabButton";
import { CabInput } from "@/design-system/primitives/CabInput";
import { CabStack } from "@/design-system/primitives/CabStack";
import { CabSwitch } from "@/design-system/primitives/CabSwitch";
import { CabText } from "@/design-system/primitives/CabText";
import { cabColors } from "@/design-system/tokens";
import {
  dragEdge,
  editDisplayedEdge,
  rangeShortcut,
  stepDisplayedEdge,
  type DisplayedEdge,
  type RangeShortcut,
} from "@/rebalance/rangePicker";
import { rangePrices, tickToPrice, type TickRange } from "@/rebalance/tickMath";

export type CabRangePickerSegment = { tickLower: number; tickUpper: number; liquidity: number };
export type CabRangePickerPricePoint = { timestamp: string; price: number };

export type CabRangePickerLabels = {
  title: string;
  subtitle?: string;
  /** Unit of the shown prices, e.g. "USDC per WETH"; given for each quote direction. */
  quote: { direct: string; inverted: string };
  min: string;
  max: string;
  currentPrice: string;
  invert: string;
  decrease: string;
  increase: string;
  liquidity: string;
  priceHistory: string;
  liquidityUnavailable: string;
  priceHistoryUnavailable: string;
  shortcuts: Record<RangeShortcut, string>;
};

export type CabRangePickerChartProps = {
  /** Active liquidity per tick-spacing segment around the price; null when it could not be read. */
  liquidity: CabRangePickerSegment[] | null;
  /** Pool price per day, token1 per token0. */
  priceHistory: CabRangePickerPricePoint[];
  tick: number;
  tickSpacing: number;
  decimals0: number;
  decimals1: number;
  range: TickRange;
  /** The position's range today, drawn for reference. */
  currentRange?: TickRange;
  onRangeChange: (range: TickRange) => void;
  inverted: boolean;
  onInvertedChange: (inverted: boolean) => void;
  /** Typical daily price move (0.05 = 5 %); null hides that shortcut. */
  dailyMove: number | null;
  labels: CabRangePickerLabels;
  height?: number;
};

const SHORTCUTS: RangeShortcut[] = ["current_width", "one_tick", "daily_move", "full"];

function formatPrice(value: number) {
  if (!Number.isFinite(value) || value <= 0) return "—";
  if (value >= 1e6 || value < 1e-6) return value.toExponential(4);
  return value.toPrecision(6).replace(/\.?0+$/, "");
}

/**
 * Range picker of a concentrated-liquidity position: the pool's liquidity with the range band, draggable by its
 * edges, the price history with the same band, min and max fields stepping one tick, an inverted quote and
 * shortcuts. Presentational: it reports ranges, always on valid ticks, and keeps none of its own.
 */
export function CabRangePickerChart({
  liquidity,
  priceHistory,
  tick,
  tickSpacing,
  decimals0,
  decimals1,
  range,
  currentRange,
  onRangeChange,
  inverted,
  onInvertedChange,
  dailyMove,
  labels,
  height = 220,
}: CabRangePickerChartProps) {
  const held = useRef<"lower" | "upper" | null>(null);
  const [drafts, setDrafts] = useState<Partial<Record<DisplayedEdge, string>>>({});

  const shownPrice = (value: number) => (inverted ? 1 / value : value);
  const priceAtTick = (value: number) => shownPrice(tickToPrice(value, decimals0, decimals1));
  const shown = rangePrices(range, decimals0, decimals1, inverted);
  const current = priceAtTick(tick);

  const liquidityData = useMemo(
    () => (liquidity ?? []).map((segment) => ({ tick: segment.tickLower, liquidity: segment.liquidity })),
    [liquidity],
  );
  const historyData = useMemo(
    () => priceHistory.map((point) => ({ timestamp: point.timestamp, price: inverted ? 1 / point.price : point.price })),
    [priceHistory, inverted],
  );

  const pointerTick = (state: unknown) => {
    const label = (state as { activeLabel?: number | string } | null)?.activeLabel;
    const value = Number(label);
    return Number.isFinite(value) ? value + tickSpacing / 2 : null;
  };
  const startDrag = (state: unknown) => {
    const value = pointerTick(state);
    if (value === null) return;
    held.current = Math.abs(value - range.tickLower) <= Math.abs(value - range.tickUpper) ? "lower" : "upper";
    onRangeChange(dragEdge(range, value, tickSpacing, held.current));
  };
  const moveDrag = (state: unknown) => {
    const value = pointerTick(state);
    if (held.current && value !== null) onRangeChange(dragEdge(range, value, tickSpacing, held.current));
  };
  const endDrag = () => {
    held.current = null;
  };

  const commit = (edge: DisplayedEdge) => {
    const typed = drafts[edge];
    setDrafts((previous) => ({ ...previous, [edge]: undefined }));
    if (typed === undefined) return;
    const next = editDisplayedEdge(range, edge, Number(typed.replace(",", ".")), inverted, decimals0, decimals1, tickSpacing);
    if (next) onRangeChange(next);
  };

  const edgeField = (edge: DisplayedEdge) => (
    <CabStack gap="$1" flex={1} minWidth={150}>
      <CabText variant="caption" color={cabColors.text.muted} fontSize={12}>
        {edge === "min" ? labels.min : labels.max}
      </CabText>
      <CabStack row gap="$1" alignItems="center">
        <CabButton
          tone="secondary"
          controlSize="sm"
          aria-label={`${labels.decrease} ${edge === "min" ? labels.min : labels.max}`}
          onPress={() => onRangeChange(stepDisplayedEdge(range, edge, -1, inverted, tickSpacing))}
        >
          −
        </CabButton>
        <CabInput
          controlSize="sm"
          flex={1}
          inputMode="decimal"
          aria-label={edge === "min" ? labels.min : labels.max}
          value={drafts[edge] ?? formatPrice(edge === "min" ? shown.lower : shown.upper)}
          onChangeText={(text: string) => setDrafts((previous) => ({ ...previous, [edge]: text }))}
          onBlur={() => commit(edge)}
          onSubmitEditing={() => commit(edge)}
        />
        <CabButton
          tone="secondary"
          controlSize="sm"
          aria-label={`${labels.increase} ${edge === "min" ? labels.min : labels.max}`}
          onPress={() => onRangeChange(stepDisplayedEdge(range, edge, 1, inverted, tickSpacing))}
        >
          +
        </CabButton>
      </CabStack>
    </CabStack>
  );

  const quote = inverted ? labels.quote.inverted : labels.quote.direct;

  return (
    <CabChartFrame
      title={labels.title}
      subtitle={labels.subtitle ?? quote}
      height={height}
      ariaLabel={labels.title}
      summary={`${labels.min} ${formatPrice(shown.lower)} · ${labels.max} ${formatPrice(shown.upper)} · ${labels.currentPrice} ${formatPrice(current)} ${quote}`}
      actions={<CabSwitch checked={inverted} onCheckedChange={onInvertedChange} label={labels.invert} />}
      footer={
        <CabStack gap="$3">
          <CabStack row gap="$3" flexWrap="wrap">
            {edgeField("min")}
            {edgeField("max")}
          </CabStack>
          <CabText variant="caption" color={cabColors.text.secondary} fontSize={12}>
            {labels.currentPrice}: {formatPrice(current)} {quote}
          </CabText>
          <CabStack row gap="$2" flexWrap="wrap">
            {SHORTCUTS.map((kind) => {
              const next = rangeShortcut(kind, { tick, tickSpacing, decimals0, decimals1, current: currentRange ?? range, dailyMove });
              return (
                <CabButton key={kind} tone="ghost" controlSize="sm" disabled={!next} onPress={() => next && onRangeChange(next)}>
                  {labels.shortcuts[kind]}
                </CabButton>
              );
            })}
          </CabStack>
          <CabText variant="caption" color={cabColors.text.muted} fontSize={12}>
            {labels.priceHistory}
          </CabText>
          {historyData.length > 1 ? (
            <div style={{ width: "100%", height: 120 }}>
              <ResponsiveContainer>
                <LineChart data={historyData} margin={{ top: 4, right: 8, bottom: 4, left: 2 }}>
                  <CartesianGrid stroke={cabColors.surface.border} strokeDasharray="3 3" />
                  <XAxis dataKey="timestamp" stroke={cabColors.text.muted} tick={{ fontSize: 11 }} minTickGap={24} />
                  <YAxis stroke={cabColors.text.muted} tick={{ fontSize: 11 }} width={64} domain={["auto", "auto"]} tickFormatter={formatPrice} />
                  <ReferenceArea y1={shown.lower} y2={shown.upper} fill={cabColors.brandExtended.signalTealGlow} stroke={cabColors.brandExtended.signalTealMuted} />
                  <Line type="monotone" dataKey="price" stroke={cabColors.brand.electricBlue} dot={false} strokeWidth={2} isAnimationActive={false} />
                </LineChart>
              </ResponsiveContainer>
            </div>
          ) : (
            <CabText variant="caption" color={cabColors.text.muted} fontSize={12}>
              {labels.priceHistoryUnavailable}
            </CabText>
          )}
        </CabStack>
      }
    >
      {liquidity ? (
        <ResponsiveContainer>
          <ComposedChart
            data={liquidityData}
            margin={{ top: 4, right: 8, bottom: 4, left: 2 }}
            onMouseDown={startDrag}
            onMouseMove={moveDrag}
            onMouseUp={endDrag}
            onMouseLeave={endDrag}
          >
            <CartesianGrid stroke={cabColors.surface.border} strokeDasharray="3 3" />
            <XAxis
              dataKey="tick"
              type="number"
              domain={["dataMin", "dataMax"]}
              stroke={cabColors.text.muted}
              tick={{ fontSize: 11 }}
              tickFormatter={(value: number) => formatPrice(priceAtTick(value))}
              minTickGap={32}
              reversed={inverted}
            />
            <YAxis hide />
            <Tooltip
              labelFormatter={(value) => `${formatPrice(priceAtTick(Number(value)))} ${quote}`}
              formatter={(value) => [Number(value).toExponential(3), labels.liquidity]}
              contentStyle={{
                backgroundColor: cabColors.surface.elevatedSurface,
                border: `1px solid ${cabColors.surface.border}`,
                borderRadius: 8,
              }}
              labelStyle={{ color: cabColors.text.secondary, fontSize: 12 }}
              itemStyle={{ color: cabColors.text.primary, fontSize: 12 }}
            />
            {currentRange ? (
              <ReferenceArea x1={currentRange.tickLower} x2={currentRange.tickUpper} fill={cabColors.dataViz.slate} fillOpacity={0.12} />
            ) : null}
            <Area type="stepAfter" dataKey="liquidity" stroke={cabColors.dataViz.cobalt} fill={cabColors.dataViz.cobalt} fillOpacity={0.35} isAnimationActive={false} />
            <ReferenceArea
              x1={range.tickLower}
              x2={range.tickUpper}
              fill={cabColors.brandExtended.signalTealGlow}
              stroke={cabColors.brandExtended.signalTealUi}
              strokeWidth={2}
            />
            <ReferenceLine x={tick} stroke={cabColors.brand.cabGold} strokeDasharray="4 3" />
          </ComposedChart>
        </ResponsiveContainer>
      ) : (
        <CabText variant="caption" color={cabColors.text.muted} fontSize={12}>
          {labels.liquidityUnavailable}
        </CabText>
      )}
    </CabChartFrame>
  );
}
