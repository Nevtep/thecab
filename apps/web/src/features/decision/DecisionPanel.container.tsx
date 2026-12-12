"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { CabButton, CabErrorPanel, CabLoadingPanel } from "@/design-system";
import { cockpitSectionFromHash } from "@/features/positions/positions.navigation";
import { useCabWallet } from "@/wallet/useCabWallet";

import { DecisionPanelView, type DecisionPanelViewModel } from "./DecisionPanel.component";
import {
  mapChartRows,
  mapLiveAge,
  mapHistory,
  mapOptions,
  mapStatusStrip,
  mapSummary,
  mapVolatility,
  mapWhereYouStand,
  type Timeframe,
} from "./decision.mappers";
import { decisionActionTarget, decisionRefForDeposit, opensOnDefaultChange, useDecisionQuery } from "./decision.queries";

const NS = "decision";
const SERIES_KEYS = ["price", "rangeLower", "rangeUpper", "entry", "bbLower", "bbUpper", "ma7", "ma30", "ma99", "ema7", "ema30", "ema99"];
const NOTE_KEYS = ["model", "expectedDays", "exit", "touch", "edgeLoss", "coverage", "sigmaStar", "rewardRate", "differenceVsHolding", "volatility", "freshness", "indicators", "swap"];

/**
 * Position cockpit of an open concentrated deposit (spec 020 FR-001, FR-011): open by default when the position is
 * out of range, on demand otherwise, and opened by a badge's `#decision-*` link, which scrolls to its section once the
 * asynchronous content has mounted.
 */
export function DecisionPanelContainer({ depositId, defaultOpen }: { depositId: string; defaultOpen: boolean }) {
  const { t, i18n } = useTranslation(["rebalance", "coverage"]);
  const { address } = useCabWallet();
  const walletAddress = address?.toLowerCase() ?? "";
  const [open, setOpen] = useState(defaultOpen);
  // A refreshed deposit can leave its range while mounted: follow `defaultOpen` turning true (adjusted during render).
  const [previousDefaultOpen, setPreviousDefaultOpen] = useState(defaultOpen);
  if (previousDefaultOpen !== defaultOpen) {
    setPreviousDefaultOpen(defaultOpen);
    if (opensOnDefaultChange(previousDefaultOpen, defaultOpen)) setOpen(true);
  }
  /** Section a `#decision-*` link asked for, scrolled to once the panel content has mounted. */
  const pendingSection = useRef<string | null>(null);
  const [widenPct, setWidenPct] = useState(2);
  const [widenText, setWidenText] = useState("2");
  const [timeframe, setTimeframe] = useState<Timeframe>("h1");
  const ref = open && walletAddress ? decisionRefForDeposit({ depositId, walletAddress, widenPct }) : null;
  const actionTarget = ref ? decisionActionTarget(ref) : null;
  const canTransact = actionTarget !== null;
  const query = useDecisionQuery(ref);

  useEffect(() => {
    const follow = () => {
      const section = cockpitSectionFromHash(window.location.hash);
      if (!section) return;
      setOpen(true);
      const target = document.getElementById(section);
      if (target) target.scrollIntoView({ behavior: "smooth", block: "start" });
      else pendingSection.current = section;
    };
    follow();
    window.addEventListener("hashchange", follow);
    return () => window.removeEventListener("hashchange", follow);
  }, []);
  const locale = i18n.language;
  const translate = (key: string, options?: Record<string, unknown>) => t(key, options ?? {});

  const viewModel = useMemo((): DecisionPanelViewModel | null => {
    const view = query.data;
    if (!view) return null;
    const tr = (key: string, options?: Record<string, unknown>) => t(key, options ?? {});
    return {
      title: tr(`${NS}.title`),
      disclaimer: tr(`${NS}.disclaimer`),
      liveAge: mapLiveAge(view, locale, tr),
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
        cards: mapOptions(view, locale, tr, { canTransact }),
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
  }, [query.data, locale, timeframe, t, canTransact]);

  const ready = viewModel !== null;
  useEffect(() => {
    if (!ready || !pendingSection.current) return;
    document.getElementById(pendingSection.current)?.scrollIntoView({ behavior: "smooth", block: "start" });
    pendingSection.current = null;
  }, [ready]);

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
      position={actionTarget}
      timeframe={timeframe}
      onTimeframe={setTimeframe}
      widenText={widenText}
      onWidenText={setWidenText}
      onWidenApply={applyWiden}
    />
  );
}
