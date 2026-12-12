"use client";

import { useTranslation } from "react-i18next";

import { CabRangePickerChart } from "@/design-system/charts/CabRangePickerChart";
import { CabLoadingPanel } from "@/design-system/feedback/CabLoadingPanel";
import { CabButton } from "@/design-system/primitives/CabButton";
import { CabCard } from "@/design-system/primitives/CabCard";
import { CabInput } from "@/design-system/primitives/CabInput";
import { CabStack } from "@/design-system/primitives/CabStack";
import { CabSwitch } from "@/design-system/primitives/CabSwitch";
import { CabText } from "@/design-system/primitives/CabText";
import { cabColors } from "@/design-system/tokens";
import { formatSignificant } from "@/rebalance/format";
import { rangePrices, type TickRange } from "@/rebalance/tickMath";

import { tokenAmount } from "./rebalance.mappers";
import type { RebalanceContextDto, RebalancePlanDto } from "./rebalance.types";

export type RebalanceFundRow = {
  token: string;
  symbol: string;
  decimals: number;
  available: string;
  text: string;
  problem: "invalid" | "exceeds" | null;
};

export type RebalanceSignPhase = "idle" | "previewing" | "permission" | "rebuilding" | "execute" | "waiting" | "done" | "unconfirmed";

export type RebalancePanelViewProps = {
  tokenId: string;
  chainName: string;
  context: RebalanceContextDto | null;
  loading: boolean;
  errorKey: string | null;
  range: TickRange | null;
  onRangeChange: (range: TickRange) => void;
  inverted: boolean;
  onInvertedChange: (inverted: boolean) => void;
  dailyMove: number | null;
  addFunds: boolean;
  onAddFundsChange: (enabled: boolean) => void;
  funds: RebalanceFundRow[];
  onFundChange: (token: string, text: string) => void;
  slippageText: string;
  onSlippageChange: (text: string) => void;
  maxImpactText: string;
  onMaxImpactChange: (text: string) => void;
  settingsValid: boolean;
  plan: RebalancePlanDto | null;
  phase: RebalanceSignPhase;
  onPreview: () => void;
  onSign: () => void;
  wrongNetwork: boolean;
  onSwitchNetwork: () => void;
  txUrl: string | null;
  onClose: () => void;
};

function Row({ label, value }: { label: string; value: string }) {
  return (
    <CabStack row justifyContent="space-between" gap="$3" flexWrap="wrap">
      <CabText variant="caption" color={cabColors.text.muted} fontSize={12}>
        {label}
      </CabText>
      <CabText variant="caption" color={cabColors.text.primary} fontSize={12}>
        {value}
      </CabText>
    </CabStack>
  );
}

function Notice({ tone, children }: { tone: "danger" | "warning" | "info" | "success"; children: string }) {
  return (
    <CabText variant="caption" fontSize={12} color={cabColors.semantic[tone]}>
      {children}
    </CabText>
  );
}

const shortNumber = (value: string | null) => (value === null ? "—" : formatSignificant(Number(value)));

/** Side panel of the rebalance flow (fase 8, F8-T6): range, funds, preview, permissions and signature. */
export function RebalancePanelView(props: RebalancePanelViewProps) {
  const { t } = useTranslation("rebalance");
  const { context, plan } = props;
  const pool = context?.state.pool ?? null;
  const busy = props.phase !== "idle" && props.phase !== "done";

  const rangeText = (range: TickRange) => {
    if (!pool) return "";
    const prices = rangePrices(range, pool.token0.decimals, pool.token1.decimals, props.inverted);
    return `${shortNumber(String(prices.lower))} – ${shortNumber(String(prices.upper))}`;
  };
  const amountPair = (amount0: string, amount1: string) =>
    pool ? `${shortNumber(tokenAmount(amount0, pool.token0.decimals))} ${pool.token0.symbol} · ${shortNumber(tokenAmount(amount1, pool.token1.decimals))} ${pool.token1.symbol}` : "";
  const symbolOf = (address: string) => (pool && address === pool.token0.address ? pool.token0 : pool?.token1);

  return (
    <aside
      role="dialog"
      aria-label={t("title", { tokenId: props.tokenId })}
      style={{
        position: "fixed",
        top: 0,
        right: 0,
        bottom: 0,
        width: "min(560px, 100vw)",
        overflowY: "auto",
        zIndex: 50,
        background: cabColors.brand.cabNight,
        borderLeft: `1px solid ${cabColors.surface.border}`,
        padding: 20,
      }}
    >
      <CabStack gap="$4">
        <CabStack row justifyContent="space-between" alignItems="center">
          <CabStack gap="$1">
            <CabText variant="label" color={cabColors.text.primary} fontSize={16}>
              {t("title", { tokenId: props.tokenId })}
            </CabText>
            <CabText variant="caption" color={cabColors.text.muted} fontSize={12}>
              {t("chain", { chain: props.chainName })}
            </CabText>
          </CabStack>
          <CabButton tone="ghost" controlSize="sm" onPress={props.onClose}>
            {t("close")}
          </CabButton>
        </CabStack>

        <Notice tone="info">{t("manualSigning")}</Notice>
        {props.loading ? <CabLoadingPanel label={t("loading")} /> : null}
        {props.errorKey ? <Notice tone="danger">{t(props.errorKey)}</Notice> : null}

        {context && pool && props.range ? (
          <>
            <CabRangePickerChart
              liquidity={context.liquidity?.map((segment) => ({ ...segment, liquidity: Number(segment.liquidity) })) ?? null}
              priceHistory={context.priceHistory}
              tick={pool.tick}
              tickSpacing={pool.tickSpacing}
              decimals0={pool.token0.decimals}
              decimals1={pool.token1.decimals}
              range={props.range}
              currentRange={{ tickLower: context.state.position.tickLower, tickUpper: context.state.position.tickUpper }}
              onRangeChange={props.onRangeChange}
              inverted={props.inverted}
              onInvertedChange={props.onInvertedChange}
              dailyMove={props.dailyMove}
              labels={{
                title: t("picker.title"),
                quote: {
                  direct: t("picker.quote", { quote: pool.token1.symbol, base: pool.token0.symbol }),
                  inverted: t("picker.quote", { quote: pool.token0.symbol, base: pool.token1.symbol }),
                },
                min: t("picker.min"),
                max: t("picker.max"),
                currentPrice: t("picker.currentPrice"),
                invert: t("picker.invert"),
                decrease: t("picker.decrease"),
                increase: t("picker.increase"),
                liquidity: t("picker.liquidity"),
                priceHistory: t("picker.priceHistory"),
                liquidityUnavailable: t("picker.liquidityUnavailable"),
                priceHistoryUnavailable: t("picker.priceHistoryUnavailable"),
                shortcuts: {
                  current_width: t("picker.shortcuts.current_width"),
                  one_tick: t("picker.shortcuts.one_tick"),
                  daily_move: t("picker.shortcuts.daily_move"),
                  full: t("picker.shortcuts.full"),
                },
              }}
            />

            <CabCard density="default">
              <CabStack gap="$3">
                <CabSwitch checked={props.addFunds} onCheckedChange={props.onAddFundsChange} label={t("funds.toggle")} />
                {props.addFunds
                  ? props.funds.map((fund) => (
                      <CabStack key={fund.token} gap="$1">
                        <CabText variant="caption" color={cabColors.text.muted} fontSize={12}>
                          {t("funds.available", { amount: fund.available, symbol: fund.symbol })}
                        </CabText>
                        <CabInput
                          controlSize="sm"
                          inputMode="decimal"
                          aria-label={t("funds.amount", { symbol: fund.symbol })}
                          placeholder={t("funds.amount", { symbol: fund.symbol })}
                          value={fund.text}
                          onChangeText={(text: string) => props.onFundChange(fund.token, text)}
                        />
                        {fund.problem ? <Notice tone="warning">{t(`funds.${fund.problem}`, { decimals: fund.decimals })}</Notice> : null}
                      </CabStack>
                    ))
                  : null}
                <CabStack row gap="$3" flexWrap="wrap">
                  <CabStack gap="$1" flex={1} minWidth={140}>
                    <CabText variant="caption" color={cabColors.text.muted} fontSize={12}>
                      {t("settings.slippage")}
                    </CabText>
                    <CabInput controlSize="sm" inputMode="decimal" aria-label={t("settings.slippage")} value={props.slippageText} onChangeText={props.onSlippageChange} />
                  </CabStack>
                  <CabStack gap="$1" flex={1} minWidth={140}>
                    <CabText variant="caption" color={cabColors.text.muted} fontSize={12}>
                      {t("settings.maxImpact")}
                    </CabText>
                    <CabInput controlSize="sm" inputMode="decimal" aria-label={t("settings.maxImpact")} value={props.maxImpactText} onChangeText={props.onMaxImpactChange} />
                  </CabStack>
                </CabStack>
                <CabText variant="caption" color={cabColors.text.muted} fontSize={12}>
                  {t("settings.stakeAsNow")}
                </CabText>
                <CabButton tone="technical" disabled={busy || !props.settingsValid} onPress={props.onPreview}>
                  {props.phase === "previewing" ? t("preview.building") : t("preview.build")}
                </CabButton>
              </CabStack>
            </CabCard>
          </>
        ) : null}

        {plan && pool ? (
          <CabCard density="default">
            <CabStack gap="$2">
              <Row label={t("preview.currentRange")} value={rangeText(plan.currentRange)} />
              <Row label={t("preview.newRange")} value={rangeText(plan.newRange)} />
              <Row label={t("preview.exit")} value={amountPair(plan.exit.amount0, plan.exit.amount1)} />
              <Row label={t("preview.fees")} value={amountPair(plan.exit.owed0, plan.exit.owed1)} />
              {plan.exit.owedToWallet ? (
                <CabText variant="caption" color={cabColors.text.muted} fontSize={12}>
                  {t("preview.feesToWallet")}
                </CabText>
              ) : null}
              {plan.exit.pendingEmissions !== null ? (
                <Row
                  label={t(plan.exit.emissionsTo === "router" ? "preview.emissionsToRouter" : "preview.emissions")}
                  value={shortNumber(tokenAmount(plan.exit.pendingEmissions, 18))}
                />
              ) : null}
              {plan.exit.emissionsTo === "router" ? (
                <CabText variant="caption" color={cabColors.text.muted} fontSize={12}>
                  {t("preview.emissionsNotMeasured")}
                </CabText>
              ) : null}
              <Row
                label={t("preview.swap")}
                value={
                  plan.swap
                    ? t("preview.swapDetail", {
                        amountIn: shortNumber(tokenAmount(plan.swap.amountIn, symbolOf(plan.swap.tokenIn)?.decimals ?? 18)),
                        tokenIn: symbolOf(plan.swap.tokenIn)?.symbol,
                        quotedOut: shortNumber(tokenAmount(plan.swap.quotedOut, symbolOf(plan.swap.tokenOut)?.decimals ?? 18)),
                        tokenOut: symbolOf(plan.swap.tokenOut)?.symbol,
                        minOut: shortNumber(tokenAmount(plan.swap.minAmountOut, symbolOf(plan.swap.tokenOut)?.decimals ?? 18)),
                      })
                    : t("preview.swapNone")
                }
              />
              {plan.swap ? <Row label="" value={t("preview.impact", { impact: (plan.swap.impactBps / 100).toFixed(2) })} /> : null}
              <Row
                label={t("preview.newPosition")}
                value={`${amountPair(plan.newPosition.amount0, plan.newPosition.amount1)} · ${plan.newPosition.staked ? t("preview.staked") : t("preview.unstaked")}`}
              />
              <Row label={t("preview.leftovers")} value={amountPair(plan.leftovers.amount0, plan.leftovers.amount1)} />

              <CabText variant="label" color={cabColors.text.primary} fontSize={13}>
                {t("preview.permissions")}
              </CabText>
              {plan.permissions.length === 0 ? (
                <CabText variant="caption" color={cabColors.text.muted} fontSize={12}>
                  {t("preview.noPermissions")}
                </CabText>
              ) : (
                plan.permissions.map((permission) => (
                  <CabText key={`${permission.kind}:${permission.to}`} variant="caption" color={cabColors.text.secondary} fontSize={12}>
                    {t(`permission.${permission.kind}`, {
                      tokenId: plan.tokenId,
                      amount: permission.amount ? tokenAmount(permission.amount, symbolOf(permission.token ?? "")?.decimals ?? 18) : "",
                      symbol: symbolOf(permission.token ?? "")?.symbol ?? "",
                    })}
                  </CabText>
                ))
              )}

              <Row
                label={t("preview.simulation")}
                value={
                  plan.simulation.status === "ok"
                    ? t("preview.simulationOk")
                    : t("preview.simulationFailed", { reason: plan.simulation.reason })
                }
              />
              {plan.blockers.map((blocker) => (
                <Notice key={blocker} tone="danger">
                  {t(`blockers.${blocker}`, { blocks: plan.exit.penalty.blocksLeft })}
                </Notice>
              ))}

              {props.wrongNetwork ? (
                <CabStack gap="$2">
                  <Notice tone="warning">{t("wrongNetwork", { chain: props.chainName })}</Notice>
                  <CabButton tone="secondary" onPress={props.onSwitchNetwork}>
                    {t("switchNetwork", { chain: props.chainName })}
                  </CabButton>
                </CabStack>
              ) : (
                <CabButton tone="primary" disabled={busy || plan.blockers.length > 0} onPress={props.onSign}>
                  {props.phase === "permission"
                    ? t("sign.permission")
                    : props.phase === "rebuilding"
                      ? t("sign.rebuilding")
                      : props.phase === "waiting"
                        ? t("sign.waiting")
                        : plan.permissions.length > 0
                          ? t("sign.permission")
                          : t("sign.execute")}
                </CabButton>
              )}
            </CabStack>
          </CabCard>
        ) : null}

        {props.phase === "unconfirmed" && props.txUrl ? (
          <CabStack gap="$2">
            <Notice tone="warning">{t("sign.unconfirmed")}</Notice>
            <a href={props.txUrl} target="_blank" rel="noreferrer" style={{ color: cabColors.brandExtended.signalTealUi, fontSize: 13 }}>
              {t("sign.viewTx")}
            </a>
          </CabStack>
        ) : null}

        {props.phase === "done" && props.txUrl ? (
          <CabStack gap="$2">
            <Notice tone="success">{t("sign.done")}</Notice>
            <a href={props.txUrl} target="_blank" rel="noreferrer" style={{ color: cabColors.brandExtended.signalTealUi, fontSize: 13 }}>
              {t("sign.viewTx")}
            </a>
            <CabText variant="caption" color={cabColors.text.muted} fontSize={12}>
              {t("sign.after")}
            </CabText>
          </CabStack>
        ) : null}
      </CabStack>
    </aside>
  );
}
