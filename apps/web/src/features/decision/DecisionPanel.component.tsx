"use client";

import {
  CabAccordion,
  CabBadge,
  CabButton,
  CabCard,
  CabDataPanel,
  CabInput,
  CabKeyValueList,
  CabLineChart,
  CabStack,
  CabText,
  CabTooltip,
  cabColors,
} from "@/design-system";
import { RebalanceButton } from "@/features/rebalance/RebalanceButton";
import type { RebalancePositionRef } from "@/features/rebalance/rebalance.queries";

import type { DecisionTone, FigureViewModel, OptionViewModel, Timeframe } from "./decision.mappers";

export type DecisionPanelViewModel = {
  title: string;
  disclaimer: string;
  liveAge: string;
  strip: { tone: DecisionTone; text: string; lost?: string; reasons?: string[] };
  tiles: FigureViewModel[];
  market: {
    title: string;
    chartRows: Array<Record<string, unknown>>;
    seriesLabels: Record<string, string>;
    emptyLabel: string;
    timeframes: Array<{ key: Timeframe; label: string }>;
    volatility: { rows: Array<FigureViewModel & { state: string | null; tone: DecisionTone; asOfLabel: string | null; reasons: string[] }>; sigmaStar: FigureViewModel; widthNote: string; weekNote: string | null };
    indicatorsNote: string;
  };
  summary: string | null;
  options: { title: string; cards: OptionViewModel[]; widenLabel: string; claimLabel: string; claimReason: string; aeroSwapNote: string; signatureNote: string };
  history: { title: string; note: string; headers: string[]; rows: Array<{ key: string; label: string; width: string; duration: string; volatility: string; coverage: string; netLp: string; reasons: string }> };
  notes: { title: string; items: string[] };
};

const SERIES = [
  { key: "price", color: cabColors.brand.signalTeal },
  { key: "rangeLower", color: cabColors.brand.cabGold },
  { key: "rangeUpper", color: cabColors.brand.cabGold },
  { key: "entry", color: cabColors.semantic.success },
  { key: "bbLower", color: cabColors.dataViz.slate },
  { key: "bbUpper", color: cabColors.dataViz.slate },
  { key: "ma7", color: cabColors.dataViz.amber },
  { key: "ma30", color: cabColors.dataViz.orange },
  { key: "ma99", color: cabColors.dataViz.violet },
  { key: "ema7", color: cabColors.dataViz.mint },
  { key: "ema30", color: cabColors.dataViz.cobalt },
  { key: "ema99", color: cabColors.dataViz.emerald },
] as const;

function Figure({ item }: { item: FigureViewModel }) {
  return (
    <CabTooltip label={item.tooltip}>
      <CabText variant="mono">{item.value}</CabText>
    </CabTooltip>
  );
}

const keyValues = (rows: FigureViewModel[]) => rows.map((row) => ({ key: row.key, label: row.label, value: <Figure item={row} /> }));

/** The position cockpit (spec 020 "UX layout"): status, where you stand, market, options, history, model notes. */
export function DecisionPanelView(input: {
  viewModel: DecisionPanelViewModel;
  /** Null when the position cannot be signed by the rebalance plan; the cards then carry the disabled reason. */
  position: RebalancePositionRef | null;
  timeframe: Timeframe;
  onTimeframe: (timeframe: Timeframe) => void;
  widenText: string;
  onWidenText: (text: string) => void;
  onWidenApply: () => void;
}) {
  const { viewModel } = input;
  return (
    <CabStack gap="$4">
      <CabStack gap="$1">
        <CabText variant="label">{viewModel.title}</CabText>
        <CabText variant="caption" color="$secondary">{viewModel.disclaimer}</CabText>
        <CabText variant="caption" color="$secondary">{viewModel.liveAge}</CabText>
      </CabStack>

      <section id="decision-status">
        <CabDataPanel>
          <CabStack row gap="$2" alignItems="center" flexWrap="wrap">
            <CabBadge tone={viewModel.strip.tone}>{viewModel.strip.text}</CabBadge>
            {viewModel.strip.lost ? <CabText variant="caption">{viewModel.strip.lost}</CabText> : null}
          </CabStack>
          {viewModel.strip.reasons?.map((reason) => <CabText key={reason} variant="caption" color="$secondary">{reason}</CabText>)}
        </CabDataPanel>
      </section>

      <CabStack row gap="$3" flexWrap="wrap">
        {viewModel.tiles.map((tile) => (
          <CabCard key={tile.key} density="compact">
            <CabText variant="caption">{tile.label}</CabText>
            <Figure item={tile} />
          </CabCard>
        ))}
      </CabStack>

      <section id="decision-market">
        <CabDataPanel>
          <CabStack row gap="$2" alignItems="center" flexWrap="wrap">
            <CabText variant="label">{viewModel.market.title}</CabText>
            {viewModel.market.timeframes.map((timeframe) => (
              <CabButton
                key={timeframe.key}
                controlSize="sm"
                tone={timeframe.key === input.timeframe ? "technical" : "ghost"}
                onPress={() => input.onTimeframe(timeframe.key)}
              >
                {timeframe.label}
              </CabButton>
            ))}
          </CabStack>
          {viewModel.market.chartRows.length > 0 ? (
            <CabLineChart
              data={viewModel.market.chartRows}
              xKey="time"
              height={260}
              series={SERIES.map((series) => ({ key: series.key, label: viewModel.market.seriesLabels[series.key], color: series.color }))}
            />
          ) : (
            <CabText variant="caption" color="$secondary">{viewModel.market.emptyLabel}</CabText>
          )}
          <CabText variant="caption" color="$secondary">{viewModel.market.indicatorsNote}</CabText>
          <CabKeyValueList
            items={[
              ...viewModel.market.volatility.rows.map((row) => ({
                key: row.key,
                label: row.label,
                value: (
                  <CabStack row gap="$2" alignItems="center">
                    <Figure item={row} />
                    {row.asOfLabel ? <CabText variant="caption" color="$secondary">{row.asOfLabel}</CabText> : null}
                    {row.state ? <CabBadge tone={row.tone}>{row.state}</CabBadge> : null}
                    {row.reasons.map((reason) => <CabText key={reason} variant="caption" color="$secondary">{reason}</CabText>)}
                  </CabStack>
                ),
              })),
              { key: "sigmaStar", label: viewModel.market.volatility.sigmaStar.label, value: <Figure item={viewModel.market.volatility.sigmaStar} /> },
            ]}
          />
          <CabText variant="caption" color="$secondary">{viewModel.market.volatility.widthNote}</CabText>
          {viewModel.market.volatility.weekNote ? <CabText variant="caption" color="$secondary">{viewModel.market.volatility.weekNote}</CabText> : null}
        </CabDataPanel>
      </section>

      {viewModel.summary ? <CabText variant="body">{viewModel.summary}</CabText> : null}

      <section id="decision-options">
        <CabStack gap="$3">
          <CabStack row gap="$2" alignItems="center" flexWrap="wrap">
            <CabText variant="label">{viewModel.options.title}</CabText>
            <CabText variant="caption">{viewModel.options.widenLabel}</CabText>
            <CabInput
              controlSize="sm"
              width={72}
              value={input.widenText}
              onChangeText={input.onWidenText}
              onBlur={input.onWidenApply}
              aria-label={viewModel.options.widenLabel}
            />
          </CabStack>
          <CabStack row gap="$3" flexWrap="wrap" alignItems="flex-start">
            {viewModel.options.cards.map((card) => (
              <CabCard key={card.key} density="compact" borderColor={card.leading ? "$signal" : undefined}>
                <CabText variant="label">{card.title}</CabText>
                {card.rows.length > 0 ? <CabKeyValueList items={keyValues(card.rows)} /> : null}
                {card.reasons.map((reason) => <CabText key={reason} variant="caption" color="$secondary">{reason}</CabText>)}
                {card.action.range && !card.action.disabled && input.position ? (
                  <RebalanceButton position={input.position} initialRange={card.action.range} label={`${card.action.label} · ${viewModel.options.signatureNote}`} />
                ) : (
                  <CabStack gap="$1">
                    <CabButton controlSize="sm" tone="secondary" disabled>{card.action.label}</CabButton>
                    {card.action.disabledReason ? <CabText variant="caption" color="$secondary">{card.action.disabledReason}</CabText> : null}
                  </CabStack>
                )}
              </CabCard>
            ))}
          </CabStack>
          <CabStack row gap="$2" alignItems="center" flexWrap="wrap">
            <CabButton controlSize="sm" tone="secondary" disabled>{viewModel.options.claimLabel}</CabButton>
            <CabText variant="caption" color="$secondary">{viewModel.options.claimReason}</CabText>
          </CabStack>
          <CabText variant="caption" color="$secondary">{viewModel.options.aeroSwapNote}</CabText>
        </CabStack>
      </section>

      <CabDataPanel>
        <CabText variant="label">{viewModel.history.title}</CabText>
        <CabText variant="caption" color="$secondary">{viewModel.history.note}</CabText>
        {viewModel.history.rows.map((row) => (
          <CabKeyValueList
            key={row.key}
            items={[
              { key: "label", label: viewModel.history.headers[0], value: row.label },
              { key: "width", label: viewModel.history.headers[1], value: row.width, valueVariant: "mono" },
              { key: "duration", label: viewModel.history.headers[2], value: row.duration, valueVariant: "mono" },
              { key: "volatility", label: viewModel.history.headers[3], value: row.volatility, valueVariant: "mono" },
              { key: "coverage", label: viewModel.history.headers[4], value: row.coverage, valueVariant: "mono" },
              { key: "netLp", label: viewModel.history.headers[5], value: row.netLp, valueVariant: "mono" },
              ...(row.reasons ? [{ key: "reasons", label: viewModel.history.headers[6], value: row.reasons }] : []),
            ]}
          />
        ))}
      </CabDataPanel>

      <CabAccordion
        items={[{
          value: "notes",
          header: <CabText variant="label">{viewModel.notes.title}</CabText>,
          content: (
            <CabStack gap="$1">
              {viewModel.notes.items.map((note) => <CabText key={note} variant="caption">{note}</CabText>)}
            </CabStack>
          ),
        }]}
      />
    </CabStack>
  );
}
