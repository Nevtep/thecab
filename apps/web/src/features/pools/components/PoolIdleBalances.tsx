"use client";

import { CabResidualAttributionPanel, CabStack, CabText } from "@/design-system";

export function PoolIdleBalances(input: {
  title: string;
  rows: Array<{ key: string; token: string; amount: string; value: string }>;
}) {
  if (input.rows.length === 0) return null;

  return (
    <CabResidualAttributionPanel>
      <CabStack gap="$1">
        <CabText variant="label">{input.title}</CabText>
        {input.rows.map((row) => (
          <CabText key={row.key} variant="data">{`${row.amount} ${row.token} · ${row.value}`}</CabText>
        ))}
      </CabStack>
    </CabResidualAttributionPanel>
  );
}
