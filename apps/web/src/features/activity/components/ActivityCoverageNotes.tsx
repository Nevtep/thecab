"use client";

import { CabKeyValueList, CabStack } from "@/design-system";
import { CoverageStatement } from "@/features/data-coverage/CoverageStatement.component";
import type { ActivityViewModel } from "@/features/activity/activity.types";

type Props = {
  activity: NonNullable<ActivityViewModel["selectedActivity"]>;
  labels: {
    coverage: string;
    affectsTotals: string;
    reasonCodes: string;
    yes: string;
    no: string;
    getCoverage: (value: string) => string;
    getReason: (value: string) => string;
  };
};

function affectsTotals(activity: NonNullable<ActivityViewModel["selectedActivity"]>) {
  return activity.coverage !== "excluded" && activity.coverage !== "unavailable" && activity.coverage !== "unresolved";
}

export function ActivityCoverageNotes({ activity, labels }: Props) {
  return (
    <CabStack gap="$3">
      <CoverageStatement
        state={activity.coverage}
        levelLabel={labels.getCoverage(activity.coverage)}
        reasons={activity.reasonCodes.map(labels.getReason)}
      />
      <CabKeyValueList items={[{ key: "affectsTotals", label: labels.affectsTotals, value: affectsTotals(activity) ? labels.yes : labels.no }]} />
    </CabStack>
  );
}
