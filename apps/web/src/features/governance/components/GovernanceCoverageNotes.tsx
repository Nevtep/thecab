"use client";

import { CabBadge, CabStack, CabText, cabColors } from "@/design-system";
import { CoverageStatement } from "@/features/coverage/CoverageStatement.component";
import type { GovernanceViewModel } from "@/features/governance/governance.types";

type Props = {
  coverageNotes: GovernanceViewModel["selectedDetail"]["coverageNotes"];
  labels: {
    coverage: string;
    confidence: string;
    affectsTotals: string;
    reasonCodes: string;
    yes: string;
    no: string;
    getCoverage: (value: string) => string;
    getConfidence: (value: string) => string;
    getReason: (value: string) => string;
  };
};

export function GovernanceCoverageNotes({ coverageNotes, labels }: Props) {
  return (
    <CabStack gap="$2">
      <CoverageStatement
        state={coverageNotes.coverageState}
        levelLabel={labels.getCoverage(coverageNotes.coverageState)}
        reasons={coverageNotes.reasonCodes.map(labels.getReason)}
      />
      <CabStack gap="$1">
        <CabText variant="caption" color={cabColors.text.secondary}>
          {labels.affectsTotals}: {coverageNotes.affectsTotals ? labels.yes : labels.no}
        </CabText>
        <CabText variant="caption" color={cabColors.text.secondary}>
          {labels.coverage}: {labels.getCoverage(coverageNotes.coverageState)} · {labels.confidence}: {labels.getConfidence(coverageNotes.confidence)}
        </CabText>
      </CabStack>
    </CabStack>
  );
}
