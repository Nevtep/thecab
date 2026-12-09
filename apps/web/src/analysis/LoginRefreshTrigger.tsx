"use client";

import { useEffect, useRef } from "react";

import { shouldStartLoginRefresh } from "@/analysis/loginRefresh";
import { useAnalysisStatusQuery, useStartAnalysisMutation } from "@/queries/hooks";
import { SUPPORTED_CHAIN_ID } from "@/wallet/supportedChains";
import { useCabWallet } from "@/wallet/useCabWallet";

/**
 * Starts an incremental analysis once per session when the last complete one is older than 24 h.
 * Renders nothing; the existing status polling shows the "updating" state and data age.
 */
export function LoginRefreshTrigger() {
  const { address, isConnected, isAuthenticated, isSupportedChain } = useCabWallet();
  const walletAddress = address?.toLowerCase() ?? "";
  const ready = Boolean(walletAddress && isConnected && isAuthenticated && isSupportedChain);
  const status = useAnalysisStatusQuery({ walletAddress, chainId: SUPPORTED_CHAIN_ID }, { enabled: ready });
  const start = useStartAnalysisMutation();
  const startedFor = useRef<string | null>(null);

  useEffect(() => {
    // A disconnect or sign-out ends the session, so the next login may refresh again.
    if (!isConnected || !isAuthenticated) startedFor.current = null;
    if (!ready || !status.data || startedFor.current === walletAddress) return;
    if (!shouldStartLoginRefresh({ status: status.data.status, lastSuccessfulRunAt: status.data.lastSuccessfulRunAt })) return;
    startedFor.current = walletAddress;
    start.mutate({ walletAddress, chainId: SUPPORTED_CHAIN_ID, mode: "incremental" }, {
      onSuccess: () => { void status.refetch(); },
    });
  }, [ready, isConnected, isAuthenticated, status.data, walletAddress, start, status]);

  return null;
}
