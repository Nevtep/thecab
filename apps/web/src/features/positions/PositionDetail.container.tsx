"use client";

import { useRouter } from "next/navigation";
import { useTranslation } from "react-i18next";

import { CabText } from "@/design-system";
import { DepositDetailContainer } from "@/features/deposits/DepositDetail.container";
import { PositionDetailComponent } from "@/features/positions/PositionDetail.component";
import { rangeShareText } from "@/features/positions/positions.mappers";
import { buildPositionDetailHref } from "@/features/positions/positions.navigation";
import { usePositionDetailQuery, useRefreshPositionsOnAnalysisCompletion } from "@/features/positions/positions.queries";
import { useAnalysisStatusQuery } from "@/queries/hooks";
import { SUPPORTED_CHAIN_ID } from "@/wallet/supportedChains";
import { StrategyDetailContainer } from "@/features/strategies/StrategyDetail.container";
import { useCabWallet } from "@/wallet/useCabWallet";

type PositionDetailContainerProps = {
  positionKey: string;
  /** Panel mode: closes the panel. Page mode: goes back to `backHref`. */
  onClose?: () => void;
  backHref: string;
  /** Panel mode offers the full-screen detail (FR-024) with a way back to the list. */
  showFullScreenLink?: boolean;
  /** Inside the detail sheet: the sheet owns the close control and the list, so the detail shows neither. */
  inSheet?: boolean;
};

export function PositionDetailContainer(input: PositionDetailContainerProps) {
  const router = useRouter();
  const { t, i18n } = useTranslation(["positions", "coverage", "deposits"]);
  const { address, chainId, isConnected, isAuthenticated, isSupportedChain, isAuthReady } = useCabWallet();
  const walletAddress = address?.toLowerCase() ?? "";
  const resolvedChainId = chainId ?? SUPPORTED_CHAIN_ID;
  const isWalletReady = isAuthReady && Boolean(walletAddress) && isConnected && isAuthenticated && isSupportedChain;

  // The full-screen page mounts without the list, so it follows analysis completion itself (FR-029); the panel
  // relies on the list's subscription.
  const isPage = !input.onClose && !input.inSheet;
  const analysisStatusQuery = useAnalysisStatusQuery({ walletAddress, chainId: resolvedChainId }, { enabled: isWalletReady && isPage });
  useRefreshPositionsOnAnalysisCompletion({
    chainId: resolvedChainId,
    walletAddress: isPage ? walletAddress : "",
    analysisStatus: analysisStatusQuery.data?.status ?? null,
  });

  const query = usePositionDetailQuery({ chainId: resolvedChainId, walletAddress, positionKey: input.positionKey }, { enabled: isWalletReady });
  const errorCode = query.error instanceof Error ? query.error.message : null;
  const screenState = !isWalletReady || query.isLoading
    ? "loading"
    : errorCode === "position_not_found" || errorCode === "invalid_payload"
      ? "not_found"
      : errorCode
        ? "error"
        : query.data ? "ready" : "not_found";

  const position = query.data?.position ?? null;
  const translate = (key: string, options?: Record<string, unknown>) => t(key, options ?? {});
  const rangeShare = position ? rangeShareText(position, i18n.language, translate) : null;
  const kindSection = position?.kind === "deposit" && position.references.depositId
    ? (
      <DepositDetailContainer
        depositId={position.references.depositId}
        embedded
        rangeShare={rangeShare ? <CabText variant="caption">{rangeShare}</CabText> : null}
      />
    )
    : position?.kind === "strategy" && position.references.strategyExposureId
      ? (
        // The strategy section keeps its own container; it adds no live read (FR-031).
        <StrategyDetailContainer strategyId={position.references.strategyExposureId} embedded />
      )
      : null;

  return (
    <PositionDetailComponent
      screenState={screenState}
      position={position}
      locale={i18n.language}
      onRetry={() => void query.refetch()}
      onClose={input.inSheet ? undefined : (input.onClose ?? (() => router.push(input.backHref)))}
      closeLabel={input.onClose ? t("positions:detail.close") : t("positions:detail.back")}
      onOpenFullScreen={input.showFullScreenLink
        ? () => router.push(buildPositionDetailHref({ positionKey: input.positionKey, returnTo: input.backHref }))
        : undefined}
      kindSection={kindSection}
    />
  );
}
