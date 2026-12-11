/** Stored reads of the wallet result (spec 022 FR-008) and the stored reference asset choice. */
import { and, asc, eq, gte, lte } from "drizzle-orm";

import { readEngineV2SurfaceRows } from "@/server/analysis/engine-v2/materializers";
import { getDb } from "@/server/db/client";
import { engineV2CashFlows, userPreferences } from "@/server/db/schema";
import { readOverviewPortfolioSnapshots } from "@/server/overview/overview.repository";

import type { CashFlowRow, DailyValue, RewardValue } from "./wallet-result.calc";

/** `user_preferences.key` of the reference asset choice, stored per wallet and chain. */
export const WALLET_RESULT_REFERENCE_KEY = "walletResultReferenceAsset";

type Scope = { chainId: number; walletAddress: string };

const toNumber = (value: unknown): number | null => {
  if (value === null || value === undefined || value === "") return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
};

/**
 * The daily historical series only (`snapshotKind: "analysis_engine_daily"`). The live series is
 * never mixed into the same comparison (spec 022 Definitions, "Wallet value").
 */
export function toDailyValues(rows: Array<{ capturedAt: Date; totalValueUsd: string | null; metadataJson: unknown }>): DailyValue[] {
  const byDay = new Map<string, number>();
  for (const row of rows) {
    const metadata = (row.metadataJson ?? {}) as Record<string, unknown>;
    if (metadata.snapshotKind !== "analysis_engine_daily") continue;
    const value = toNumber(row.totalValueUsd);
    if (value === null) continue;
    const day = typeof metadata.dayUtc === "string" ? metadata.dayUtc : row.capturedAt.toISOString().slice(0, 10);
    byDay.set(day, value);
  }
  return [...byDay.entries()].sort(([left], [right]) => left.localeCompare(right)).map(([day, valueUsd]) => ({ day, valueUsd }));
}

export function toCashFlowRows(rows: Array<{
  flowKind: string;
  valueUsdAtEvent: string | null;
  occurredAt: Date;
  coverageStatus: string;
  reasonCodes: string[] | null;
}>): CashFlowRow[] {
  return rows.map((row) => ({
    flowKind: row.flowKind,
    valueUsd: toNumber(row.valueUsdAtEvent),
    occurredAt: row.occurredAt,
    coverageStatus: row.coverageStatus,
    reasonCodes: row.reasonCodes ?? [],
  }));
}

/** Rewards read-model rows valued at claim (`usdValueAtClaim`); rows without a valid date are skipped. */
export function toRewardValues(rows: Array<{ occurredAt?: unknown; usdValueAtClaim?: unknown }>): RewardValue[] {
  return rows.flatMap((row) => {
    const occurredAt = typeof row.occurredAt === "string" || row.occurredAt instanceof Date ? new Date(row.occurredAt) : null;
    if (!occurredAt || Number.isNaN(occurredAt.getTime())) return [];
    return [{ occurredAt, usd: toNumber(row.usdValueAtClaim) }];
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

export async function readRewardValues(input: Scope) {
  const rows = await readEngineV2SurfaceRows<Record<string, unknown>>({ ...input, surface: "rewards" });
  return toRewardValues(rows ?? []);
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

/** Stores the reference asset choice of a wallet on a chain (one row per wallet, chain and key). */
export async function writeReferenceKey(input: Scope & { assetKey: string }) {
  const walletAddress = input.walletAddress.toLowerCase();
  const valueJson = { assetKey: input.assetKey };
  await getDb().transaction(async (tx) => {
    const scope = and(
      eq(userPreferences.walletAddress, walletAddress),
      eq(userPreferences.chainId, input.chainId),
      eq(userPreferences.key, WALLET_RESULT_REFERENCE_KEY),
    );
    const existing = await tx.select({ id: userPreferences.id }).from(userPreferences).where(scope);
    if (existing.length > 0) {
      await tx.update(userPreferences).set({ valueJson, updatedAt: new Date() }).where(scope);
    } else {
      await tx.insert(userPreferences).values({ walletAddress, chainId: input.chainId, key: WALLET_RESULT_REFERENCE_KEY, valueJson });
    }
  });
}
