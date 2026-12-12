/** Stored reads of the wallet result (spec 022 FR-008) and the stored reference asset choice. */
import { and, asc, eq, gte, lte, sql } from "drizzle-orm";

import { readEngineV2SurfaceRows } from "@/server/analysis/engine-v2/materializers";
import { ASSET_QUANTITIES_SURFACE } from "@/server/analysis/engine-v2/materializers/asset-quantity-materializer";
import { getDb } from "@/server/db/client";
import { engineV2CashFlows, userPreferences } from "@/server/db/schema";
import { readOverviewPortfolioSnapshots } from "@/server/overview/overview.repository";
import { normalizeEngineV2RewardRow } from "@/server/rewards/rewards.repository";

import { parseAssetQuantityRows } from "./asset-quantity-history";
import type { CashFlowRow, DailyValue, RewardValue } from "./wallet-result.calc";

/** `user_preferences.key` of the reference asset choice, stored per wallet and chain. */
export const WALLET_RESULT_REFERENCE_KEY = "walletResultReferenceAsset";

type Scope = { chainId: number; walletAddress: string };

const toNumber = (value: unknown): number | null => {
  if (value === null || value === undefined || value === "") return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
};

/** A metadata list holding a balance with no USD value (`valueUsd: null`). */
const hasUnpricedBalance = (list: unknown) =>
  Array.isArray(list) && list.some((item) => typeof item === "object" && item !== null && (item as Record<string, unknown>).valueUsd === null);

/**
 * The daily historical series only (`snapshotKind: "analysis_engine_daily"`). The live series is
 * never mixed into the same comparison (spec 022 Definitions, "Wallet value").
 */
export function toDailyValues(rows: Array<{ capturedAt: Date; totalValueUsd: string | null; metadataJson: unknown }>): DailyValue[] {
  const byDay = new Map<string, DailyValue>();
  for (const row of rows) {
    const metadata = (row.metadataJson ?? {}) as Record<string, unknown>;
    if (metadata.snapshotKind !== "analysis_engine_daily") continue;
    const value = toNumber(row.totalValueUsd);
    if (value === null) continue;
    const day = typeof metadata.dayUtc === "string" ? metadata.dayUtc : row.capturedAt.toISOString().slice(0, 10);
    // A balance kept without a price means the total is not a full valuation (FR-007).
    const unpriced = hasUnpricedBalance(metadata.underlyingTokenBalances) || hasUnpricedBalance(metadata.idleTokens);
    byDay.set(day, { day, valueUsd: value, unpriced });
  }
  return [...byDay.values()].sort((left, right) => left.day.localeCompare(right.day));
}

export function toCashFlowRows(rows: Array<{
  flowKind: string;
  tokenAddress?: string | null;
  amountRaw?: string | null;
  valueUsdAtEvent: string | null;
  occurredAt: Date;
  coverageStatus: string;
  reasonCodes: string[] | null;
}>): CashFlowRow[] {
  return rows.map((row) => ({
    flowKind: row.flowKind,
    tokenAddress: row.tokenAddress?.toLowerCase() ?? null,
    amountRaw: row.amountRaw ?? null,
    valueUsd: toNumber(row.valueUsdAtEvent),
    occurredAt: row.occurredAt,
    coverageStatus: row.coverageStatus,
    reasonCodes: row.reasonCodes ?? [],
  }));
}

/**
 * Rewards read-model rows valued at claim (`usdValueAtClaim`), with the owner status and coverage
 * the rewards screen reads, through its own normalization.
 */
export function toRewardValues(rows: Array<Record<string, unknown>>): RewardValue[] {
  return rows.flatMap((raw) => {
    const row = normalizeEngineV2RewardRow(raw);
    const occurredAt = new Date(row.occurredAt);
    if (Number.isNaN(occurredAt.getTime())) return [];
    return [{ occurredAt, usd: toNumber(row.usdValueAtClaim), ownerStatus: row.owner.status, coverageState: row.coverageState }];
  });
}

export function readStoredReferenceKey(rows: Array<{ key: string; chainId: number | null; valueJson: Record<string, unknown> }>, chainId: number): string | null {
  const row = rows.find((item) => item.key === WALLET_RESULT_REFERENCE_KEY && item.chainId === chainId);
  return typeof row?.valueJson.assetKey === "string" ? row.valueJson.assetKey : null;
}

export async function readDailyWalletValues(input: Scope & { startAt: Date; endAt: Date }) {
  return toDailyValues(await readOverviewPortfolioSnapshots(input));
}

/** `engine_v2_cash_flows` of the wallet in a period, oldest first. */
export async function readWalletCashFlows(input: Scope & { startAt: Date; endAt: Date }) {
  const rows = await getDb()
    .select({
      flowKind: engineV2CashFlows.flowKind,
      tokenAddress: engineV2CashFlows.tokenAddress,
      amountRaw: engineV2CashFlows.amountRaw,
      valueUsdAtEvent: engineV2CashFlows.valueUsdAtEvent,
      occurredAt: engineV2CashFlows.occurredAt,
      coverageStatus: engineV2CashFlows.coverageStatus,
      reasonCodes: engineV2CashFlows.reasonCodes,
    })
    .from(engineV2CashFlows)
    .where(and(
      eq(engineV2CashFlows.chainId, input.chainId),
      eq(engineV2CashFlows.walletAddress, input.walletAddress.toLowerCase()),
      gte(engineV2CashFlows.occurredAt, input.startAt),
      lte(engineV2CashFlows.occurredAt, input.endAt),
    ))
    .orderBy(asc(engineV2CashFlows.occurredAt));
  return toCashFlowRows(rows);
}

/** Null when no rewards surface is published (read models disabled or not analyzed): unknown, not zero. */
export async function readRewardValues(input: Scope): Promise<RewardValue[] | null> {
  const rows = await readEngineV2SurfaceRows<Record<string, unknown>>({ ...input, surface: "rewards" });
  return rows === null ? null : toRewardValues(rows);
}

/** The stored daily asset quantities; null when no analysis stored them (unknown, not zero). */
export async function readAssetQuantityHistory(input: Scope) {
  const rows = await readEngineV2SurfaceRows<Record<string, unknown>>({ ...input, surface: ASSET_QUANTITIES_SURFACE });
  return parseAssetQuantityRows(input.chainId, rows);
}

export async function readReferenceKey(input: Scope) {
  const rows = await getDb()
    .select({ key: userPreferences.key, chainId: userPreferences.chainId, valueJson: userPreferences.valueJson })
    .from(userPreferences)
    .where(and(
      eq(userPreferences.walletAddress, input.walletAddress.toLowerCase()),
      eq(userPreferences.chainId, input.chainId),
      eq(userPreferences.key, WALLET_RESULT_REFERENCE_KEY),
    ));
  return readStoredReferenceKey(rows, input.chainId);
}

/**
 * Stores the reference asset choice of a wallet on a chain in one statement: concurrent first saves
 * meet on the `user_preferences_scope_key_uidx` index instead of failing on it.
 */
export async function writeReferenceKey(input: Scope & { assetKey: string }) {
  const now = new Date();
  await getDb().execute(sql`
    insert into user_preferences (wallet_address, chain_id, key, value_json, created_at, updated_at)
    values (${input.walletAddress.toLowerCase()}, ${input.chainId}, ${WALLET_RESULT_REFERENCE_KEY}, ${JSON.stringify({ assetKey: input.assetKey })}::jsonb, ${now}, ${now})
    on conflict (wallet_address, (coalesce(chain_id, -1)), key) do update set value_json = excluded.value_json, updated_at = excluded.updated_at
  `);
}
