"use client";

import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";

import { CabButton, CabErrorPanel, CabLoadingPanel } from "@/design-system";
import { useCabWallet } from "@/wallet/useCabWallet";

import { DecisionPanelView, type DecisionPanelViewModel } from "./DecisionPanel.component";
import {
  mapChartRows,
  mapHistory,
  mapOptions,
  mapStatusStrip,
  mapSummary,
  mapVolatility,
  mapWhereYouStand,
  type Timeframe,
} from "./decision.mappers";
import { decisionRefForDeposit, useDecisionQuery } from "./decision.queries";

const NS = "decision";
const SERIES_KEYS = ["price", "rangeLower", "rangeUpper", "entry", "bbLower", "bbUpper", "ma7", "ma30", "ma99", "ema7", "ema30", "ema99"];
const NOTE_KEYS = ["model", "expectedDays", "exit", "touch", "edgeLoss", "coverage", "sigmaStar", "rewardRate", "volatility", "indicators", "swap"];

/**
 * Position cockpit of an open concentrated deposit (spec 020 FR-001, FR-011): open by default when the position is
 * out of range, on demand otherwise.
 */
export function DecisionPanelContainer({ depositId, defaultOpen }: { depositId: string; defaultOpen: boolean }) {
  const { t, i18n } = useTranslation(["rebalance", "coverage"]);
  const { address } = useCabWallet();
  const walletAddress = address?.toLowerCase() ?? "";
  const [open, setOpen] = useState(defaultOpen);
  const [widenPct, setWidenPct] = useState(2);
  const [widenText, setWidenText] = useState("2");
  const [timeframe, setTimeframe] = useState<Timeframe>("h1");
  const ref = open && walletAddress ? decisionRefForDeposit({ depositId, walletAddress, widenPct }) : null;
  const query = useDecisionQuery(ref);
  const locale = i18n.language;
  const translate = (key: string, options?: Record<string, unknown>) => t(key, options ?? {});

  const viewModel = useMemo((): DecisionPanelViewModel | null => {
    const view = query.data;
    if (!view) return null;
    const tr = (key: string, options?: Record<string, unknown>) => t(key, options ?? {});
    return {
      title: tr(`${NS}.title`),
      disclaimer: tr(`${NS}.disclaimer`),
      strip: mapStatusStrip(view, locale, tr, new Date()),
      tiles: mapWhereYouStand(view, locale, tr),
      market: {
        title: tr(`${NS}.market.title`),
        chartRows: mapChartRows(view, timeframe, locale),
        seriesLabels: Object.fromEntries(SERIES_KEYS.map((key) => [key, tr(`${NS}.market.series.${key}`)])),
        emptyLabel: tr(`${NS}.market.empty`),
        timeframes: (["d1", "h4", "h1"] as const).map((key) => ({ key, label: tr(`${NS}.market.timeframes.${key}`) })),
        volatility: mapVolatility(view, locale, tr),
        indicatorsNote: tr(`${NS}.market.indicatorsNote`),
      },
      summary: mapSummary(view, locale, tr),
      options: {
        title: tr(`${NS}.options.title`),
        cards: mapOptions(view, locale, tr),
        widenLabel: tr(`${NS}.options.widenLabel`),
        claimLabel: tr(`${NS}.actions.claim`),
        claimReason: tr("coverage:reasons.action_not_in_rebalance_plan"),
        aeroSwapNote: tr(`${NS}.options.aeroSwapNote`),
        signatureNote: tr(`${NS}.options.signature`),
      },
      history: {
        title: tr(`${NS}.history.title`),
        ...mapHistory(view, locale, tr),
        headers: ["position", "width", "duration", "volatility", "coverage", "netLp", "reasons"].map((key) => tr(`${NS}.history.headers.${key}`)),
      },
      notes: { title: tr(`${NS}.notes.title`), items: NOTE_KEYS.map((key) => tr(`${NS}.notes.${key}`)) },
    };
  }, [query.data, locale, timeframe, t]);

  if (!open) {
    return (
      <CabButton tone="technical" controlSize="sm" onPress={() => setOpen(true)}>
        {translate(`${NS}.open`)}
      </CabButton>
    );
  }
  if (!ref) return null;
  if (query.isError) {
    return (
      <CabErrorPanel
        title={translate(`${NS}.error.title`)}
        description={translate(`${NS}.error.description`)}
        retryLabel={translate(`${NS}.error.retry`)}
        onRetry={() => void query.refetch()}
      />
    );
  }
  if (!viewModel) return <CabLoadingPanel label={translate(`${NS}.loading`)} />;

  const applyWiden = () => {
    const value = Number(widenText.replace(",", "."));
    if (Number.isFinite(value) && value >= 0.1 && value <= 50) setWidenPct(value);
    else setWidenText(String(widenPct));
  };

  return (
    <DecisionPanelView
      viewModel={viewModel}
      position={ref}
      timeframe={timeframe}
      onTimeframe={setTimeframe}
      widenText={widenText}
      onWidenText={setWidenText}
      onWidenApply={applyWiden}
    />
  );
}
