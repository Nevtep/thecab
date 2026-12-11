"use client";

import { useQueryClient } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { formatUnits } from "viem";
import { useAccount, useConfig, useSendTransaction, useSwitchChain } from "wagmi";
import { waitForTransactionReceipt } from "wagmi/actions";

import { getSupportedChain } from "@/chains/chains";
import { typicalDailyMove } from "@/rebalance/chartData";
import type { TickRange } from "@/rebalance/tickMath";

import { RebalancePanelView, type RebalanceSignPhase } from "./RebalancePanel.component";
import { buildPlanRequest, explorerTxUrl, guardPlanTx, parseFundAmount, rebalanceErrorKey, walletErrorCode } from "./rebalance.mappers";
import { requestRebalancePlan, useRebalanceContextQuery, type RebalancePositionRef } from "./rebalance.queries";
import type { RebalancePlanDto, SignableTxDto } from "./rebalance.types";

/** Percent text to basis points inside the allowed bounds; null when it is not a valid choice. */
function toBps(text: string, max: number) {
  const value = Number(text.replace(",", "."));
  const bps = Math.round(value * 100);
  return Number.isFinite(value) && bps >= 1 && bps <= max ? bps : null;
}

export function RebalancePanelContainer({ position, onClose }: { position: RebalancePositionRef; onClose: () => void }) {
  const context = useRebalanceContextQuery(position);
  const queryClient = useQueryClient();
  const config = useConfig();
  const { address, chainId: walletChainId } = useAccount();
  const { mutateAsync: switchChain } = useSwitchChain();
  const { mutateAsync: sendTransaction } = useSendTransaction();

  const [chosenRange, setRange] = useState<TickRange | null>(null);
  const [inverted, setInverted] = useState(false);
  const [addFunds, setAddFunds] = useState(false);
  const [fundTexts, setFundTexts] = useState<Record<string, string>>({});
  const [slippageText, setSlippageText] = useState("0.5");
  const [maxImpactText, setMaxImpactText] = useState("1");
  const [plan, setPlan] = useState<RebalancePlanDto | null>(null);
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

  const request = (expectedSqrtPriceX96?: string) =>
    requestRebalancePlan(
      buildPlanRequest({
        ...position,
        range: range!,
        slippageBps: slippageBps!,
        maxImpactBps: maxImpactBps!,
        addFunds,
        funds: funds.map((fund) => ({ token: fund.token, amount: fund.amount })),
        expectedSqrtPriceX96,
      }),
    );

  const fail = (error: unknown) => {
    setErrorKey(rebalanceErrorKey(walletErrorCode(error)));
    setPhase("idle");
  };

  const preview = async () => {
    if (!settingsValid) return;
    setErrorKey(null);
    setTxHash(null);
    setPhase("previewing");
    try {
      setPlan(await request());
      setPhase("idle");
    } catch (error) {
      setPlan(null);
      fail(error);
    }
  };

  const send = async (source: RebalancePlanDto, tx: SignableTxDto) => {
    if (!guardPlanTx(source, position.walletAddress, tx)) throw new Error("GUARD_REFUSED");
    const hash = await sendTransaction({ to: tx.to as `0x${string}`, data: tx.data, value: BigInt(tx.value), chainId: position.chainId });
    const receipt = await waitForTransactionReceipt(config, { hash, chainId: position.chainId });
    if (receipt.status !== "success") throw new Error("TX_REVERTED");
    return hash;
  };

  const sign = async () => {
    if (!plan) return;
    if (!address || address.toLowerCase() !== position.walletAddress.toLowerCase()) {
      setErrorKey(rebalanceErrorKey("WRONG_WALLET"));
      return;
    }
    setErrorKey(null);
    try {
      // Permissions first, one by one; then the plan is rebuilt with the state of the moment.
      for (const permission of plan.permissions) {
        setPhase("permission");
        await send(plan, permission);
      }
      setPhase("rebuilding");
      const fresh = await request(plan.sqrtPriceX96);
      setPlan(fresh);
      if (fresh.blockers.length > 0 || fresh.permissions.length > 0 || fresh.simulation.status !== "ok") {
        setPhase("idle");
        return;
      }
      setPhase("execute");
      const hash = await send(fresh, fresh.execute);
      setTxHash(hash);
      setPhase("done");
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["wallet-chains"] }),
        queryClient.invalidateQueries({ queryKey: ["overview-protocol-positions", position.chainId] }),
        queryClient.invalidateQueries({ queryKey: ["rebalance-context", position.chainId] }),
      ]);
    } catch (error) {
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
        setPlan(null);
      }}
      inverted={inverted}
      onInvertedChange={setInverted}
      dailyMove={context.data ? typicalDailyMove(context.data.priceHistory) : null}
      addFunds={addFunds}
      onAddFundsChange={(enabled) => {
        setAddFunds(enabled);
        setPlan(null);
      }}
      funds={funds}
      onFundChange={(token, text) => {
        setFundTexts((previous) => ({ ...previous, [token]: text }));
        setPlan(null);
      }}
      slippageText={slippageText}
      onSlippageChange={(text) => {
        setSlippageText(text);
        setPlan(null);
      }}
      maxImpactText={maxImpactText}
      onMaxImpactChange={(text) => {
        setMaxImpactText(text);
        setPlan(null);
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
