// Net portfolio value counts all current capital: idle assets, deployed positions and
// governance locks. "Deployed" never includes governance locks, and neither does the
// chart/snapshot total (idle + deployed): there is no historical series for locks yet.

function sumKnownUsd(values: Array<number | null>) {
  const known = values.filter((value): value is number => value !== null && Number.isFinite(value));
  return known.length === 0 ? null : known.reduce((total, value) => total + value, 0);
}

export function calculateNetPortfolioValueUsd(input: {
  idleValueUsd: number | null;
  deployedValueUsd: number | null;
  governanceValueUsd: number | null;
}) {
  return sumKnownUsd([input.idleValueUsd, input.deployedValueUsd, input.governanceValueUsd]);
}

export function sumProtocolReportedDeployedValueUsd(rows: Array<{ family: string; valueUsd: number | null }>) {
  return sumKnownUsd(rows.filter((row) => row.family !== "governance_lock").map((row) => row.valueUsd));
}
