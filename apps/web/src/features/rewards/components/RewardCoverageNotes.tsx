"use client";

import { CabDataPanel, CabText } from "@/design-system";
import { CoverageStatement } from "@/features/data-coverage/CoverageStatement.component";
import type { SelectedReward } from "@/features/rewards/rewards.types";

type Props = { selectedReward: SelectedReward; labels: Record<string, string | ((value: string) => string)> };

export function RewardCoverageNotes({ selectedReward, labels }: Props) {
  const getCoverage = labels.getCoverage as (value: string) => string;
  const getText = labels.getText as (key: string) => string;
  return (
    <CabDataPanel>
      <CabText variant="mono" fontSize={13}>{labels.coverageNotes as string}</CabText>
      <CoverageStatement
        state={selectedReward.coverageNotes.coverageState}
        levelLabel={getCoverage(selectedReward.coverageNotes.coverageState)}
        reasons={selectedReward.coverageNotes.reasonCodes.map((code) => getText(`coverage:reasons.${code}`))}
      />
    </CabDataPanel>
  );
}
