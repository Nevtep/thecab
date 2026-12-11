"use client";

import { useQueryClient } from "@tanstack/react-query";
import { useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef } from "react";
import { useTranslation } from "react-i18next";

import { readableAnalysisStatus } from "@/analysis/analysisStatus";
import { CabSidebar, CabSidebarNavItem, CabStack, CabText, CabTopNav, ConnectedShell } from "@/design-system";
import { getOverviewNavigationItems } from "@/features/overview/overview.mappers";
import { PositionsComponent } from "@/features/positions/Positions.component";
import { derivePositionsScreenState, type PositionsFilterChip } from "@/features/positions/positions.mappers";
import { buildPositionDetailHref } from "@/features/positions/positions.navigation";
import { usePositionsListQuery } from "@/features/positions/positions.queries";
import {
  buildPositionsListPath,
  createDefaultPositionsUrlState,
  parsePositionsUrlState,
  type PositionsUrlState,
} from "@/features/positions/positions.urlState";
import { usePositionsViewPreferences } from "@/features/positions/positions.viewPrefs";
import { useAnalysisStatusQuery } from "@/queries/hooks";
import type { PositionsSort } from "@/server/positions/positions.contract";
import { SUPPORTED_CHAIN_ID } from "@/wallet/supportedChains";
import { useCabWallet } from "@/wallet/useCabWallet";

const isPending = (status: string | null) => status === "queued" || status === "running";
const isSettled = (status: string | null) => status === "ready" || status === "stale" || status === "failed" || status === "not_analyzed";

/** What removing a chip resets (FR-019). */
const CHIP_RESET: Record<PositionsFilterChip["key"], (defaults: PositionsUrlState) => Partial<PositionsUrlState>> = {
  kind: (d) => ({ kind: d.kind }),
  status: (d) => ({ status: d.status }),
  protocol: (d) => ({ protocol: d.protocol }),
  pool: () => ({ poolId: null }),
  dates: () => ({ from: null, to: null }),
  returnSign: (d) => ({ returnSign: d.returnSign }),
  coverage: (d) => ({ coverage: d.coverage }),
  search: () => ({ search: "" }),
};

export function PositionsContainer() {
  const router = useRouter();
  const queryClient = useQueryClient();
  const searchParams = useSearchParams();
  const { t, i18n } = useTranslation(["positions", "navigation"]);
  const previousStatus = useRef<string | null>(null);
  const { address, chainId, isConnected, isAuthenticated, isSupportedChain, isAuthReady } = useCabWallet();

  const walletAddress = address?.toLowerCase() ?? "";
  const resolvedChainId = chainId ?? SUPPORTED_CHAIN_ID;
  const isWalletReady = isAuthReady && Boolean(walletAddress) && isConnected && isAuthenticated && isSupportedChain;
  const state = useMemo(() => parsePositionsUrlState(new URLSearchParams(searchParams?.toString() ?? "")), [searchParams]);

  const analysisStatusQuery = useAnalysisStatusQuery({ walletAddress, chainId: resolvedChainId }, { enabled: isWalletReady });
  const listQuery = usePositionsListQuery({ chainId: resolvedChainId, walletAddress, state }, { enabled: isWalletReady });
  const { preferences } = usePositionsViewPreferences({ chainId: resolvedChainId, walletAddress });
  const readable = readableAnalysisStatus(analysisStatusQuery.data);
  const navigationItems = useMemo(() => getOverviewNavigationItems((readable ?? "not_analyzed") as never), [readable]);

  // FR-029: a finished re-analysis refreshes the list and an open detail, keeping the URL state.
  useEffect(() => {
    const next = analysisStatusQuery.data?.status ?? null;
    const previous = previousStatus.current;
    previousStatus.current = next;
    if (!walletAddress || !previous || previous === next || !isPending(previous) || !isSettled(next)) return;
    for (const queryKey of [
      ["positions", resolvedChainId, walletAddress],
      ["position", resolvedChainId, walletAddress],
      ["deposit", resolvedChainId],
      ["strategy", resolvedChainId],
    ]) {
      void queryClient.invalidateQueries({ queryKey });
    }
  }, [analysisStatusQuery.data?.status, queryClient, resolvedChainId, walletAddress]);

  const errorCode = listQuery.error instanceof Error ? listQuery.error.message : null;
  const screenState = derivePositionsScreenState({
    isWalletReady,
    analysisStatus: readable,
    analysisStatusIsLoading: analysisStatusQuery.isLoading,
    listIsLoading: listQuery.isLoading,
    listErrorCode: errorCode,
  });

  const replace = useCallback((next: PositionsUrlState) => {
    router.replace(buildPositionsListPath(next), { scroll: false });
  }, [router]);

  // A filter change resets the page and the not-found note; it keeps the selection, which is independent of the page.
  const onChange = useCallback((patch: Partial<PositionsUrlState>) => {
    replace({ ...state, page: 1, notFound: false, ...patch });
  }, [replace, state]);

  const onRemoveChip = useCallback((key: PositionsFilterChip["key"]) => {
    onChange(CHIP_RESET[key](createDefaultPositionsUrlState()));
  }, [onChange]);

  const onClearFilters = useCallback(() => {
    replace({ ...createDefaultPositionsUrlState(), selected: state.selected });
  }, [replace, state.selected]);

  const listHref = buildPositionsListPath({ ...state, selected: null, notFound: false });

  const onSelectRow = useCallback((positionKey: string) => {
    if (typeof window !== "undefined" && window.matchMedia("(max-width: 1023px)").matches) {
      router.push(buildPositionDetailHref({ positionKey, returnTo: listHref }));
      return;
    }
    replace({ ...state, selected: positionKey, notFound: false });
  }, [listHref, replace, router, state]);

  const onCloseDetail = useCallback(() => {
    const selectedRow = typeof document !== "undefined" ? (document.querySelector('tr[aria-selected="true"]') as HTMLElement | null) : null;
    replace({ ...state, selected: null });
    if (selectedRow) requestAnimationFrame(() => selectedRow.focus());
  }, [replace, state]);

  return (
    <ConnectedShell
      sidebar={
        <CabSidebar header={<CabText variant="heading">{t("positions:title")}</CabText>}>
          <CabStack gap="$2">
            {navigationItems.map((item) => (
              <CabSidebarNavItem
                key={item.key}
                iconName={item.iconName}
                label={t(item.labelKey)}
                state={item.stateKey}
                stateLabel={item.stateKey === "active" ? undefined : t(`navigation:states.${item.stateKey}`)}
                disabled={item.disabled}
                onPress={item.href ? () => router.push(item.href!) : undefined}
              />
            ))}
          </CabStack>
        </CabSidebar>
      }
      topBar={<CabTopNav title={t("positions:title")} />}
    >
      <PositionsComponent
        screenState={screenState}
        response={listQuery.data ?? null}
        state={state}
        locale={i18n.language}
        hiddenColumns={preferences.hiddenColumns}
        isRefreshing={listQuery.isFetching && !listQuery.isLoading}
        listHref={listHref}
        onRetry={() => void listQuery.refetch()}
        onChange={onChange}
        onRemoveChip={onRemoveChip}
        onClearFilters={onClearFilters}
        onSortChange={(sort: PositionsSort) => onChange({ sort })}
        onSelectRow={onSelectRow}
        onCloseDetail={onCloseDetail}
      />
    </ConnectedShell>
  );
}
