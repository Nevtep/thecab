"use client";

import { CabCard, CabStack, CabText } from "@/design-system";
import { CoverageStatement } from "@/features/data-coverage/CoverageStatement.component";
import type { StrategyDetailView } from "@/features/strategies/strategies.types";

import styles from "@/features/strategies/StrategiesWorkspace.module.css";

type StrategyCoverageNoteProps = {
  note: StrategyDetailView["coverageNote"];
  label: string;
  translate: (key: string, options?: { defaultValue?: string }) => string;
};

export function StrategyCoverageNote({ label, note, translate }: StrategyCoverageNoteProps) {
  const noteClass = note.status === "full"
    ? styles.coverageNote
    : note.status === "unknown"
      ? styles.coverageNoteCritical
      : styles.coverageNoteProminent;

  return (
    <CabCard density="compact">
      <div className={noteClass} data-coverage-status={note.status}>
        <CabStack gap="$2">
          <CabStack row gap="$2" alignItems="center" flexWrap="wrap">
            <CabText variant="label">{label}</CabText>
          </CabStack>
          <CoverageStatement
            state={note.status}
            levelLabel={translate(`coverage:level.${note.status}`)}
            reasons={note.reasonCodes.map((reason) => translate(`coverage:reasons.${reason}`, { defaultValue: reason }))}
          />
          <CabText variant="heading">{translate(note.titleKey)}</CabText>
          <CabText variant="caption">{translate(note.bodyKey)}</CabText>
        </CabStack>
      </div>
    </CabCard>
  );
}
