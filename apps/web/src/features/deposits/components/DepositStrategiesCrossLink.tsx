"use client";

import { useRouter } from "next/navigation";

import { CabButton, CabCard, CabStack, CabText } from "@/design-system";
import { CabTooltip } from "@/design-system/primitives/CabTooltip";
import { buildStrategyCrossLinkHref } from "@/features/positions/positions.navigation";
import { buildDepositRewardsHref } from "@/features/rewards/rewards.navigation";
import { depositIdChainId } from "@/server/positions/positions.contract";
import { SUPPORTED_CHAIN_ID } from "@/wallet/supportedChains";

type DepositStrategiesCrossLinkProps = {
  title: string;
  description: string;
  actionLabel: string;
  rewardsActionLabel?: string;
  depositId?: string;
  strategyId: string;
};

export function DepositStrategiesCrossLink(input: DepositStrategiesCrossLinkProps) {
  const router = useRouter();
  // The strategy row in the Positions view (spec 019 FR-026), on the deposit's own chain; the strategy id is
  // resolved to its exposure on the server.
  const chainId = (input.depositId ? depositIdChainId(input.depositId) : null) ?? SUPPORTED_CHAIN_ID;
  const href = buildStrategyCrossLinkHref({ chainId, strategyId: input.strategyId });

  return (
    <CabCard density="spacious">
      <CabStack gap="$2">
        <CabText variant="label">{input.title}</CabText>
        <CabText variant="caption">{input.description}</CabText>
        {href ? (
          <CabButton tone="secondary" controlSize="sm" onPress={() => router.push(href)}>
            {input.actionLabel}
          </CabButton>
        ) : (
          <CabTooltip label={input.description}>
            <span>
              <CabButton tone="secondary" controlSize="sm" disabled>
                {input.actionLabel}
              </CabButton>
            </span>
          </CabTooltip>
        )}
        {input.depositId && input.rewardsActionLabel ? (
          <CabButton tone="technical" controlSize="sm" onPress={() => router.push(buildDepositRewardsHref(input.depositId!))}>
            {input.rewardsActionLabel}
          </CabButton>
        ) : null}
        <CabText variant="caption">{input.strategyId}</CabText>
      </CabStack>
    </CabCard>
  );
}
