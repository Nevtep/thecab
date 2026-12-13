import { formatUnits } from "viem";

import { getAlchemyTokenMetadata } from "@/server/providers/alchemy/getTokenMetadata";
import { listProtocolContracts } from "@/server/protocols/registry";

import type { LiveSnapshot, LiveSnapshotResult } from "./snapshot";

export type PendingTokenMetadata = Map<string, { symbol: string | null; decimals: number | null }>;

export type PendingAmount = {
  kind: "emissions" | "fees" | "relay";
  tokenAddress: string;
  tokenSymbol: string | null;
  /** Null when the token decimals are unknown. */
  amount: number | null;
  /** Reported by the gauge for several positions together; not split between them. */
  shared: boolean;
};

export type PendingRewards = { items: PendingAmount[]; complete: boolean; asOf: string; stale: boolean };

type Raw = { kind: PendingAmount["kind"]; token: string; amountRaw: string; shared?: boolean };
type Position = LiveSnapshot["positions"][number];
type BasicPosition = NonNullable<LiveSnapshot["basicPositions"]>[number];

const READ_FAILURES = ["earned_unavailable", "reward_token_unavailable", "pending_fees_unavailable"];
/** Snapshot reasons that mean a claimable position or relay may be missing altogether. */
export const DISCOVERY_FAILURES = [
  "basic_position", "relay_", "wallet_enumeration_", "staked_enumeration_", "gauge_discovery_incomplete",
  "enumeration_limit_reached", "position_read_failed", "lock_enumeration_",
];

function positionRaw(position: Position): Raw[] {
  return [
    ...(position.rewardToken && position.pendingEmissionsRaw !== null
      ? [{ kind: "emissions" as const, token: position.rewardToken, amountRaw: position.pendingEmissionsRaw }] : []),
    ...(position.pendingFees
      ? [
          { kind: "fees" as const, token: position.token0, amountRaw: position.pendingFees.amount0 },
          { kind: "fees" as const, token: position.token1, amountRaw: position.pendingFees.amount1 },
        ] : []),
  ];
}

/** Basic pools pay the new AERO, whose address the caller passes. */
function basicRaw(position: BasicPosition, aeroAddress: string | null): Raw[] {
  return [
    ...(aeroAddress && position.pendingEmissionsRaw !== null
      ? [{ kind: "emissions" as const, token: aeroAddress, amountRaw: position.pendingEmissionsRaw }] : []),
    ...(position.fees0Raw !== null ? [{ kind: "fees" as const, token: position.token0, amountRaw: position.fees0Raw }] : []),
    ...(position.fees1Raw !== null ? [{ kind: "fees" as const, token: position.token1, amountRaw: position.fees1Raw }] : []),
  ];
}

const basicMissing = (position: BasicPosition) =>
  position.pendingEmissionsRaw === null || position.fees0Raw === null || position.fees1Raw === null;

/** Sums raw amounts per kind and token; zero amounts are not listed. */
function amounts(raw: Raw[], metadata: PendingTokenMetadata): PendingAmount[] {
  const totals = new Map<string, { kind: Raw["kind"]; token: string; total: bigint; shared: boolean }>();
  for (const item of raw) {
    const token = item.token.toLowerCase();
    const key = `${item.kind}:${token}:${item.shared ? "shared" : "own"}`;
    const entry = totals.get(key) ?? { kind: item.kind, token, total: 0n, shared: item.shared ?? false };
    entry.total += BigInt(item.amountRaw);
    totals.set(key, entry);
  }
  const order = ["emissions", "fees", "relay"];
  const listed = [...totals.values()].filter((entry) => entry.total > 0n).sort((left, right) => order.indexOf(left.kind) - order.indexOf(right.kind));
  return listed.map((entry) => {
    const info = metadata.get(entry.token);
    return {
      kind: entry.kind,
      tokenAddress: entry.token,
      tokenSymbol: info?.symbol ?? null,
      // Full precision: a tiny positive balance must not become zero.
      amount: info?.decimals == null ? null : Number(formatUnits(entry.total, info.decimals)),
      shared: entry.shared,
    };
  });
}

function usable(result: LiveSnapshotResult | null) {
  return result && result.status !== "unavailable" ? { snapshot: result.snapshot, stale: result.status === "stale" } : null;
}

/** Everything the wallet can claim right now. Null when the chain could not be read. */
export function walletPending(result: LiveSnapshotResult | null, metadata: PendingTokenMetadata, aeroAddress: string | null = null): PendingRewards | null {
  const live = usable(result);
  if (!live) return null;
  const { snapshot, stale } = live;
  const open = snapshot.positions.filter((position) => !position.closed);
  const basic = snapshot.basicPositions ?? [];
  // A gauge total already includes every position it lists, even those read on their own.
  const covered = (position: Position) => (snapshot.gaugeEmissions ?? []).some((item) =>
    item.rewardToken && item.gauge === position.gauge && item.tokenIds.includes(position.tokenId));
  const raw: Raw[] = [
    ...open.flatMap((position) => positionRaw(covered(position) ? { ...position, pendingEmissionsRaw: null } : position)),
    ...(snapshot.gaugeEmissions ?? []).flatMap((item) => item.rewardToken
      ? [{ kind: "emissions" as const, token: item.rewardToken, amountRaw: item.amountRaw }] : []),
    ...basic.flatMap((position) => basicRaw(position, aeroAddress)),
    ...(snapshot.relayRewards ?? []).map((item) => ({ kind: "relay" as const, token: item.token, amountRaw: item.amountRaw })),
  ];
  const complete = !open.some((position) => position.reasonCodes.some((code) => READ_FAILURES.includes(code)))
    && !basic.some(basicMissing)
    && !snapshot.reasonCodes.some((code) => DISCOVERY_FAILURES.some((prefix) => code.startsWith(prefix)));
  return { items: amounts(raw, metadata), complete, asOf: snapshot.capturedAt, stale };
}

/** Pending amounts of one open deposit. Null when it is not among the positions read. */
export function depositPending(result: LiveSnapshotResult | null, depositId: string, metadata: PendingTokenMetadata, aeroAddress: string | null = null): PendingRewards | null {
  const live = usable(result);
  if (!live) return null;
  const { snapshot, stale } = live;
  const key = depositId.toLowerCase();
  const done = (raw: Raw[], complete: boolean) => ({ items: amounts(raw, metadata), complete, asOf: snapshot.capturedAt, stale });

  const position = snapshot.positions.find((item) => !item.closed
    && `${item.chainId}:${item.positionManager}:${item.tokenId}`.toLowerCase() === key);
  if (position) {
    // The gauge total is only shown when this position's own amount could not be read.
    const shared = position.pendingEmissionsRaw === null
      ? snapshot.gaugeEmissions?.find((item) => item.gauge === position.gauge && item.tokenIds.includes(position.tokenId))
      : undefined;
    return done(
      [
        ...positionRaw(position),
        ...(shared?.rewardToken ? [{ kind: "emissions" as const, token: shared.rewardToken, amountRaw: shared.amountRaw, shared: true }] : []),
      ],
      !position.reasonCodes.some((code) => READ_FAILURES.includes(code)),
    );
  }
  const basic = (snapshot.basicPositions ?? []).find((item) => key.startsWith(`${snapshot.chainId}:basic_amm:${item.pool.toLowerCase()}`));
  return basic ? done(basicRaw(basic, aeroAddress), !basicMissing(basic)) : null;
}

function newAeroAddress(chainId: number) {
  return listProtocolContracts({ chainId })
    .find((entry) => entry.role === "aero_token" && entry.protocolVersion === "aero")?.address.toLowerCase() ?? null;
}

/** Symbols and decimals of the tokens a snapshot can pay; a failed lookup leaves them unknown. */
export async function pendingContext(
  result: LiveSnapshotResult | null,
  chainId: number,
  lookup: typeof getAlchemyTokenMetadata = getAlchemyTokenMetadata,
) {
  const snapshot = usable(result)?.snapshot;
  const aeroAddress = newAeroAddress(chainId);
  const metadata: PendingTokenMetadata = new Map();
  if (!snapshot) return { metadata, aeroAddress };
  const addresses = [...new Set([
    ...snapshot.positions.flatMap((p) => [p.token0, p.token1, ...(p.rewardToken ? [p.rewardToken] : [])]),
    ...(snapshot.gaugeEmissions ?? []).flatMap((item) => (item.rewardToken ? [item.rewardToken] : [])),
    ...(snapshot.basicPositions ?? []).flatMap((p) => [p.token0, p.token1]),
    ...(snapshot.relayRewards ?? []).map((item) => item.token),
    ...(snapshot.basicPositions?.length && aeroAddress ? [aeroAddress] : []),
  ].map((address) => address.toLowerCase()))];
  const settled = await Promise.allSettled(addresses.map((address) => lookup(address, chainId)));
  settled.forEach((entry, index) => {
    const found = entry.status === "fulfilled" ? entry.value : null;
    // The snapshot already read the decimals, so a failed lookup does not lose the amount.
    const decimals = found?.decimals ?? snapshot.tokenInfo?.[addresses[index]]?.decimals ?? null;
    metadata.set(addresses[index], { symbol: found?.symbol ?? null, decimals });
  });
  return { metadata, aeroAddress };
}
