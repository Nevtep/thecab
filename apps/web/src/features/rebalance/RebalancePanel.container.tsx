"use client";

import { useQueryClient } from "@tanstack/react-query";
import { useMemo, useRef, useState } from "react";
import { formatUnits } from "viem";
import { useAccount, useConfig, useSendTransaction, useSwitchChain } from "wagmi";
import { getAccount, waitForTransactionReceipt } from "wagmi/actions";

import { getSupportedChain } from "@/chains/chains";
import { typicalDailyMove } from "@/rebalance/chartData";
import type { TickRange } from "@/rebalance/tickMath";

import { RebalancePanelView, type RebalanceSignPhase } from "./RebalancePanel.component";
import {
  assertSender,
  awaitSubmitted,
  buildPlanRequest,
  createLatestGate,
  explorerTxUrl,
  guardPlanTx,
  parseFundAmount,
  phaseAfterInvalidate,
  rebalanceErrorKey,
  rebuildRequest,
  walletErrorCode,
} from "./rebalance.mappers";
import { requestRebalancePlan, useRebalanceContextQuery, type RebalancePositionRef } from "./rebalance.queries";
import type { RebalancePlanDto, RebalancePlanRequestBody, SignableTxDto } from "./rebalance.types";

/** Percent text to basis points inside the allowed bounds; null when it is not a valid choice. */
function toBps(text: string, max: number) {
  const value = Number(text.replace(",", "."));
  const bps = Math.round(value * 100);
  return Number.isFinite(value) && bps >= 1 && bps <= max ? bps : null;
}

export function RebalancePanelContainer({ position, onClose, initialRange = null }: {
  position: RebalancePositionRef;
  onClose: () => void;
  /** The range an option of the decision panel proposes (spec 020 FR-008); the user can still move it. */
  initialRange?: TickRange | null;
}) {
  const context = useRebalanceContextQuery(position);
  const queryClient = useQueryClient();
  const config = useConfig();
  const { address, chainId: walletChainId } = useAccount();
  const { mutateAsync: switchChain } = useSwitchChain();
  const { mutateAsync: sendTransaction } = useSendTransaction();

  const [chosenRange, setRange] = useState<TickRange | null>(initialRange);
  const [inverted, setInverted] = useState(false);
  const [addFunds, setAddFunds] = useState(false);
  const [fundTexts, setFundTexts] = useState<Record<string, string>>({});
  const [slippageText, setSlippageText] = useState("0.5");
  const [maxImpactText, setMaxImpactText] = useState("1");
  // The plan shown is always paired with the exact request that produced it: signing rebuilds from that request.
  const [reviewed, setReviewed] = useState<{ plan: RebalancePlanDto; body: RebalancePlanRequestBody } | null>(null);
  const plan = reviewed?.plan ?? null;
  const gate = useRef(createLatestGate()).current;
  const [phase, setPhase] = useState<RebalanceSignPhase>("idle");
  const [errorKey, setErrorKey] = useState<string | null>(null);
  const [txHash, setTxHash] = useState<string | null>(null);

  const state = context.data?.state ?? null;
  // Until the user moves it, the new range starts as the current one.
  const range = chosenRange ?? (state ? { tickLower: state.position.tickLower, tickUpper: state.position.tickUpper } : null);

  const funds = useMemo(() => {
    if (!state) return [];
    return [state.pool.token0, state.pool.token1].map((token) => {
      const text = fundTexts[token.address] ?? "";
      const parsed = parseFundAmount(text, token.decimals, BigInt(token.walletBalance));
      return {
        token: token.address,
        symbol: token.symbol,
        decimals: token.decimals,
        available: formatUnits(BigInt(token.walletBalance), token.decimals),
        text,
        problem: parsed.status === "ok" ? null : parsed.status,
        amount: parsed.status === "ok" ? parsed.amount : 0n,
      } as const;
    });
  }, [state, fundTexts]);

  const slippageBps = toBps(slippageText, 500);
  const maxImpactBps = toBps(maxImpactText, 1000);
  const fundsValid = !addFunds || funds.every((fund) => fund.problem === null);
  const settingsValid = slippageBps !== null && maxImpactBps !== null && fundsValid && range !== null;

  const currentBody = () =>
    buildPlanRequest({
      ...position,
      range: range!,
      slippageBps: slippageBps!,
      maxImpactBps: maxImpactBps!,
      addFunds,
      funds: funds.map((fund) => ({ token: fund.token, amount: fund.amount })),
    });

  /** Any edit drops the shown plan and any answer still on its way. */
  const clearPlan = () => {
    gate.invalidate();
    setReviewed(null);
    setPhase(phaseAfterInvalidate);
  };

  const fail = (error: unknown) => {
    setErrorKey(rebalanceErrorKey(walletErrorCode(error)));
    setPhase("idle");
  };

  const preview = async () => {
    if (!settingsValid) return;
    const token = gate.begin();
    setErrorKey(null);
    setTxHash(null);
    setPhase("previewing");
    try {
      const body = currentBody();
      const next = await requestRebalancePlan(body);
      if (!gate.isCurrent(token)) return;
      setReviewed({ plan: next, body });
      setPhase("idle");
    } catch (error) {
      if (!gate.isCurrent(token)) return;
      setReviewed(null);
      fail(error);
    }
  };

  /** Signs one transaction; its hash is kept from the moment the wallet returns it. */
  const send = async (source: RebalancePlanDto, body: RebalancePlanRequestBody, tx: SignableTxDto) => {
    const opened = context.data?.state;
    if (!opened || !guardPlanTx(source, body, opened, tx)) throw new Error("GUARD_REFUSED");
    // The account of this moment, not the one when signing started: a switch in between aborts instead of
    // sending from another wallet than the one the plan was guarded and simulated for.
    const account = assertSender(getAccount(config).address, position.walletAddress);
    const hash = await sendTransaction({ account, to: tx.to as `0x${string}`, data: tx.data, value: BigInt(tx.value), chainId: position.chainId });
    setTxHash(hash);
    const outcome = await awaitSubmitted(hash, async (submitted) =>
      (await waitForTransactionReceipt(config, { hash: submitted as `0x${string}`, chainId: position.chainId })).status);
    if (outcome.status === "unknown") throw new Error("CONFIRMATION_UNKNOWN");
    if (outcome.status === "reverted") throw new Error("TX_REVERTED");
    return hash;
  };

  const sign = async () => {
    if (!reviewed) return;
    const { plan, body } = reviewed;
    if (!address || address.toLowerCase() !== position.walletAddress.toLowerCase()) {
      setErrorKey(rebalanceErrorKey("WRONG_WALLET"));
      return;
    }
    setErrorKey(null);
    setTxHash(null);
    try {
      // Permissions first, one by one; then the plan is rebuilt with the state of the moment.
      for (const permission of plan.permissions) {
        setPhase("permission");
        await send(plan, body, permission);
      }
      setPhase("rebuilding");
      const token = gate.begin();
      const fresh = await requestRebalancePlan(rebuildRequest(body, plan));
      if (!gate.isCurrent(token)) {
        setPhase("idle");
        return;
      }
      setReviewed({ plan: fresh, body });
      if (fresh.blockers.length > 0 || fresh.permissions.length > 0 || fresh.simulation.status !== "ok") {
        setPhase("idle");
        return;
      }
      setPhase("execute");
      await send(fresh, body, fresh.execute);
      setPhase("done");
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["wallet-chains"] }),
        queryClient.invalidateQueries({ queryKey: ["overview-protocol-positions", position.chainId] }),
        queryClient.invalidateQueries({ queryKey: ["rebalance-context", position.chainId] }),
      ]);
    } catch (error) {
      // Submitted but not confirmed: keep the hash and its link, and no retry until it is checked.
      if (error instanceof Error && error.message === "CONFIRMATION_UNKNOWN") {
        setPhase("unconfirmed");
        return;
      }
      fail(error);
    }
  };

  const chainName = getSupportedChain(position.chainId)?.name ?? String(position.chainId);
  const contextErrorKey = context.error ? rebalanceErrorKey(context.error) : null;

  return (
    <RebalancePanelView
      tokenId={position.tokenId}
      chainName={chainName}
      context={context.data ?? null}
      loading={context.isLoading}
      errorKey={errorKey ?? contextErrorKey}
      range={range}
      onRangeChange={(next) => {
        setRange(next);
        clearPlan();
      }}
      inverted={inverted}
      onInvertedChange={setInverted}
      dailyMove={context.data ? typicalDailyMove(context.data.priceHistory) : null}
      addFunds={addFunds}
      onAddFundsChange={(enabled) => {
        setAddFunds(enabled);
        clearPlan();
      }}
      funds={funds}
      onFundChange={(token, text) => {
        setFundTexts((previous) => ({ ...previous, [token]: text }));
        clearPlan();
      }}
      slippageText={slippageText}
      onSlippageChange={(text) => {
        setSlippageText(text);
        clearPlan();
      }}
      maxImpactText={maxImpactText}
      onMaxImpactChange={(text) => {
        setMaxImpactText(text);
        clearPlan();
      }}
      settingsValid={settingsValid}
      plan={plan}
      phase={phase}
      onPreview={preview}
      onSign={sign}
      wrongNetwork={walletChainId !== position.chainId}
      onSwitchNetwork={() => {
        switchChain({ chainId: position.chainId }).catch(fail);
      }}
      txUrl={txHash ? explorerTxUrl(position.chainId, txHash) : null}
      onClose={onClose}
    />
  );
}
