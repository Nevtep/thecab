import { SUPPORTED_CHAIN_ID } from "@/chains/chains";
import { assertSupportedChain } from "@/server/chains";
import { hasReadableAnalysis } from "@/analysis/analysisStatus";
import { getLatestAnalysisRunWithLastSuccess } from "@/server/analysis/analysis-run.repository";
import { readEngineV2SurfaceRows } from "@/server/analysis/engine-v2/materializers";
import {
  ASSET_TRUST_CLASSIFIER_VERSION,
  type AssetTrustClassifierInput,
  type OverviewTrustCoverageReasonCode,
} from "@/server/asset-trust/assetTrust.types";
import { classifyWalletAssetTrust } from "@/server/asset-trust/classifyWalletAssetTrust";
import { resolveKnownProtocolAssetMatch } from "@/server/asset-trust/knownProtocolAssets";
import {
  getCurrentTokenPricesByAddress,
  getHistoricalTokenPricesByAddress,
} from "@/server/providers/alchemy";
import { lookupProtocolContract } from "@/server/protocols/registry";
import { buildHistoricalComponentValueLookup } from "@/server/valuation/historicalValueLookup";
import { getAlchemyWalletTokens } from "@/server/providers/alchemy/getWalletTokens";
import { detectProtocolPositions } from "@/server/protocol-positions/detectProtocolPositions";
import {
  getLatestOverviewPortfolioSnapshot,
  readLatestOverviewPricePoints,
  readKnownProtocolContracts,
  readOverviewAnalyzedPortfolioSnapshots,
  readOverviewChartHistoryStartAt,
  readRecentOverviewAnalyzedActivity,
  readOverviewPricePointsInRange,
  readOverviewPortfolioSnapshots,
  readOverviewRealizedRewardEvents,
  insertOverviewCoverageReport,
  insertOverviewPortfolioSnapshot,
  insertOverviewRawProviderRecord,
  readOverviewFreshness,
  upsertOverviewFreshness,
  upsertOverviewPricePoint,
} from "@/server/overview/overview.repository";
import { buildRewardValueLookup, buildSnapshotValueLookup, toBucketTimestamp } from "@/server/overview/chart-snapshots";
import {
  calculateNetPortfolioValueUsd,
  sumProtocolReportedDeployedValueUsd,
} from "@/server/overview/net-portfolio-value";
import type {
  OverviewChartPoint,
  OverviewCoverageReasonCode,
  OverviewExclusionSummary,
  OverviewRange,
  OverviewRequest,
  OverviewResponse,
} from "@/server/overview/overview.types";

export const DEFAULT_OVERVIEW_RANGE: OverviewRange = "30d";

const OVERVIEW_BUCKET_CONFIG: Record<OverviewRange, { granularity: "hour" | "day"; bucketCount: number | null }> = {
  "30d": { granularity: "day", bucketCount: 30 },
  "90d": { granularity: "day", bucketCount: 90 },
  full_history: { granularity: "day", bucketCount: null },
};

const OVERVIEW_ACTIVITY_LIMIT: Record<OverviewRange, number> = {
  "30d": 48,
  "90d": 72,
  full_history: 96,
};

export function buildOverviewAnalyzedActivityReadInput(input: {
  surface: "activity" | "chart";
  walletAddress: string;
  chainId: number;
  range: OverviewRange;
  startAt?: Date;
  endAt?: Date;
}) {
  const baseInput = {
    walletAddress: input.walletAddress,
    chainId: input.chainId,
  };

  if (input.surface === "activity") {
    return {
      ...baseInput,
      limit: OVERVIEW_ACTIVITY_LIMIT[input.range],
    };
  }

  if (!input.startAt || !input.endAt) {
    throw new Error("OVERVIEW_CHART_ACTIVITY_RANGE_REQUIRED");
  }

  return {
    ...baseInput,
    startAt: input.startAt,
    endAt: input.endAt,
  };
}

const NATIVE_ETH_SENTINEL = "0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee";
const BASE_WETH_ADDRESS = "0x4200000000000000000000000000000000000006";
const BASE_CBBTC_ADDRESS = "0xcbb7c0000ab88b473b1f5afd9ef808440eed33bf";
const BASE_AERO_ADDRESS = "0x940181a94a35a4569e4529a3cdfb74e38fd98631";
const BASE_USDC_ADDRESS = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913";
const HISTORICAL_PRICE_BATCH_SIZE = 8;
const CURRENT_PRICE_CACHE_TTL_MS = 10 * 60 * 1000;
const MAX_ALCHEMY_CURRENT_PRICE_ADDRESSES_PER_REQUEST = 25;
const MAX_ALCHEMY_HISTORICAL_ADDRESSES_PER_REQUEST = 24;
const DUST_VALUE_THRESHOLD_USD = 1;

type WalletTokenRecord = Record<string, unknown>;

type TrustHydratedAssetRow = {
  assetRow: OverviewResponse["assets"]["rows"][number];
  trustInput: AssetTrustClassifierInput;
};

function isWalletTokenReadIncomplete(read: { truncated: boolean; failedBalanceCount: number }) {
  return read.truncated || read.failedBalanceCount > 0;
}

function canUseAnalyzedOverviewActivity(analysis: OverviewResponse["analysis"]) {
  return hasReadableAnalysis(analysis);
}

type OverviewDepositActivityContext = NonNullable<
  Awaited<ReturnType<typeof readRecentOverviewAnalyzedActivity>>[number]["depositContext"]
>;

type OverviewApprovalActivityContext = NonNullable<
  Awaited<ReturnType<typeof readRecentOverviewAnalyzedActivity>>[number]["approvalContext"]
>;

function summarizeActivityMovementSymbols(
  movements: Array<{
    directionIn: boolean;
    amountUsd: string | number | null;
    metadataJson: Record<string, unknown>;
  }>,
) {
  const incomingSymbols = Array.from(
    new Set(
      movements
        .filter((movement) => movement.directionIn)
        .map((movement) => asString(movement.metadataJson.symbol))
        .filter((symbol): symbol is string => Boolean(symbol)),
    ),
  );
  const outgoingSymbols = Array.from(
    new Set(
      movements
        .filter((movement) => !movement.directionIn)
        .map((movement) => asString(movement.metadataJson.symbol))
        .filter((symbol): symbol is string => Boolean(symbol)),
    ),
  );

  const segments = [
    outgoingSymbols.length > 0 ? `- ${outgoingSymbols.join(", ")}` : null,
    incomingSymbols.length > 0 ? `+ ${incomingSymbols.join(", ")}` : null,
  ].filter((segment): segment is string => Boolean(segment));

  return segments.length > 0 ? segments.join(" · ") : null;
}

function sumMovementUsd(
  movements: Array<{
    directionIn: boolean;
    amountUsd: string | number | null;
  }>,
  directionIn: boolean,
) {
  return movements.reduce((sum, movement) => {
    if (movement.directionIn !== directionIn) {
      return sum;
    }

    return sum + (asNumber(movement.amountUsd) ?? 0);
  }, 0);
}

type OverviewRewardPriceState = {
  latestPriceByToken: Map<string, number>;
  earliestBucketByToken: Map<string, string>;
  priceByTokenAndBucket: Map<string, Map<string, number>>;
};

function resolveOverviewKnownTokenDecimals(input: {
  chainId: number;
  tokenAddress: string | null;
  symbol: string | null;
  decimals: unknown;
}) {
  const explicitDecimals = asNumber(input.decimals);
  if (explicitDecimals !== null && explicitDecimals >= 0) {
    return Math.trunc(explicitDecimals);
  }

  if (input.chainId === 8453) {
    const normalizedAddress = input.tokenAddress?.toLowerCase() ?? null;
    const normalizedSymbol = normalizeTokenMetadata(input.symbol);

    if (normalizedAddress === BASE_WETH_ADDRESS || normalizedSymbol === "weth" || normalizedSymbol === "eth") {
      return 18;
    }

    if (normalizedAddress === BASE_AERO_ADDRESS || normalizedSymbol === "aero") {
      return 18;
    }

    if (normalizedAddress === BASE_USDC_ADDRESS || normalizedSymbol === "usdc") {
      return 6;
    }

    if (normalizedAddress === BASE_CBBTC_ADDRESS || normalizedSymbol === "cbbtc") {
      return 8;
    }
  }

  return null;
}

function parseOverviewTokenAmount(rawAmount: string, decimals: number | null) {
  if (decimals === null || !/^\d+$/.test(rawAmount)) {
    return 0;
  }

  const digits = rawAmount.padStart(decimals + 1, "0");
  const integerPart = digits.slice(0, digits.length - decimals);
  const fractionalPart = digits.slice(digits.length - decimals);
  const parsed = Number(`${integerPart}.${fractionalPart}`);
  return Number.isFinite(parsed) ? parsed : 0;
}

function resolveOverviewRewardTokenPrice(input: {
  tokenAddress: string;
  bucketTimestamp: string;
  priceState: OverviewRewardPriceState;
}) {
  const bucketPrice = input.priceState.priceByTokenAndBucket.get(input.tokenAddress)?.get(input.bucketTimestamp);
  if (typeof bucketPrice === "number") {
    return bucketPrice;
  }

  const earliestBucketTimestamp = input.priceState.earliestBucketByToken.get(input.tokenAddress);
  if (earliestBucketTimestamp && input.bucketTimestamp < earliestBucketTimestamp) {
    return 0;
  }

  return input.priceState.latestPriceByToken.get(input.tokenAddress) ?? 0;
}

function normalizeOverviewRewardPricingAddress(input: {
  chainId: number;
  tokenAddress: string | null;
  metadataJson: Record<string, unknown>;
}) {
  return resolveAlchemyPricingAddress(
    input.chainId,
    input.tokenAddress,
    asString(input.metadataJson.symbol),
    {
      name: asString(input.metadataJson.name),
    },
  );
}

export function buildOverviewRewardPriceState(input: {
  granularity: "hour" | "day";
  tokenAddresses: string[];
  currentPriceLookup: Map<string, { priceUsd: number; pricedAt: string | null; confidence: "high" | "medium" }>;
  priceRows: Array<{
    tokenAddress: string;
    pricedAt: Date;
    priceUsd: string | number;
  }>;
}) {
  const latestPriceByToken = new Map<string, number>();
  const earliestBucketByToken = new Map<string, string>();
  const priceByTokenAndBucket = new Map<string, Map<string, number>>();

  for (const tokenAddress of input.tokenAddresses) {
    const normalizedAddress = tokenAddress.toLowerCase();
    const currentPriceEntry = input.currentPriceLookup.get(normalizedAddress);
    if (currentPriceEntry) {
      latestPriceByToken.set(normalizedAddress, currentPriceEntry.priceUsd);
    }
  }

  for (const row of input.priceRows) {
    const tokenAddress = row.tokenAddress.toLowerCase();
    const priceUsd = asNumber(row.priceUsd);
    if (priceUsd === null || priceUsd <= 0) {
      continue;
    }

    const bucketTimestamp = toBucketTimestamp(row.pricedAt.toISOString(), input.granularity);
    const priceByBucket = priceByTokenAndBucket.get(tokenAddress) ?? new Map<string, number>();
    if (!priceByTokenAndBucket.has(tokenAddress)) {
      priceByTokenAndBucket.set(tokenAddress, priceByBucket);
    }
    if (!priceByBucket.has(bucketTimestamp)) {
      priceByBucket.set(bucketTimestamp, priceUsd);
    }

    if (!latestPriceByToken.has(tokenAddress)) {
      latestPriceByToken.set(tokenAddress, priceUsd);
    }

    const earliestBucketTimestamp = earliestBucketByToken.get(tokenAddress);
    if (!earliestBucketTimestamp || bucketTimestamp < earliestBucketTimestamp) {
      earliestBucketByToken.set(tokenAddress, bucketTimestamp);
    }
  }

  return {
    latestPriceByToken,
    earliestBucketByToken,
    priceByTokenAndBucket,
  } satisfies OverviewRewardPriceState;
}

export function resolveOverviewClaimRewardValueUsd(input: {
  chainId: number;
  occurredAt: Date;
  granularity: "hour" | "day";
  movements: Array<{
    tokenAddress: string | null;
    amountRaw?: string | null;
    directionIn: boolean;
    amountUsd: string | number | null;
    metadataJson: Record<string, unknown>;
  }>;
  priceState: OverviewRewardPriceState;
}) {
  const bucketTimestamp = toBucketTimestamp(input.occurredAt.toISOString(), input.granularity);

  const rewardValueUsd = input.movements.reduce((sum, movement) => {
    if (!movement.directionIn) {
      return sum;
    }

    const persistedAmountUsd = asNumber(movement.amountUsd);
    if (persistedAmountUsd !== null && persistedAmountUsd > 0) {
      return sum + persistedAmountUsd;
    }

    if (typeof movement.amountRaw !== "string" || movement.amountRaw.length === 0) {
      return sum;
    }

    const pricingAddress = normalizeOverviewRewardPricingAddress({
      chainId: input.chainId,
      tokenAddress: movement.tokenAddress,
      metadataJson: movement.metadataJson,
    });
    if (!pricingAddress) {
      return sum;
    }

    const decimals = resolveOverviewKnownTokenDecimals({
      chainId: input.chainId,
      tokenAddress: pricingAddress,
      symbol: asString(movement.metadataJson.symbol),
      decimals: movement.metadataJson.tokenDecimals ?? movement.metadataJson.decimals,
    });
    const amount = parseOverviewTokenAmount(movement.amountRaw, decimals);
    if (amount <= 0) {
      return sum;
    }

    const priceUsd = resolveOverviewRewardTokenPrice({
      tokenAddress: pricingAddress,
      bucketTimestamp,
      priceState: input.priceState,
    });

    return priceUsd > 0 ? sum + amount * priceUsd : sum;
  }, 0);

  return rewardValueUsd > 0 ? rewardValueUsd : null;
}

function isGovernanceEscrowDisplayEvent(input: {
  classification: string | null;
  metadataJson: Record<string, unknown>;
}) {
  const text = [
    input.classification,
    asString(input.metadataJson.category),
    asString(input.metadataJson.methodLabel),
    asString(input.metadataJson.summary),
  ]
    .filter(Boolean)
    .join(" ")
    .toLowerCase();

  return input.classification === "governance"
    || text.includes("voting escrow")
    || text.includes("veaero")
    || (text.includes("escrow") && text.includes("aerodrome"));
}

function resolveOverviewActivityDisplayClassification(input: {
  classification: string | null;
  metadataJson: Record<string, unknown>;
  movements: Array<{
    directionIn: boolean;
    amountUsd: string | number | null;
    metadataJson: Record<string, unknown>;
  }>;
}) {
  const text = [
    input.classification,
    asString(input.metadataJson.category),
    asString(input.metadataJson.methodLabel),
    asString(input.metadataJson.summary),
  ]
    .filter(Boolean)
    .join(" ")
    .toLowerCase();
  const hasIncoming = input.movements.some((movement) => movement.directionIn);
  const hasOutgoing = input.movements.some((movement) => !movement.directionIn);
  const incomingUsd = sumMovementUsd(input.movements, true);
  const outgoingUsd = sumMovementUsd(input.movements, false);
  const grossUsd = incomingUsd + outgoingUsd;
  const netUsd = Math.abs(incomingUsd - outgoingUsd);
  const hasBalancedMixedFlow = hasIncoming && hasOutgoing && grossUsd > 0 && netUsd <= grossUsd * 0.35;

  if (text.includes("rebalance") || input.classification?.startsWith("rebalance_")) {
    return "rebalance";
  }

  if (text.includes("airdrop") || input.classification === "airdrop") {
    return "airdrop";
  }

  if (text.includes("approve") || input.classification === "approve") {
    return "approve";
  }

  if (isGovernanceEscrowDisplayEvent({
    classification: input.classification,
    metadataJson: input.metadataJson,
  })) {
    return "governance";
  }

  if (text.includes("claim") || text.includes("collect") || input.classification === "claim") {
    return "claim";
  }

  if (
    hasBalancedMixedFlow &&
    !text.includes("swap") &&
    !text.includes("approve") &&
    !text.includes("airdrop") &&
    [
      "manual_deposit",
      "strategy_deposit",
      "manual_withdrawal",
      "strategy_withdraw",
      "deposit",
      "withdraw",
      "stake",
      "unstake",
    ].includes(input.classification ?? "")
  ) {
    return "rebalance";
  }

  if (text.includes("unstake")) {
    return "unstake";
  }

  if (text.includes("stake")) {
    return "stake";
  }

  if (
    text.includes("withdraw") ||
    text.includes("decrease") ||
    text.includes("burn") ||
    text.includes("remove") ||
    input.classification === "manual_withdrawal" ||
    input.classification === "strategy_withdraw"
  ) {
    return "withdraw";
  }

  if (
    text.includes("deposit") ||
    text.includes("mint") ||
    text.includes("increase") ||
    input.classification === "manual_deposit" ||
    input.classification === "strategy_deposit"
  ) {
    return "deposit";
  }

  if (text.includes("swap")) {
    return "swap";
  }

  if (text.includes("vote") || text.includes("lock") || text.includes("relay") || text.includes("bribe")) {
    return "governance";
  }

  if (hasIncoming && !hasOutgoing) {
    return "cash_in";
  }

  if (hasOutgoing && !hasIncoming) {
    return "cash_out";
  }

  return "other";
}

function getOverviewActivityLabelKey(classification: string) {
  switch (classification) {
    case "cash_in":
      return "overview:activity.classifications.cashIn";
    case "cash_out":
      return "overview:activity.classifications.cashOut";
    case "swap":
      return "overview:activity.classifications.swap";
    case "rebalance":
      return "overview:activity.classifications.rebalance";
    case "airdrop":
      return "overview:activity.classifications.airdrop";
    case "approve":
      return "overview:activity.classifications.approve";
    case "deposit":
      return "overview:activity.classifications.deposit";
    case "withdraw":
      return "overview:activity.classifications.withdraw";
    case "stake":
      return "overview:activity.classifications.stake";
    case "unstake":
      return "overview:activity.classifications.unstake";
    case "claim":
      return "overview:activity.classifications.claim";
    case "governance":
      return "overview:activity.classifications.governance";
    case "migration":
      return "overview:activity.classifications.migration";
    default:
      return "overview:activity.classifications.other";
  }
}

export function buildOverviewDepositMintDetail(input: {
  classification: string;
  depositContext: OverviewDepositActivityContext | null;
}) {
  if (input.classification !== "deposit" || !input.depositContext) {
    return null;
  }

  if (input.depositContext.protocol !== "aerodrome" || !input.depositContext.tokenId) {
    return null;
  }

  const symbolPair = [input.depositContext.primaryTokenSymbol, input.depositContext.secondaryTokenSymbol]
    .filter((value): value is string => typeof value === "string" && value.trim().length > 0)
    .join(" / ");
  const poolLabel = input.depositContext.poolLabel?.trim() || symbolPair || null;

  return poolLabel ? `${poolLabel} · #${input.depositContext.tokenId}` : `#${input.depositContext.tokenId}`;
}

export function buildOverviewApprovalDetail(input: {
  classification: string;
  approvalContext: OverviewApprovalActivityContext | null;
}) {
  if (input.classification !== "approve" || !input.approvalContext) {
    return null;
  }

  if (
    input.approvalContext.protocol !== "aerodrome"
    || !input.approvalContext.spenderContractType.toLowerCase().includes("gauge")
    || !input.approvalContext.tokenId
  ) {
    return null;
  }

  const poolLabel = input.approvalContext.poolLabel?.trim() || null;
  return poolLabel
    ? `Approved LP NFT #${input.approvalContext.tokenId} for ${poolLabel} gauge`
    : `Approved LP NFT #${input.approvalContext.tokenId} for gauge`;
}

function buildOverviewAnalyzedActivityDetail(input: {
  classification: string;
  metadataJson: Record<string, unknown>;
  depositContext: OverviewDepositActivityContext | null;
  approvalContext: OverviewApprovalActivityContext | null;
  movements: Array<{
    directionIn: boolean;
    amountUsd: string | number | null;
    metadataJson: Record<string, unknown>;
  }>;
}) {
  const depositMintDetail = buildOverviewDepositMintDetail({
    classification: input.classification,
    depositContext: input.depositContext,
  });
  if (depositMintDetail) {
    return depositMintDetail;
  }

  const approvalDetail = buildOverviewApprovalDetail({
    classification: input.classification,
    approvalContext: input.approvalContext,
  });
  if (approvalDetail) {
    return approvalDetail;
  }

  const summary = asString(input.metadataJson.summary)?.trim();
  const category = asString(input.metadataJson.category)?.trim();
  const normalizedCategory = category?.toLowerCase() ?? null;
  const summaryLooksMisleadingForGaugeStaking =
    input.classification === "stake"
      ? normalizedCategory === "nft sale" || normalizedCategory === "nft send" || normalizedCategory === "burn"
      : input.classification === "unstake"
        ? normalizedCategory === "mint" || normalizedCategory === "nft receive"
        : false;

  if (summary && !summaryLooksMisleadingForGaugeStaking) {
    return summary;
  }

  const methodLabel = asString(input.metadataJson.methodLabel)?.trim();
  const movementSummary = summarizeActivityMovementSymbols(input.movements);

  return [methodLabel ?? category ?? null, movementSummary]
    .filter((segment): segment is string => Boolean(segment))
    .join(" · ") || null;
}

function buildOverviewActivityFromAnalyzedRows(input: {
  response: OverviewResponse;
  rows: Awaited<ReturnType<typeof readRecentOverviewAnalyzedActivity>>;
}) {
  input.response.activity = {
    ...input.response.activity,
    source: "analyzed_history",
    coverageStatus: input.rows.some((row) => !row.classification || row.classification === "other") ? "partial" : "recent",
    coverageReasonCodes: null,
    items: input.rows.map((row) => {
      const classification = resolveOverviewActivityDisplayClassification({
        classification: row.classification,
        metadataJson: row.metadataJson,
        movements: row.movements,
      });

      return {
        id: row.id,
        occurredAt: row.occurredAt.toISOString(),
        eventType: row.eventType,
        classification,
        labelKey: getOverviewActivityLabelKey(classification),
        detail: buildOverviewAnalyzedActivityDetail({
          classification,
          metadataJson: row.metadataJson,
          depositContext: row.depositContext,
          approvalContext: row.approvalContext,
          movements: row.movements,
        }),
        txHash: row.txHash,
        confidence:
          row.confidence === "low" || row.confidence === "medium" || row.confidence === "high"
            ? row.confidence
            : null,
        isUnclassified: classification === "other",
      } satisfies OverviewResponse["activity"]["items"][number];
    }),
  };
}

export function mapEngineV2ActionToActivityClassification(action: string | null | undefined) {
  const normalized = action?.toLowerCase() ?? "";
  // The governance namespace goes first: lock increases and withdrawals are not pool liquidity.
  if (normalized.startsWith("governance_")) return normalized.endsWith("_claim") ? "claim" : "governance";
  // Migrations move a holding to its new contract: known neutral transfers (`lock_migrated` stays governance).
  if (normalized === "lp_migrated" || normalized === "liquid_migrated") return "migration";
  if (normalized === "manual_position_created") return "deposit";
  if (normalized.includes("rebalance")) return "rebalance";
  if (normalized.includes("reward") || normalized.includes("claim") || normalized.includes("fee")) return "claim";
  if (normalized.includes("unstake")) return "unstake";
  if (normalized.includes("stake")) return "stake";
  if (normalized.includes("withdraw") || normalized.includes("remove") || normalized.includes("decrease")) return "withdraw";
  if (normalized.includes("deposit") || normalized.includes("mint") || normalized.includes("increase")) return "deposit";
  if (normalized.includes("swap")) return "swap";
  if (normalized.includes("approv")) return "approve";
  if (normalized.includes("govern") || normalized.includes("vote") || normalized.includes("lock")) return "governance";
  return "other";
}

/**
 * Activity block from the Engine V2 `activity` read-model surface (DB-only). Used when the legacy
 * ledger has no rows for the wallet, e.g. wallets analyzed only by Engine V2.
 */
export function buildOverviewActivityFromEngineV2Rows(input: {
  response: OverviewResponse;
  rows: OverviewEngineV2ActivityChartRow[];
  startAt?: Date | null;
}) {
  const items = input.rows
    .flatMap((row) => {
      const occurredAt = row.occurredAt ? new Date(row.occurredAt) : null;
      if (!occurredAt || Number.isNaN(occurredAt.getTime())) return [];
      if (input.startAt && occurredAt < input.startAt) return [];
      return [{ row, occurredAt }];
    })
    .sort((left, right) => right.occurredAt.getTime() - left.occurredAt.getTime())
    .slice(0, 10)
    .map(({ row, occurredAt }, index) => {
      const classification = mapEngineV2ActionToActivityClassification(row.action);
      return {
        id: row.activityId ?? row.txHash ?? `engine-v2-${index}`,
        occurredAt: occurredAt.toISOString(),
        eventType: row.action ?? "unclassified",
        classification,
        labelKey: getOverviewActivityLabelKey(classification),
        detail: row.summary ?? row.selectedDetail?.actionSummary ?? null,
        txHash: row.txHash ?? null,
        confidence: null,
        isUnclassified: classification === "other",
      } satisfies OverviewResponse["activity"]["items"][number];
    });

  input.response.activity = {
    ...input.response.activity,
    source: "analyzed_history",
    coverageStatus: items.some((item) => item.isUnclassified) ? "partial" : "recent",
    coverageReasonCodes: null,
    items,
  };
  return items.length;
}

function mapOverviewActivityItemToChartEventType(input: {
  classification: string | null;
  eventType: string;
  detail: string | null;
  rewardValueUsd: number | null;
}) {
  if ((input.rewardValueUsd ?? 0) > 0 || input.classification === "claim") {
    return "claim" as const;
  }

  if (input.classification === "cash_out") {
    return "cash_out" as const;
  }

  if (input.classification === "rebalance") {
    return "rebalance" as const;
  }

  if (input.classification === "deposit" || input.classification === "stake") {
    return "redeploy" as const;
  }

  if (input.classification === "withdraw" || input.classification === "unstake") {
    return "move_to_idle" as const;
  }

  if (input.classification === "governance") {
    const text = `${input.eventType} ${input.detail ?? ""}`.toLowerCase();
    if (text.includes("vote")) {
      return "vote" as const;
    }

    if (text.includes("lock")) {
      return "lock" as const;
    }
  }

  return null;
}

function isCoreRebalanceSwapCandidate(input: {
  row: Awaited<ReturnType<typeof readRecentOverviewAnalyzedActivity>>[number];
  rows: Awaited<ReturnType<typeof readRecentOverviewAnalyzedActivity>>;
  classification: string;
}) {
  // Canonical rebalance labeling now comes from the engine via
  // `inferred_actions` (slice 3b/3c). A swap, withdraw, or deposit whose
  // ledger event id participates in a `rebalance_same_pool` action is
  // displayed as a rebalance regardless of its primitive classification.
  // The legacy 20-minute swap-proximity heuristic has been removed.
  void input.rows;
  void input.classification;
  return input.row.rebalanceMembership?.actionType === "rebalance_same_pool";
}

export function buildOverviewRewardFallbackEvents(input: {
  range: OverviewRange;
  rewardRows: Array<{
    occurredAt: Date;
    amountUsd: string | number | null;
    txHash: string;
  }>;
  existingTxHashes?: Iterable<string>;
}) {
  const granularity = getRecentOverviewBucketConfig(input.range).granularity;
  const existingTxHashes = new Set(
    Array.from(input.existingTxHashes ?? [], (txHash) => txHash.toLowerCase()),
  );
  const rewardFallbackEventsByTxHash = new Map<string, OverviewResponse["chart"]["events"][number]>();

  for (const rewardRow of input.rewardRows) {
    const txHash = rewardRow.txHash.toLowerCase();
    if (existingTxHashes.has(txHash)) {
      continue;
    }

    const rewardValueUsd = asNumber(rewardRow.amountUsd);
    if ((rewardValueUsd ?? 0) <= 0) {
      continue;
    }

    const resolvedRewardValueUsd = rewardValueUsd ?? 0;

    const existingEvent = rewardFallbackEventsByTxHash.get(txHash);
    if (!existingEvent) {
      rewardFallbackEventsByTxHash.set(txHash, {
        id: `reward-${txHash}`,
        type: "claim",
        occurredAt: rewardRow.occurredAt.toISOString(),
        capturedAt: toBucketTimestamp(rewardRow.occurredAt.toISOString(), granularity),
        detail: null,
        txHash: rewardRow.txHash,
        rewardValueUsd: resolvedRewardValueUsd,
      });
      continue;
    }

    rewardFallbackEventsByTxHash.set(txHash, {
      ...existingEvent,
      occurredAt: rewardRow.occurredAt < new Date(existingEvent.occurredAt)
        ? rewardRow.occurredAt.toISOString()
        : existingEvent.occurredAt,
      rewardValueUsd: (existingEvent.rewardValueUsd ?? 0) + resolvedRewardValueUsd,
    });
  }

  return Array.from(rewardFallbackEventsByTxHash.values()).sort((left, right) =>
    left.occurredAt.localeCompare(right.occurredAt),
  );
}

type OverviewEngineV2ActivityChartRow = {
  activityId?: string | null;
  action?: string | null;
  summary?: string | null;
  occurredAt?: string | null;
  txHash?: string | null;
  selectedDetail?: {
    actionSummary?: string | null;
    valueEffect?: {
      rewardValueUsd?: number | string | null;
      amountUsd?: number | string | null;
    } | null;
  } | null;
};

function mapEngineV2OverviewChartEventType(action: string | null | undefined): OverviewResponse["chart"]["events"][number]["type"] | null {
  const normalized = action?.toLowerCase() ?? "";

  if (normalized.startsWith("governance_")) {
    if (normalized.endsWith("_claim")) return "claim";
    return normalized === "governance_vote" || normalized === "governance_poke" ? "vote" : "lock";
  }
  if (normalized === "rebalance_same_pool" || normalized.includes("rebalance")) {
    return "rebalance";
  }
  if (normalized.includes("reward") || normalized.includes("claim") || normalized.includes("fee")) {
    return "claim";
  }
  if (normalized.includes("cash_out")) {
    return "cash_out";
  }
  if (normalized === "swap") {
    return "swap";
  }
  // Checked before deposits because "unstake" contains "stake".
  if (normalized.includes("withdraw") || normalized.includes("unstake")) {
    return "move_to_idle";
  }
  if (normalized.includes("created") || normalized.includes("deposit") || normalized.includes("stake")) {
    return "redeploy";
  }
  if (normalized.includes("lock")) {
    return "lock";
  }
  if (normalized.includes("vote")) {
    return "vote";
  }

  return null;
}

export function buildOverviewEngineV2ChartEvents(input: {
  range: OverviewRange;
  rows: OverviewEngineV2ActivityChartRow[] | null;
  startAt: Date;
  endAt: Date;
}) {
  const granularity = getRecentOverviewBucketConfig(input.range).granularity;
  const events: OverviewResponse["chart"]["events"] = [];

  for (const row of input.rows ?? []) {
    const occurredAt = row.occurredAt ? new Date(row.occurredAt) : null;
    if (!occurredAt || Number.isNaN(occurredAt.getTime()) || occurredAt < input.startAt || occurredAt > input.endAt) {
      continue;
    }

    const type = mapEngineV2OverviewChartEventType(row.action);
    if (!type) {
      continue;
    }

    const rewardValueUsd = type === "claim"
      ? asNumber(row.selectedDetail?.valueEffect?.rewardValueUsd)
        ?? asNumber(row.selectedDetail?.valueEffect?.amountUsd)
      : null;

    events.push({
      id: row.activityId ?? `${row.txHash ?? "engine-v2"}:${row.action ?? "activity"}:${row.occurredAt}`,
      type,
      occurredAt: occurredAt.toISOString(),
      capturedAt: toBucketTimestamp(occurredAt.toISOString(), granularity),
      detail: row.selectedDetail?.actionSummary ?? row.summary ?? row.action ?? null,
      txHash: row.txHash ?? null,
      rewardValueUsd,
    });
  }

  return events.sort((left, right) => left.occurredAt.localeCompare(right.occurredAt));
}

function mergeOverviewChartEvents(
  left: OverviewResponse["chart"]["events"],
  right: OverviewResponse["chart"]["events"],
) {
  const merged = new Map<string, OverviewResponse["chart"]["events"][number]>();

  for (const event of [...left, ...right]) {
    const key = `${event.type}:${event.txHash ?? event.id}:${event.capturedAt}`;
    const existing = merged.get(key);
    if (!existing) {
      merged.set(key, event);
      continue;
    }

    merged.set(key, {
      ...existing,
      rewardValueUsd: (existing.rewardValueUsd ?? 0) > 0 ? existing.rewardValueUsd : event.rewardValueUsd,
      detail: existing.detail ?? event.detail,
    });
  }

  return [...merged.values()].sort((leftEvent, rightEvent) =>
    leftEvent.occurredAt.localeCompare(rightEvent.occurredAt),
  );
}

export function buildOverviewChartEvents(input: {
  chainId: number;
  rows: Awaited<ReturnType<typeof readRecentOverviewAnalyzedActivity>>;
  range: OverviewRange;
  rewardValueByTxHash?: Map<string, number>;
  rewardPriceState?: OverviewRewardPriceState;
  rewardRows?: Array<{
    occurredAt: Date;
    amountUsd: string | number | null;
    txHash: string;
  }>;
}) {
  const granularity = getRecentOverviewBucketConfig(input.range).granularity;
  const events = input.rows.flatMap((row) => {
    const baseClassification = resolveOverviewActivityDisplayClassification({
      classification: row.classification,
      metadataJson: row.metadataJson,
      movements: row.movements,
    });
    const classification = isCoreRebalanceSwapCandidate({
      row,
      rows: input.rows,
      classification: baseClassification,
    })
      ? "rebalance"
      : baseClassification;
    const detail = buildOverviewAnalyzedActivityDetail({
      classification,
      metadataJson: row.metadataJson,
      depositContext: row.depositContext,
      approvalContext: row.approvalContext,
      movements: row.movements,
    });
    const rewardValueUsd = classification === "claim"
      ? input.rewardValueByTxHash?.get(row.txHash.toLowerCase()) ?? (
          input.rewardPriceState
            ? resolveOverviewClaimRewardValueUsd({
                chainId: input.chainId,
                occurredAt: row.occurredAt,
                granularity,
                movements: row.movements,
                priceState: input.rewardPriceState,
              })
            : null
        )
      : null;
    const type = mapOverviewActivityItemToChartEventType({
      classification,
      eventType: row.eventType,
      detail,
      rewardValueUsd,
    });

    if (!type) {
      return [];
    }

    return [{
      id: row.id,
      type,
      occurredAt: row.occurredAt.toISOString(),
      capturedAt: toBucketTimestamp(row.occurredAt.toISOString(), granularity),
      detail,
      txHash: row.txHash,
      rewardValueUsd,
    }] satisfies OverviewResponse["chart"]["events"];
  });

  const rewardFallbackEvents = buildOverviewRewardFallbackEvents({
    range: input.range,
    rewardRows: input.rewardRows ?? [],
    existingTxHashes: events
      .map((event) => event.txHash)
      .filter((txHash): txHash is string => Boolean(txHash)),
  });

  return [...events, ...rewardFallbackEvents].sort((left, right) =>
    left.occurredAt.localeCompare(right.occurredAt),
  );
}

function buildDistributionCompositionLabel(
  row: OverviewResponse["protocolPositions"]["rows"][number],
) {
  return row.strategyLabel ?? row.poolLabel ?? row.governanceLabel ?? row.label;
}

export function buildDistributionSliceComposition(
  rows: OverviewResponse["protocolPositions"]["rows"],
  family: OverviewResponse["protocolPositions"]["rows"][number]["family"],
): NonNullable<OverviewResponse["distribution"]["slices"][number]["composition"]> | null {
  const composition = rows
    .filter((row) => row.family === family)
    .map((row) => ({
      positionKey: row.positionKey,
      label: buildDistributionCompositionLabel(row),
      valueUsd: row.valueUsd,
      tokens: [
        row.primaryTokenSymbol
          ? {
              symbol: row.primaryTokenSymbol,
              tokenAddress: row.primaryTokenAddress,
              amount: row.primaryTokenAmount,
              valueUsd: row.primaryTokenValueUsd ?? null,
            }
          : null,
        row.secondaryTokenSymbol
          ? {
              symbol: row.secondaryTokenSymbol,
              tokenAddress: row.secondaryTokenAddress,
              amount: row.secondaryTokenAmount,
              valueUsd: row.secondaryTokenValueUsd ?? null,
            }
          : null,
      ].filter((token) => token !== null),
    }))
    .filter((entry) => entry.label.length > 0 || entry.tokens.length > 0 || entry.valueUsd !== null)
    .sort((left, right) => {
      const leftValue = left.valueUsd ?? -1;
      const rightValue = right.valueUsd ?? -1;

      if (rightValue !== leftValue) {
        return rightValue - leftValue;
      }

      return left.label.localeCompare(right.label);
    });

  return composition.length > 0 ? composition : null;
}

export function normalizeOverviewRange(range?: string | null): OverviewRange {
  if (range === "30d" || range === "90d" || range === "full_history") {
    return range;
  }

  return DEFAULT_OVERVIEW_RANGE;
}

export function getRecentOverviewBucketConfig(range: OverviewRange) {
  return OVERVIEW_BUCKET_CONFIG[range];
}

export function createEmptyRecentOverviewResponse(input: OverviewRequest): OverviewResponse {
  const chain = assertSupportedChain(input.chainId);

  return {
    walletAddress: input.walletAddress.toLowerCase(),
    chainId: input.chainId,
    mode: "recent_view",
    selectedRange: input.range,
    analysis: {
      status: "not_analyzed",
      runId: null,
      stage: "idle",
      progressPct: 0,
      lastSuccessfulRunAt: null,
      lastUpdatedAt: null,
      lastError: null,
    },
    coverage: {
      status: "recent",
      confidence: "medium",
      reasonCodes: ["analysisPending"],
      details: null,
    },
    summary: {
      source: "recent_provider_data",
      coverageStatus: "recent",
      coverageReasonCodes: ["analysisPending"],
      walletAddress: input.walletAddress.toLowerCase(),
      chainId: input.chainId,
      chainLabel: chain.name,
      lastRefreshedAt: null,
      modeLabelKey: "mode.recentView",
    },
    metrics: {
      source: "recent_provider_data",
      coverageStatus: "partial",
      coverageReasonCodes: ["analysisPending"],
      netPortfolioValueUsd: null,
      deployedValueUsd: null,
      idleValueUsd: null,
      changeOverSelectedPeriodPct: null,
      estimatedRealizedRewardsUsd: null,
      manualDepositsValueUsd: null,
      automatedStrategiesValueUsd: null,
      residualAttributedValueUsd: null,
      governanceValueUsd: null,
      exclusions: null,
    },
    chart: {
      source: "recent_provider_data",
      coverageStatus: "recent",
      coverageReasonCodes: ["analysisPending"],
      range: input.range,
      hasRewardMarkers: false,
      points: [],
      events: [],
    },
    distribution: {
      source: "partial_fallback",
      coverageStatus: "partial",
      coverageReasonCodes: ["analysisPending"],
      slices: [],
      exclusions: null,
    },
    assets: {
      source: "recent_provider_data",
      coverageStatus: "partial",
      coverageReasonCodes: ["analysisPending"],
      rows: [],
      hiddenSummary: null,
      defaultVisibleCount: 0,
    },
    protocolPositions: {
      source: "partial_fallback",
      coverageStatus: "unknown",
      coverageReasonCodes: null,
      rows: [],
      summary: {
        totalCount: 0,
        familyCounts: {
          manualDeposit: 0,
          strategyExposure: 0,
          governanceLock: 0,
          stakedLp: 0,
        },
        hasPartialValuation: false,
        hasShareLevelPositions: false,
        lastRefreshedAt: null,
      },
    },
    activity: {
      source: "recent_provider_data",
      coverageStatus: "recent",
      coverageReasonCodes: ["analysisPending"],
      items: [],
    },
  };
}

function createOverviewAnalysisState(input: {
  latestRun: Awaited<ReturnType<typeof getLatestAnalysisRunWithLastSuccess>>;
  freshness: Awaited<ReturnType<typeof readOverviewFreshness>>;
}) {
  const priorAnalyzedAt = input.latestRun?.lastCompletedAt ?? input.freshness?.lastAnalyzedAt ?? null;
  const analysisStatus = input.latestRun?.status === "queued" || input.latestRun?.status === "running"
    ? input.latestRun.status
    : input.latestRun?.status === "failed"
      ? "failed"
      : isStale(priorAnalyzedAt)
        ? "stale"
        : priorAnalyzedAt
          ? "ready"
          : "not_analyzed";

  return {
    status: analysisStatus,
    runId: input.latestRun?.id ?? input.freshness?.lastSuccessfulRunId ?? null,
    stage:
      input.latestRun?.stage ??
      (analysisStatus === "ready" || analysisStatus === "stale" ? "completed" : "idle"),
    progressPct:
      input.latestRun?.progressPct ?? (analysisStatus === "ready" || analysisStatus === "stale" ? 100 : 0),
    lastSuccessfulRunAt: priorAnalyzedAt ? priorAnalyzedAt.toISOString() : null,
    lastUpdatedAt: input.latestRun?.updatedAt ? input.latestRun.updatedAt.toISOString() : null,
    lastError: input.latestRun?.lastError ?? null,
  } as OverviewResponse["analysis"];
}

function buildOverviewActivityBlock(input: {
  response: OverviewResponse;
  history: Record<string, unknown>[];
  historyFulfilled: boolean;
  now: Date;
  walletAddress: string;
}) {
  input.response.activity = {
    ...input.response.activity,
    coverageStatus: input.historyFulfilled ? "recent" : "partial",
    coverageReasonCodes:
      input.historyFulfilled ? ["analysisPending"] : ["providerPartial", "analysisPending"],
    items: input.history.slice(0, 10).map((item: Record<string, unknown>, index) => ({
      id:
        asString(item.transaction_hash) ??
        asString(item.hash) ??
        `${input.walletAddress.toLowerCase()}-${index}`,
      occurredAt:
        asString(item.block_timestamp) ??
        asString(item.block_time) ??
        asString(item.created_at) ??
        input.now.toISOString(),
      eventType: asString(item.category) ?? "unclassified",
      classification: null,
      labelKey: "overview.activity.unclassified",
      detail: asString(item.summary) ?? asString(item.method_label) ?? asString(item.category),
      txHash: asString(item.transaction_hash) ?? asString(item.hash),
      confidence: "low",
      isUnclassified: true,
    })),
  };
}

export async function getRecentOverviewShell(input: OverviewRequest): Promise<OverviewResponse> {
  const response = createEmptyRecentOverviewResponse(input);
  const [latestRun, freshness, latestSnapshot] = await Promise.all([
    getLatestAnalysisRunWithLastSuccess(input.walletAddress, input.chainId),
    readOverviewFreshness(input),
    getLatestOverviewPortfolioSnapshot(input),
  ]);

  response.analysis = createOverviewAnalysisState({ latestRun, freshness });

  const snapshotCapturedAt = latestSnapshot?.capturedAt instanceof Date
    ? latestSnapshot.capturedAt.toISOString()
    : null;
  const freshnessMetadata = freshness?.metadataJson as Record<string, unknown> | null | undefined;
  const lastOverviewRefreshedAt = asString(freshnessMetadata?.lastOverviewRefreshedAt) ?? snapshotCapturedAt;
  const coverageReasonCodes: OverviewCoverageReasonCode[] = latestSnapshot ? [] : ["analysisPending"];
  const coverageStatus = latestSnapshot ? "recent" : "partial";

  response.coverage = {
    status: coverageStatus,
    confidence: latestSnapshot ? "high" : "medium",
    reasonCodes: coverageReasonCodes,
    details: null,
  };
  response.summary = {
    ...response.summary,
    coverageStatus,
    coverageReasonCodes,
    lastRefreshedAt: lastOverviewRefreshedAt,
  };
  response.metrics = {
    ...response.metrics,
    coverageStatus,
    coverageReasonCodes,
    ...buildOverviewSnapshotMetrics(latestSnapshot),
  };

  return response;
}

export async function getRecentOverviewActivity(input: OverviewRequest): Promise<OverviewResponse> {
  const response = createEmptyRecentOverviewResponse(input);
  const [latestRun, freshness] = await Promise.all([
    getLatestAnalysisRunWithLastSuccess(input.walletAddress, input.chainId),
    readOverviewFreshness(input),
  ]);

  const now = new Date();
  // Activity is history, and history is DB-only (analysis read models). There is no request-time
  // provider history: until an analysis has completed the block stays empty and partial.
  const historyFulfilled = false;
  const history: Array<Record<string, unknown>> = [];
  response.analysis = createOverviewAnalysisState({ latestRun, freshness });

  if (canUseAnalyzedOverviewActivity(response.analysis)) {
    const analyzedActivityRows = await readRecentOverviewAnalyzedActivity({
      ...buildOverviewAnalyzedActivityReadInput({
        surface: "activity",
        walletAddress: input.walletAddress,
        chainId: input.chainId,
        range: input.range,
      }),
    });

    if (analyzedActivityRows.length > 0) {
      buildOverviewActivityFromAnalyzedRows({
        response,
        rows: analyzedActivityRows,
      });

      return response;
    }

    const engineV2ActivityRows = await readEngineV2SurfaceRows<OverviewEngineV2ActivityChartRow>({
      chainId: input.chainId,
      walletAddress: input.walletAddress,
      surface: "activity",
    });
    if (engineV2ActivityRows && buildOverviewActivityFromEngineV2Rows({ response, rows: engineV2ActivityRows }) > 0) {
      return response;
    }
  }

  if (!historyFulfilled) {
    const coverageReasonCodes = buildProviderPartialReasonCodes(response.coverage.reasonCodes);
    response.coverage = {
      ...response.coverage,
      status: "partial",
      confidence: "medium",
      reasonCodes: coverageReasonCodes,
    };
    response.summary = {
      ...response.summary,
      coverageStatus: "partial",
      coverageReasonCodes,
      lastRefreshedAt: response.summary.lastRefreshedAt,
    };
  }

  response.summary = {
    ...response.summary,
    lastRefreshedAt: historyFulfilled ? now.toISOString() : response.summary.lastRefreshedAt,
  };

  buildOverviewActivityBlock({
    response,
    history,
    historyFulfilled,
    now,
    walletAddress: input.walletAddress,
  });

  return response;
}

export async function getRecentOverviewProtocolPositions(input: OverviewRequest): Promise<OverviewResponse> {
  const response = createEmptyRecentOverviewResponse(input);
  const [tokensResult, latestRun, freshness] = await Promise.all([
    getAlchemyWalletTokens(input.walletAddress, input.chainId).then(
      (value) => ({ status: "fulfilled" as const, value }),
      (error) => ({ status: "rejected" as const, reason: sanitizeProviderError(error) }),
    ),
    getLatestAnalysisRunWithLastSuccess(input.walletAddress, input.chainId),
    readOverviewFreshness(input),
  ]);

  const now = new Date();
  const tokens = tokensResult.status === "fulfilled" ? (tokensResult.value.result ?? []) : [];

  response.analysis = createOverviewAnalysisState({ latestRun, freshness });
  response.summary = {
    ...response.summary,
    lastRefreshedAt: now.toISOString(),
  };
  const walletTokensIncomplete = tokensResult.status !== "fulfilled" || isWalletTokenReadIncomplete(tokensResult.value);

  if (tokensResult.status === "fulfilled") {
    await insertOverviewRawProviderRecord({
      walletAddress: input.walletAddress,
      chainId: input.chainId,
      provider: "alchemy",
      endpoint: "/rpc/wallet-tokens",
      requestJson: { walletAddress: input.walletAddress, chainId: input.chainId },
      responseJson: {
        resultCount: tokens.length,
        tokens: tokens.map((token) => sanitizeWalletTokenForPersistence(token as WalletTokenRecord)),
      },
    });
  }

  const protocolPositions = await detectProtocolPositions({
    walletAddress: input.walletAddress,
    chainId: input.chainId,
    now,
  });

  if (protocolPositions.artifacts.manualCurrentState) {
    await insertOverviewRawProviderRecord({
      walletAddress: input.walletAddress,
      chainId: input.chainId,
      provider: "alchemy",
      endpoint: "/rpc/aerodrome/manual-positions",
      requestJson: {
        walletAddress: input.walletAddress,
        chainId: input.chainId,
      },
      responseJson: protocolPositions.artifacts.manualCurrentState,
    });
  }

  if (protocolPositions.artifacts.mellowCurrentState) {
    await insertOverviewRawProviderRecord({
      walletAddress: input.walletAddress,
      chainId: input.chainId,
      provider: "alchemy",
      endpoint: "/rpc/mellow/strategy-wrappers",
      requestJson: {
        walletAddress: input.walletAddress,
        chainId: input.chainId,
      },
      responseJson: protocolPositions.artifacts.mellowCurrentState,
    });
  }

  response.protocolPositions = protocolPositions.block;
  const shellCoverageStatus = walletTokensIncomplete ? "partial" : toRequiredOverviewCoverageStatus(protocolPositions.block.coverageStatus);
  response.coverage = {
    ...response.coverage,
    status: shellCoverageStatus,
    confidence: shellCoverageStatus === "recent" ? "high" : "medium",
    reasonCodes: [...(protocolPositions.block.coverageReasonCodes ?? []), ...(walletTokensIncomplete ? ["providerPartial" as const] : [])],
  };
  response.summary = {
    ...response.summary,
    coverageStatus: shellCoverageStatus,
    coverageReasonCodes: response.coverage.reasonCodes,
  };

  return response;
}

export async function getRecentOverviewChart(input: OverviewRequest): Promise<OverviewResponse> {
  try {
    return await getRecentOverview(input);
  } catch (error) {
    if (!isProviderRequestFailed(error)) {
      throw error;
    }

    return getRecentOverviewChartFallback(input);
  }
}

export async function getRecentOverviewCurrentState(input: OverviewRequest): Promise<OverviewResponse> {
  try {
    return await getRecentOverview(input);
  } catch (error) {
    if (!isProviderRequestFailed(error)) {
      throw error;
    }

    return getRecentOverviewCurrentStateFallback(input);
  }
}

function asString(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function asNumber(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) {
    return value;
  }

  if (typeof value === "string" && value.trim().length > 0) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }

  return null;
}

function asBoolean(value: unknown) {
  return value === true;
}

function asBooleanOrNull(value: unknown): boolean | null {
  if (value === true) {
    return true;
  }

  if (value === false) {
    return false;
  }

  return null;
}

function formatBalance(balanceRaw: string | null, decimals: number | null) {
  if (!balanceRaw || !/^\d+$/.test(balanceRaw)) {
    return "0";
  }

  const safeDecimals = Math.max(0, decimals ?? 0);
  const raw = BigInt(balanceRaw);
  const divisor = BigInt(10) ** BigInt(safeDecimals);
  const whole = raw / divisor;
  const fraction = raw % divisor;

  if (safeDecimals === 0) {
    return whole.toString();
  }

  const fractionText = fraction.toString().padStart(safeDecimals, "0").replace(/0+$/, "");
  if (!fractionText) {
    return whole.toString();
  }

  return `${whole.toString()}.${fractionText.slice(0, 6)}`;
}

function buildChartPoints(
  bucketTimestamps: string[],
  seriesByToken: Map<string, Map<string, number>>,
  tokenBalances: Array<{ tokenAddress: string; balance: number }>,
  snapshotValuesByBucket: Map<string, {
    totalValueUsd: number | null;
    deployedValueUsd: number | null;
    idleValueUsd: number | null;
    rewardValueUsd: number | null;
  }>,
  rewardValuesByBucket: Map<string, number>,
  estimatedDeployedValueByBucket: Map<string, number | null>,
  hasProtocolPositions: boolean,
  hasPartialProtocolHistory: boolean,
) {
  function estimateIdleValueUsd(bucketTimestamp: string) {
    let idleValueUsd = 0;
    let hasIdleValue = false;
    let hasMissingPrice = false;

    for (const tokenBalance of tokenBalances) {
      const priceByBucket = seriesByToken.get(tokenBalance.tokenAddress);
      const historicalPriceUsd = priceByBucket?.get(bucketTimestamp);

      if (historicalPriceUsd === undefined) {
        hasMissingPrice = true;
        continue;
      }

      idleValueUsd += tokenBalance.balance * historicalPriceUsd;
      hasIdleValue = true;
    }

    return {
      idleValueUsd: hasIdleValue ? idleValueUsd : null,
      hasMissingPrice,
    };
  }

  let hasPartialHistory = hasPartialProtocolHistory;

  const points: OverviewChartPoint[] = bucketTimestamps.map((bucketTimestamp) => {
    const snapshotPoint = snapshotValuesByBucket.get(bucketTimestamp);
    if (snapshotPoint) {
      const estimatedDeployedValueUsd = estimatedDeployedValueByBucket.get(bucketTimestamp) ?? null;
      const shouldMergeDeployedValue = snapshotPoint.deployedValueUsd === null && estimatedDeployedValueUsd !== null;
      const deployedValueUsd = shouldMergeDeployedValue
        ? estimatedDeployedValueUsd
        : snapshotPoint.deployedValueUsd;
      const estimatedIdleValue = estimateIdleValueUsd(bucketTimestamp);
      if (snapshotPoint.idleValueUsd === null && estimatedIdleValue.hasMissingPrice) {
        hasPartialHistory = true;
      }
      const idleValueUsd = snapshotPoint.idleValueUsd ?? estimatedIdleValue.idleValueUsd;
      const totalValueUsd =
        shouldMergeDeployedValue || snapshotPoint.totalValueUsd === null
          ? (idleValueUsd === null && deployedValueUsd === null
              ? null
              : (idleValueUsd ?? 0) + (deployedValueUsd ?? 0))
          : snapshotPoint.totalValueUsd ??
            (idleValueUsd === null && deployedValueUsd === null
              ? null
              : (idleValueUsd ?? 0) + (deployedValueUsd ?? 0));

      return {
        capturedAt: bucketTimestamp,
        totalValueUsd,
        deployedValueUsd,
        idleValueUsd,
        rewardValueUsd:
          (() => {
            const derivedRewardValueUsd = rewardValuesByBucket.get(bucketTimestamp) ?? null;
            if (derivedRewardValueUsd !== null && derivedRewardValueUsd > 0) {
              return derivedRewardValueUsd;
            }

            return snapshotPoint.rewardValueUsd ?? null;
          })(),
      };
    }

    if (hasProtocolPositions && !estimatedDeployedValueByBucket.has(bucketTimestamp)) {
      hasPartialHistory = true;
    }

    const estimatedIdleValue = estimateIdleValueUsd(bucketTimestamp);
    if (estimatedIdleValue.hasMissingPrice) {
      hasPartialHistory = true;
    }

    const estimatedDeployedValueUsd = estimatedDeployedValueByBucket.get(bucketTimestamp) ?? null;
    const totalValueUsd =
      estimatedIdleValue.idleValueUsd === null && estimatedDeployedValueUsd === null
        ? null
        : (estimatedIdleValue.idleValueUsd ?? 0) + (estimatedDeployedValueUsd ?? 0);

    return {
      capturedAt: bucketTimestamp,
      totalValueUsd,
      deployedValueUsd: estimatedDeployedValueUsd,
      idleValueUsd: estimatedIdleValue.idleValueUsd,
      rewardValueUsd: rewardValuesByBucket.get(bucketTimestamp) ?? null,
    };
  });

  return {
    points,
    hasPartialHistory,
  };
}

function sanitizeProviderError(error: unknown) {
  const message = error instanceof Error ? error.message : String(error);
  if (message.startsWith("ALCHEMY_")) {
    return new Error("PROVIDER_REQUEST_FAILED");
  }

  return error instanceof Error ? error : new Error("OVERVIEW_FAILED");
}

function isStale(lastSuccessfulRunAt: Date | null) {
  if (!lastSuccessfulRunAt) {
    return false;
  }

  return Date.now() - lastSuccessfulRunAt.getTime() > 7 * 24 * 60 * 60 * 1000;
}

function floorDateToGranularity(date: Date, granularity: "hour" | "day") {
  const alignedDate = new Date(date);

  alignedDate.setUTCMinutes(0, 0, 0);
  if (granularity === "day") {
    alignedDate.setUTCHours(0, 0, 0, 0);
  }

  return alignedDate;
}

function buildBucketTimestamps(range: OverviewRange, referenceDate: Date, startAt?: Date | null) {
  const config = getRecentOverviewBucketConfig(range);
  const alignedEndDate = floorDateToGranularity(referenceDate, config.granularity);
  const bucketMs = config.granularity === "hour" ? 60 * 60 * 1000 : 24 * 60 * 60 * 1000;
  const bucketCount = config.bucketCount ?? (() => {
    const alignedStartDate = floorDateToGranularity(startAt ?? referenceDate, config.granularity);
    const elapsedMs = Math.max(0, alignedEndDate.getTime() - alignedStartDate.getTime());
    return Math.floor(elapsedMs / bucketMs) + 1;
  })();

  return Array.from({ length: bucketCount }, (_, index) => {
    const offset = bucketCount - index - 1;
    return new Date(alignedEndDate.getTime() - offset * bucketMs).toISOString();
  });
}

function fillMissingBucketPrices(
  bucketTimestamps: string[],
  priceSeriesByBucket: Map<string, number>,
  fallbackPriceUsd: number | null,
) {
  let lastSeenPriceUsd: number | null = null;

  for (const bucketTimestamp of bucketTimestamps) {
    const nextPriceUsd = priceSeriesByBucket.get(bucketTimestamp);
    if (nextPriceUsd !== undefined) {
      lastSeenPriceUsd = nextPriceUsd;
      continue;
    }

    if (lastSeenPriceUsd !== null) {
      priceSeriesByBucket.set(bucketTimestamp, lastSeenPriceUsd);
    }
  }

  let nextSeenPriceUsd: number | null = null;
  for (const bucketTimestamp of [...bucketTimestamps].reverse()) {
    const previousPriceUsd = priceSeriesByBucket.get(bucketTimestamp);
    if (previousPriceUsd !== undefined) {
      nextSeenPriceUsd = previousPriceUsd;
      continue;
    }

    if (nextSeenPriceUsd !== null) {
      priceSeriesByBucket.set(bucketTimestamp, nextSeenPriceUsd);
      continue;
    }

    if (fallbackPriceUsd !== null) {
      priceSeriesByBucket.set(bucketTimestamp, fallbackPriceUsd);
    }
  }
}

async function hydrateCurrentPriceLookup(input: {
  walletAddress: string;
  chainId: number;
  addresses: string[];
  now: Date;
  priceLookup: Map<string, { priceUsd: number; pricedAt: string | null; confidence: "high" | "medium" }>;
}) {
  const normalizedAddresses = Array.from(
    new Set(
      input.addresses
        .map((address) => address.toLowerCase())
        .filter((address) => address.length > 0),
    ),
  );

  if (normalizedAddresses.length === 0) {
    return false;
  }

  const cachedPricePoints = await readLatestOverviewPricePoints({
    chainId: input.chainId,
    tokenAddresses: normalizedAddresses,
  });
  const staleFallbackPriceLookup = new Map<string, { priceUsd: number; pricedAt: string | null; confidence: "high" | "medium" }>();

  for (const cachedPricePoint of cachedPricePoints) {
    const address = cachedPricePoint.tokenAddress.toLowerCase();
    const priceUsd = Number(cachedPricePoint.priceUsd);
    if (!Number.isFinite(priceUsd)) {
      continue;
    }

    const cachedEntry = {
      priceUsd,
      pricedAt: cachedPricePoint.pricedAt.toISOString(),
      confidence: cachedPricePoint.confidence === "high" ? "high" as const : "medium" as const,
    };
    const ageMs = Math.max(0, input.now.getTime() - cachedPricePoint.pricedAt.getTime());

    if (ageMs <= CURRENT_PRICE_CACHE_TTL_MS) {
      input.priceLookup.set(address, cachedEntry);
    } else {
      staleFallbackPriceLookup.set(address, {
        ...cachedEntry,
        confidence: "medium",
      });
    }
  }

  const missingAddresses = normalizedAddresses.filter((address) => !input.priceLookup.has(address));
  if (missingAddresses.length === 0) {
    return false;
  }

  let priceFetchFailed = false;

  for (
    let batchStart = 0;
    batchStart < missingAddresses.length;
    batchStart += MAX_ALCHEMY_CURRENT_PRICE_ADDRESSES_PER_REQUEST
  ) {
    const addressBatch = missingAddresses.slice(
      batchStart,
      batchStart + MAX_ALCHEMY_CURRENT_PRICE_ADDRESSES_PER_REQUEST,
    );

    if (addressBatch.length === 0) {
      continue;
    }

    try {
      const prices = await getCurrentTokenPricesByAddress(input.chainId, addressBatch);
      await insertOverviewRawProviderRecord({
        walletAddress: input.walletAddress,
        chainId: input.chainId,
        provider: "alchemy",
        endpoint: "/prices/v1/tokens/by-address",
        requestJson: {
          chainId: input.chainId,
          addresses: addressBatch,
          maxAddressesPerRequest: MAX_ALCHEMY_CURRENT_PRICE_ADDRESSES_PER_REQUEST,
          batchSize: addressBatch.length,
        },
        responseJson: { resultCount: prices.data?.length ?? 0 },
      });

      for (const item of prices.data ?? []) {
        const address = item.address.toLowerCase();
        const usdPrice = item.prices?.find((price) => price.currency === "usd") ?? item.prices?.[0];
        const priceUsd = usdPrice ? Number(usdPrice.value) : NaN;
        if (!Number.isFinite(priceUsd)) {
          continue;
        }

        input.priceLookup.set(address, {
          priceUsd,
          pricedAt: usdPrice?.lastUpdatedAt ?? null,
          confidence: "high",
        });

        await upsertOverviewPricePoint({
          walletAddress: input.walletAddress,
          chainId: input.chainId,
          tokenAddress: address,
          pricedAt: usdPrice?.lastUpdatedAt ? new Date(usdPrice.lastUpdatedAt) : input.now,
          priceUsd: String(priceUsd),
          metadataJson: { provider: "alchemy" },
        });
      }
    } catch {
      priceFetchFailed = true;
    }
  }

  for (const address of missingAddresses) {
    if (input.priceLookup.has(address)) {
      continue;
    }

    const staleFallbackEntry = staleFallbackPriceLookup.get(address);
    if (staleFallbackEntry) {
      input.priceLookup.set(address, staleFallbackEntry);
    }
  }

  return priceFetchFailed || missingAddresses.some((address) => !input.priceLookup.has(address));
}

/**
 * Stored prices as one value per bucket, or null when they hold no series of the
 * range's resolution: isolated prices are never spread across the range.
 */
export function buildCachedBucketSeries(input: {
  rows: Array<{ pricedAt: Date; priceUsd: string; resolution: string }>;
  bucketTimestamps: string[];
  granularity: "hour" | "day";
  cacheResolution: string;
}) {
  if (!input.rows.some((row) => row.resolution === input.cacheResolution)) return null;

  const priceSeriesByBucket = new Map<string, number>();
  let latest: { priceUsd: number; pricedAt: Date } | null = null;
  // Newest first, so each bucket keeps its latest price.
  for (const row of [...input.rows].sort((left, right) => right.pricedAt.getTime() - left.pricedAt.getTime())) {
    const priceUsd = Number(row.priceUsd);
    if (!Number.isFinite(priceUsd)) continue;
    latest ??= { priceUsd, pricedAt: row.pricedAt };
    const bucketTimestamp = toBucketTimestamp(row.pricedAt.toISOString(), input.granularity);
    if (!priceSeriesByBucket.has(bucketTimestamp)) priceSeriesByBucket.set(bucketTimestamp, priceUsd);
  }
  if (!latest) return null;

  fillMissingBucketPrices(input.bucketTimestamps, priceSeriesByBucket, latest.priceUsd);
  return {
    priceSeriesByBucket,
    latestHistoricalPoint: { priceUsd: latest.priceUsd, pricedAt: latest.pricedAt.toISOString() },
  };
}

async function hydrateHistoricalPriceLookup(input: {
  walletAddress: string;
  chainId: number;
  range: OverviewRange;
  bucketTimestamps: string[];
  granularity: "hour" | "day";
  addresses: string[];
  historicalPriceLookup: Map<string, Map<string, number>>;
  latestHistoricalPriceLookup: Map<string, { priceUsd: number; pricedAt: string | null }>;
  currentPriceLookup: Map<string, { priceUsd: number; pricedAt: string | null; confidence: "high" | "medium" }>;
}) {
  const normalizedAddresses = Array.from(
    new Set(
      input.addresses
        .map((address) => address.toLowerCase())
        .filter((address) => address.length > 0)
        .filter((address) => !input.historicalPriceLookup.has(address)),
    ),
  );

  if (normalizedAddresses.length === 0) {
    return false;
  }

  const startTime = input.bucketTimestamps[0] ?? new Date().toISOString();
  const endTime = input.bucketTimestamps[input.bucketTimestamps.length - 1] ?? new Date().toISOString();
  const providerInterval = input.granularity === "hour" ? "1h" : "1d";
  const cacheResolution = input.granularity === "hour" ? "hourly" : "daily";
  const cachedPriceRows = await readOverviewPricePointsInRange({
    chainId: input.chainId,
    tokenAddresses: normalizedAddresses,
    startAt: new Date(startTime),
    endAt: new Date(endTime),
  });
  const cachedRowsByAddress = new Map<string, typeof cachedPriceRows>();

  for (const cachedPriceRow of cachedPriceRows) {
    const address = cachedPriceRow.tokenAddress.toLowerCase();
    const existingRows = cachedRowsByAddress.get(address);
    if (existingRows) {
      existingRows.push(cachedPriceRow);
      continue;
    }

    cachedRowsByAddress.set(address, [cachedPriceRow]);
  }

  const addressesNeedingRemoteLookup: string[] = [];

  for (const address of normalizedAddresses) {
    const cached = buildCachedBucketSeries({
      rows: cachedRowsByAddress.get(address) ?? [],
      bucketTimestamps: input.bucketTimestamps,
      granularity: input.granularity,
      cacheResolution,
    });

    if (!cached) {
      addressesNeedingRemoteLookup.push(address);
      continue;
    }

    input.historicalPriceLookup.set(address, cached.priceSeriesByBucket);
    input.latestHistoricalPriceLookup.set(address, cached.latestHistoricalPoint);
  }

  if (addressesNeedingRemoteLookup.length === 0) {
    return false;
  }

  const boundedAddresses = addressesNeedingRemoteLookup.slice(0, MAX_ALCHEMY_HISTORICAL_ADDRESSES_PER_REQUEST);
  const skippedAddressCount = addressesNeedingRemoteLookup.length - boundedAddresses.length;
  const historicalPriceResults: PromiseSettledResult<void>[] = [];

  for (let batchStart = 0; batchStart < boundedAddresses.length; batchStart += HISTORICAL_PRICE_BATCH_SIZE) {
    const batchAddresses = boundedAddresses.slice(batchStart, batchStart + HISTORICAL_PRICE_BATCH_SIZE);
    const batchResults = await Promise.allSettled(
      batchAddresses.map(async (address) => {
        const priceSeriesByBucket = new Map<string, number>();
        let latestHistoricalPoint: { priceUsd: number; pricedAt: string | null } | null = null;

        try {
          const historicalPrices = await getHistoricalTokenPricesByAddress(input.chainId, {
            address,
            startTime,
            endTime,
            interval: providerInterval,
          });

          await insertOverviewRawProviderRecord({
            walletAddress: input.walletAddress,
            chainId: input.chainId,
            provider: "alchemy",
            endpoint: "/prices/v1/tokens/historical",
            requestJson: {
              chainId: input.chainId,
              address,
              startTime,
              endTime,
              interval: providerInterval,
              range: input.range,
              maxAddressesPerRequest: MAX_ALCHEMY_HISTORICAL_ADDRESSES_PER_REQUEST,
              skippedAddressCount,
            },
            responseJson: { resultCount: historicalPrices.data?.length ?? 0 },
          });

          for (const pricePoint of historicalPrices.data ?? []) {
            const priceUsd = Number(pricePoint.value);
            if (!Number.isFinite(priceUsd)) {
              continue;
            }

            if (
              !latestHistoricalPoint ||
              new Date(pricePoint.timestamp).getTime() > new Date(latestHistoricalPoint.pricedAt ?? 0).getTime()
            ) {
              latestHistoricalPoint = {
                priceUsd,
                pricedAt: pricePoint.timestamp,
              };
            }

            const bucketTimestamp = toBucketTimestamp(pricePoint.timestamp, input.granularity);
            priceSeriesByBucket.set(bucketTimestamp, priceUsd);

            await upsertOverviewPricePoint({
              walletAddress: input.walletAddress,
              chainId: input.chainId,
              tokenAddress: address,
              pricedAt: new Date(pricePoint.timestamp),
              priceUsd: String(priceUsd),
              resolution: cacheResolution,
              metadataJson: {
                provider: "alchemy",
                range: input.range,
              },
            });
          }
        } catch (error) {
          throw error;
        }

        fillMissingBucketPrices(
          input.bucketTimestamps,
          priceSeriesByBucket,
          latestHistoricalPoint?.priceUsd ?? null,
        );

        if (priceSeriesByBucket.size > 0) {
          input.historicalPriceLookup.set(address, priceSeriesByBucket);
        }

        if (latestHistoricalPoint) {
          input.latestHistoricalPriceLookup.set(address, latestHistoricalPoint);
        }
      }),
    );

    historicalPriceResults.push(...batchResults);
  }

  return skippedAddressCount > 0 || historicalPriceResults.some((result) => result.status === "rejected");
}

function buildHistoricalProtocolValueLookup(input: {
  bucketTimestamps: string[];
  seriesByToken: Map<string, Map<string, number>>;
  protocolRows: OverviewResponse["protocolPositions"]["rows"];
  manualArtifacts: {
    positions: Array<{
      tokenId: string;
      positionManagerAddress: string;
      token0Address: string;
      token1Address: string;
    }>;
  } | null;
  mellowArtifacts: {
    wrappers: Array<{
      wrapperAddress: string;
      token0Address: string;
      token1Address: string;
    }>;
  } | null;
}) {
  const manualArtifactByIdentity = new Map(
    // Token IDs repeat across position managers, so both identify a position.
    (input.manualArtifacts?.positions ?? []).map((position) => [`${position.positionManagerAddress}:${position.tokenId}`, position] as const),
  );
  const mellowArtifactByWrapperAddress = new Map(
    (input.mellowArtifacts?.wrappers ?? []).map((wrapper) => [wrapper.wrapperAddress.toLowerCase(), wrapper] as const),
  );
  const pricedComponents: Array<{
    token0Address: string;
    token1Address: string;
    token0Amount: number | null;
    token1Amount: number | null;
  }> = [];
  let hasPartialHistory = false;

  for (const row of input.protocolRows) {
    if (row.family === "governance_lock") {
      hasPartialHistory = true;
      continue;
    }

    if (row.family === "manual_deposit" || row.family === "staked_lp") {
      if (!row.tokenId) {
        hasPartialHistory = true;
        continue;
      }

      const artifact = manualArtifactByIdentity.get(`${row.metadata.positionContractAddress}:${row.tokenId}`);
      if (!artifact) {
        hasPartialHistory = true;
        continue;
      }

      pricedComponents.push({
        token0Address: artifact.token0Address.toLowerCase(),
        token1Address: artifact.token1Address.toLowerCase(),
        token0Amount: row.primaryTokenAmount,
        token1Amount: row.secondaryTokenAmount,
      });
      continue;
    }

    if (row.family === "strategy_exposure") {
      const wrapperAddress = row.metadata.wrapperAddress?.toLowerCase() ?? null;
      if (!wrapperAddress) {
        hasPartialHistory = true;
        continue;
      }

      const artifact = mellowArtifactByWrapperAddress.get(wrapperAddress);
      if (!artifact) {
        hasPartialHistory = true;
        continue;
      }

      pricedComponents.push({
        token0Address: artifact.token0Address.toLowerCase(),
        token1Address: artifact.token1Address.toLowerCase(),
        token0Amount: row.primaryTokenAmount,
        token1Amount: row.secondaryTokenAmount,
      });
    }
  }

  const estimatedValues = buildHistoricalComponentValueLookup({
    bucketKeys: input.bucketTimestamps,
    seriesByToken: input.seriesByToken,
    components: pricedComponents,
  });

  return {
    estimatedDeployedValueByBucket: estimatedValues.valueByBucket,
    hasPartialHistory: hasPartialHistory || estimatedValues.hasPartialHistory,
  };
}

function buildCurrentDeployedTokenBalances(
  chainId: number,
  rows: OverviewResponse["protocolPositions"]["rows"],
) {
  const balancesByToken = new Map<string, number>();

  for (const row of rows) {
    if (row.family === "governance_lock") {
      continue;
    }

    const primaryTokenAddress = resolveAlchemyPricingAddress(
      chainId,
      row.primaryTokenAddress,
      row.primaryTokenSymbol,
      { verifiedContract: true },
    );
    const secondaryTokenAddress = resolveAlchemyPricingAddress(
      chainId,
      row.secondaryTokenAddress,
      row.secondaryTokenSymbol,
      { verifiedContract: true },
    );

    if (primaryTokenAddress && typeof row.primaryTokenAmount === "number" && row.primaryTokenAmount > 0) {
      balancesByToken.set(
        primaryTokenAddress,
        (balancesByToken.get(primaryTokenAddress) ?? 0) + row.primaryTokenAmount,
      );
    }

    if (secondaryTokenAddress && typeof row.secondaryTokenAmount === "number" && row.secondaryTokenAmount > 0) {
      balancesByToken.set(
        secondaryTokenAddress,
        (balancesByToken.get(secondaryTokenAddress) ?? 0) + row.secondaryTokenAmount,
      );
    }
  }

  return Array.from(balancesByToken.entries()).map(([tokenAddress, amount]) => ({ tokenAddress, amount }));
}

function sumCurrentDeployedTokenBalancesUsd(
  balances: Array<{ tokenAddress: string; amount: number }>,
  currentPriceLookup: Map<string, { priceUsd: number; pricedAt: string | null; confidence: "high" | "medium" }>,
) {
  let hasPricedBalance = false;
  let totalValueUsd = 0;

  for (const balance of balances) {
    if (!Number.isFinite(balance.amount) || balance.amount <= 0) {
      continue;
    }

    const priceUsd = currentPriceLookup.get(balance.tokenAddress)?.priceUsd ?? null;
    if (priceUsd === null) {
      continue;
    }

    hasPricedBalance = true;
    totalValueUsd += balance.amount * priceUsd;
  }

  return hasPricedBalance ? totalValueUsd : null;
}

/**
 * Live basic pool positions count in the cards, the distribution and the current
 * chart point. The estimated series before it leaves them out.
 */
export function splitOverviewDeployedValues(
  chainId: number,
  rows: OverviewResponse["protocolPositions"]["rows"],
  priceLookup: Parameters<typeof sumCurrentDeployedTokenBalancesUsd>[1],
) {
  const valueOf = (selected: typeof rows) =>
    sumCurrentDeployedTokenBalancesUsd(buildCurrentDeployedTokenBalances(chainId, selected), priceLookup)
    ?? sumProtocolReportedDeployedValueUsd(selected);
  const chartRows = rows.filter((row) => !row.metadata.isFullRange);
  const basicRows = rows.filter((row) => row.metadata.isFullRange);
  const basicValueUsd = basicRows.length > 0 ? valueOf(basicRows) : null;
  const chartDeployedValueUsd = valueOf(chartRows);
  const readBasicRows = basicRows.filter(
    (row) => typeof row.primaryTokenAmount === "number" && typeof row.secondaryTokenAmount === "number",
  );

  return {
    lastDayTokenBalances: buildCurrentDeployedTokenBalances(chainId, [...chartRows, ...readBasicRows]),
    liveBasicPoolAddresses: readBasicRows.flatMap((row) => row.metadata.poolAddress ?? []),
    chartRows,
    chartDeployedValueUsd,
    basicValueUsd,
    deployedValueUsd: sumNullableUsd([chartDeployedValueUsd, basicValueUsd]),
  };
}

/** A failed or missing position read must not be drawn as a drop. Locks are outside the series. */
export function isOverviewLiveReadComplete(
  block: Pick<OverviewResponse["protocolPositions"], "rows" | "coverageReasonCodes">,
  providerPartial: boolean,
) {
  const codes: readonly string[] = block.coverageReasonCodes ?? [];
  if (codes.includes("liveDiscoveryIncomplete") || codes.includes("liveStateUnavailable")) return false;
  if (block.rows.length === 0) return !providerPartial;

  return block.rows.every((row) => row.family === "governance_lock" || row.valueUsd !== null);
}

/** The current chart point is what the cards show; earlier points are history. */
export function applyOverviewLivePoint(
  points: OverviewChartPoint[],
  currentBucketTimestamp: string,
  live: { deployedValueUsd: number | null; idleValueUsd: number | null } | null,
) {
  if (!live) return points;

  return points.map((point) => point.capturedAt === currentBucketTimestamp
    ? { ...point, ...live, totalValueUsd: sumNullableUsd([live.idleValueUsd, live.deployedValueUsd]) }
    : point);
}

/** Card values from a persisted snapshot, whose series columns leave basic positions out. */
export function buildOverviewSnapshotMetrics(snapshot: {
  totalValueUsd: string | null;
  deployedValueUsd: string | null;
  idleValueUsd: string | null;
  metadataJson: unknown;
} | null | undefined) {
  const metadata = snapshot?.metadataJson as Record<string, unknown> | null | undefined;
  const basicValueUsd = asNumber(metadata?.basicValueUsd);

  return {
    netPortfolioValueUsd: sumNullableUsd([
      asNumber(snapshot?.totalValueUsd),
      asNumber(metadata?.governanceValueUsd),
      basicValueUsd,
    ]),
    deployedValueUsd: sumNullableUsd([asNumber(snapshot?.deployedValueUsd), basicValueUsd]),
    idleValueUsd: asNumber(snapshot?.idleValueUsd),
  };
}

export function revalueAnalyzedSnapshotRows(input: {
  chainId: number;
  currentBucketTimestamp: string;
  rows: Array<{
    capturedAt: Date;
    totalValueUsd: string | null;
    deployedValueUsd: string | null;
    idleValueUsd: string | null;
    metadataJson: Record<string, unknown>;
  }>;
  granularity: "hour" | "day";
  historicalPriceLookup: Map<string, Map<string, number>>;
  latestHistoricalPriceLookup: Map<string, { priceUsd: number; pricedAt: string | null }>;
  currentPriceLookup: Map<string, { priceUsd: number; pricedAt: string | null; confidence: "high" | "medium" }>;
}) {
  return input.rows.map((row) => {
    const bucketTimestamp = toBucketTimestamp(row.capturedAt.toISOString(), input.granularity);
    const metadataJson = row.metadataJson ?? {};
    const underlyingTokenBalances = Array.isArray(metadataJson.underlyingTokenBalances)
      ? metadataJson.underlyingTokenBalances as Array<Record<string, unknown>>
      : [];
    const idleTokens = Array.isArray(metadataJson.idleTokens)
      ? metadataJson.idleTokens as Array<Record<string, unknown>>
      : [];

    let deployedValueUsd: number | null = null;
    if (underlyingTokenBalances.length > 0) {
      deployedValueUsd = 0;
      for (const balance of underlyingTokenBalances) {
        const tokenAddress = resolveAlchemyPricingAddress(
          input.chainId,
          typeof balance.tokenAddress === "string" ? balance.tokenAddress : null,
          null,
          { verifiedContract: true },
        );
        const amount = asNumber(balance.amount);
        if (!tokenAddress || amount === null || amount <= 0) {
          continue;
        }

        const isCurrentBucket = bucketTimestamp === input.currentBucketTimestamp;
        const historicalPriceUsd = input.historicalPriceLookup.get(tokenAddress)?.get(bucketTimestamp) ?? null;
        const currentPriceUsd = isCurrentBucket
          ? input.currentPriceLookup.get(tokenAddress)?.priceUsd ?? null
          : null;
        const priceUsd = isCurrentBucket
          ? currentPriceUsd ?? historicalPriceUsd
          : historicalPriceUsd;
        // Without a series here, keep the value the snapshot was built with.
        deployedValueUsd += priceUsd === null ? asNumber(balance.valueUsd) ?? 0 : amount * priceUsd;
      }
    }

    let idleValueUsd: number | null = row.idleValueUsd !== null ? Number(row.idleValueUsd) : null;
    if (idleTokens.length > 0) {
      idleValueUsd = 0;
      for (const token of idleTokens) {
        const tokenAddress = resolveAlchemyPricingAddress(
          input.chainId,
          typeof token.tokenAddress === "string" ? token.tokenAddress : null,
          typeof token.symbol === "string" ? token.symbol : null,
          { verifiedContract: true },
        );
        const amount = asNumber(token.balanceFormatted);
        if (!tokenAddress || amount === null || amount <= 0) {
          continue;
        }

        const isCurrentBucket = bucketTimestamp === input.currentBucketTimestamp;
        const historicalPriceUsd = input.historicalPriceLookup.get(tokenAddress)?.get(bucketTimestamp) ?? null;
        const currentPriceUsd = isCurrentBucket
          ? input.currentPriceLookup.get(tokenAddress)?.priceUsd ?? null
          : null;
        const priceUsd = isCurrentBucket
          ? currentPriceUsd ?? historicalPriceUsd
          : historicalPriceUsd;
        // Without a series here, keep the value the snapshot was built with.
        idleValueUsd += priceUsd === null ? asNumber(token.valueUsd) ?? 0 : amount * priceUsd;
      }
    }

    const totalValueUsd =
      deployedValueUsd === null && idleValueUsd === null
        ? row.totalValueUsd
        : String((deployedValueUsd ?? 0) + (idleValueUsd ?? 0));

    return {
      ...row,
      totalValueUsd,
      deployedValueUsd: deployedValueUsd === null ? row.deployedValueUsd : String(deployedValueUsd),
      idleValueUsd: idleValueUsd === null ? row.idleValueUsd : String(idleValueUsd),
    };
  });
}

function calculatePercentChange(currentValue: number | null, previousValue: number | null) {
  if (currentValue === null || previousValue === null || previousValue === 0) {
    return null;
  }

  return (currentValue - previousValue) / previousValue;
}

function normalizeTokenMetadata(value: string | null) {
  return value?.trim().toLowerCase() ?? "";
}

function hasTokenMetadata(symbol: string | null, name: string | null, decimals: number | null) {
  return Boolean(symbol && name && decimals !== null);
}

function hasTokenLogo(token: WalletTokenRecord) {
  return Boolean(
    asString(token.logo) ?? asString(token.logo_url) ?? asString(token.thumbnail),
  );
}

function sanitizeWalletTokenForPersistence(token: WalletTokenRecord) {
  return {
    tokenAddress: asString(token.token_address)?.toLowerCase() ?? null,
    symbol: asString(token.symbol),
    name: asString(token.name),
    balanceRaw: asString(token.balance),
    balanceFormatted: asString(token.balance_formatted),
    decimals: asNumber(token.decimals),
    nativeToken: asBoolean(token.native_token),
    hasLogo: hasTokenLogo(token),
  };
}

function sumNullableUsd(values: Array<number | null>) {
  const pricedValues = values.filter((value): value is number => value !== null);
  if (pricedValues.length === 0) {
    return null;
  }

  return pricedValues.reduce((sum, value) => sum + value, 0);
}

function sumRewardEventValueUsd(values: Array<{ amountUsd: string | number | null }>) {
  return values.reduce((sum, row) => sum + (asNumber(row.amountUsd) ?? 0), 0);
}

type OverviewAnalyzedRewardTotalRow = {
  usdValueAtClaim?: number | string | null;
  rewardType?: string | null;
  sourceSurface?: string | null;
  owner?: {
    status?: string | null;
  } | null;
};

function isOverviewPositionReward(row: OverviewAnalyzedRewardTotalRow) {
  const ownerStatus = row.owner?.status ?? row.sourceSurface ?? null;
  if (ownerStatus !== "manual_deposit" && ownerStatus !== "strategy") {
    return false;
  }
  return !(row.rewardType ?? "").includes("fee");
}

export function sumAnalyzedOverviewRewardTotals(rows: OverviewAnalyzedRewardTotalRow[] | null) {
  const normalizedRows = rows ?? [];
  if (normalizedRows.length === 0) {
    return null;
  }

  return normalizedRows
    .filter(isOverviewPositionReward)
    .reduce((sum, row) => sum + (asNumber(row.usdValueAtClaim) ?? 0), 0);
}

// Same rewards as the lifetime total, limited to the selected range. Null when none were analyzed.
export function buildOverviewRangeRewards(input: {
  rows: Array<OverviewAnalyzedRewardTotalRow & { occurredAt?: string | null }> | null;
  startAt: Date;
  endAt: Date;
}) {
  const rows = input.rows ?? [];
  if (rows.length === 0) {
    return null;
  }

  const rewardRows = rows.filter(isOverviewPositionReward).flatMap((row) => {
    const occurredAt = row.occurredAt ? new Date(row.occurredAt) : null;
    if (!occurredAt || !(occurredAt >= input.startAt && occurredAt <= input.endAt)) {
      return [];
    }
    return [{ occurredAt, amountUsd: row.usdValueAtClaim ?? null }];
  });

  return {
    rewardRows,
    totalUsd: rewardRows.reduce((sum, row) => sum + (asNumber(row.amountUsd) ?? 0), 0),
  };
}

function applyOverviewRangeRewards(
  points: OverviewChartPoint[],
  rangeRewards: ReturnType<typeof buildOverviewRangeRewards>,
  granularity: "hour" | "day",
) {
  if (!rangeRewards) {
    return points;
  }

  const valuesByBucket = buildRewardValueLookup({ granularity, rewardRows: rangeRewards.rewardRows });
  return points.map((point) => ({ ...point, rewardValueUsd: valuesByBucket.get(point.capturedAt) ?? 0 }));
}

async function readOverviewAnalyzedRewardRows(input: {
  walletAddress: string;
  chainId: number;
}) {
  return readEngineV2SurfaceRows<OverviewAnalyzedRewardTotalRow & { occurredAt?: string | null }>({
    chainId: input.chainId,
    walletAddress: input.walletAddress,
    surface: "rewards",
  });
}

function toOverviewCoverageStatus(
  status: OverviewResponse["protocolPositions"]["coverageStatus"],
): OverviewResponse["distribution"]["slices"][number]["coverageStatus"] {
  if (status === "full") {
    return "recent";
  }

  return status;
}

function toRequiredOverviewCoverageStatus(
  status: OverviewResponse["protocolPositions"]["coverageStatus"],
): OverviewResponse["coverage"]["status"] {
  if (status === "full") {
    return "recent";
  }

  if (status === "partial") {
    return "partial";
  }

  return "unknown";
}

function buildHiddenAssetReasonCodes(rows: TrustHydratedAssetRow[]): OverviewTrustCoverageReasonCode[] {
  const reasonCodes: OverviewTrustCoverageReasonCode[] = [];

  if (rows.length > 0) {
    reasonCodes.push("hiddenAssetsPresent");
  }

  if (rows.some((row) => row.assetRow.trustStatus === "possible_spam" || row.assetRow.trustStatus === "blocked")) {
    reasonCodes.push("excludedSuspiciousAssets");
  }

  if (rows.some((row) => row.assetRow.trustStatus === "low_confidence")) {
    reasonCodes.push("lowConfidenceAssetsHidden");
  }

  if (rows.some((row) => row.trustInput.isDustValue)) {
    reasonCodes.push("dustAssetsHidden");
  }

  return Array.from(new Set(reasonCodes));
}

function buildExclusionSummary(
  hiddenRows: TrustHydratedAssetRow[],
  visibleRows: TrustHydratedAssetRow[],
): OverviewExclusionSummary | null {
  const visibleUnpricedRows = visibleRows.filter((row) => row.assetRow.valueUsd === null);
  const excludedAssetCount = hiddenRows.length + visibleUnpricedRows.length;

  if (excludedAssetCount === 0) {
    return null;
  }

  const reasonCodes: OverviewTrustCoverageReasonCode[] = [
    ...buildHiddenAssetReasonCodes(hiddenRows),
    ...(visibleUnpricedRows.length > 0 ? (["visibleUnpricedAssets", "valuationPartial"] as const) : []),
  ];

  return {
    excludedAssetCount,
    excludedValueUsd: sumNullableUsd(hiddenRows.map((row) => row.assetRow.valueUsd)),
    reasonCodes: Array.from(new Set(reasonCodes)),
    includesUnpricedVisibleAssets: visibleUnpricedRows.length > 0,
  };
}

function buildCoverageReasonCodes(
  rows: TrustHydratedAssetRow[],
  input: {
    providerPartial: boolean;
    chartPartial: boolean;
    hasRecentActivity: boolean;
  },
): OverviewCoverageReasonCode[] {
  const hiddenRows = rows.filter((row) => row.assetRow.isHiddenByDefault);
  const visibleRows = rows.filter((row) => !row.assetRow.isHiddenByDefault);
  const visibleUnpricedRows = visibleRows.filter((row) => row.assetRow.valueUsd === null);
  const reasonCodes: OverviewCoverageReasonCode[] = ["analysisPending"];

  if (input.providerPartial) {
    reasonCodes.push("providerPartial");
  }

  if (!input.hasRecentActivity) {
    reasonCodes.push("noRecentActivity");
  }

  if (rows.some((row) => row.assetRow.priceUsd === null) || input.chartPartial) {
    reasonCodes.push("missingPrices");
  }

  if (visibleUnpricedRows.length > 0) {
    reasonCodes.push("visibleUnpricedAssets", "valuationPartial");
  }

  if (hiddenRows.length > 0) {
    reasonCodes.push(...buildHiddenAssetReasonCodes(hiddenRows));
  }

  if (rows.some((row) => !row.trustInput.hasMetadata || !row.trustInput.hasLogo)) {
    reasonCodes.push("metadataIncomplete");
  }

  return Array.from(new Set(reasonCodes));
}

function buildProviderPartialReasonCodes(
  existingReasonCodes: OverviewCoverageReasonCode[] | null | undefined,
): OverviewCoverageReasonCode[] {
  return Array.from(new Set([...(existingReasonCodes ?? []), "analysisPending", "providerPartial"]));
}

function isProviderRequestFailed(error: unknown) {
  return error instanceof Error && error.message.startsWith("PROVIDER_REQUEST_FAILED");
}

async function getRecentOverviewChartFallback(input: OverviewRequest): Promise<OverviewResponse> {
  const [response, latestSnapshot] = await Promise.all([
    getRecentOverviewShell(input),
    getLatestOverviewPortfolioSnapshot(input),
  ]);
  const seriesIdleValueUsd = asNumber(latestSnapshot?.idleValueUsd);
  const seriesDeployedValueUsd = asNumber(latestSnapshot?.deployedValueUsd);
  const now = new Date();
  const bucketConfig = getRecentOverviewBucketConfig(input.range);
  const chartHistoryStartAt = input.range === "full_history"
    ? await readOverviewChartHistoryStartAt({
        walletAddress: input.walletAddress,
        chainId: input.chainId,
      })
    : null;
  const bucketTimestamps = buildBucketTimestamps(input.range, now, chartHistoryStartAt);
  const rangeStartAt = new Date(bucketTimestamps[0] ?? now.toISOString());
  const [historicalSnapshotRows, analyzedSnapshotRows, realizedRewardRows] = await Promise.all([
    readOverviewPortfolioSnapshots({
      walletAddress: input.walletAddress,
      chainId: input.chainId,
      startAt: rangeStartAt,
      endAt: now,
    }),
    canUseAnalyzedOverviewActivity(response.analysis) && bucketConfig.granularity === "day"
      ? readOverviewAnalyzedPortfolioSnapshots({
          walletAddress: input.walletAddress,
          chainId: input.chainId,
          startAt: rangeStartAt,
          endAt: now,
        })
      : Promise.resolve([]),
    readOverviewRealizedRewardEvents({
      walletAddress: input.walletAddress,
      chainId: input.chainId,
      startAt: rangeStartAt,
      endAt: now,
    }),
  ]);
  const coverageReasonCodes = buildProviderPartialReasonCodes(response.coverage.reasonCodes);
  const rewardValuesByBucket = buildRewardValueLookup({
    granularity: bucketConfig.granularity,
    rewardRows: realizedRewardRows,
  });
  const analyzedRewardRows = canUseAnalyzedOverviewActivity(response.analysis)
    ? await readOverviewAnalyzedRewardRows({
        walletAddress: input.walletAddress,
        chainId: input.chainId,
      })
    : null;
  const analyzedAccumulatedRewardsUsd = sumAnalyzedOverviewRewardTotals(analyzedRewardRows);
  const rangeRewards = buildOverviewRangeRewards({ rows: analyzedRewardRows, startAt: rangeStartAt, endAt: now });
  const estimatedRealizedRewardsUsd = analyzedAccumulatedRewardsUsd ?? sumRewardEventValueUsd(realizedRewardRows);
  const snapshotValuesByBucket = buildSnapshotValueLookup({
    range: input.range,
    granularity: bucketConfig.granularity,
    snapshotRows: [...historicalSnapshotRows, ...analyzedSnapshotRows],
    currentPoint: {
      capturedAt: now,
      // Series total (idle + deployed): net portfolio value also holds governance locks.
      totalValueUsd: sumNullableUsd([seriesIdleValueUsd, seriesDeployedValueUsd]),
      deployedValueUsd: seriesDeployedValueUsd,
      idleValueUsd: seriesIdleValueUsd,
      rewardValueUsd: rewardValuesByBucket.get(toBucketTimestamp(now.toISOString(), bucketConfig.granularity)) ?? null,
    },
  });
  const snapshotChartPoints: OverviewChartPoint[] = bucketTimestamps.map((bucketTimestamp) => {
    const snapshot = snapshotValuesByBucket.get(bucketTimestamp);

    return {
      capturedAt: bucketTimestamp,
      totalValueUsd: snapshot?.totalValueUsd ?? null,
      deployedValueUsd: snapshot?.deployedValueUsd ?? null,
      idleValueUsd: snapshot?.idleValueUsd ?? null,
      rewardValueUsd:
        (() => {
          const derivedRewardValueUsd = rewardValuesByBucket.get(bucketTimestamp) ?? null;
          if (derivedRewardValueUsd !== null && derivedRewardValueUsd > 0) {
            return derivedRewardValueUsd;
          }

          return snapshot?.rewardValueUsd ?? null;
        })(),
    };
  });
  const chartPoints = applyOverviewRangeRewards(snapshotChartPoints, rangeRewards, bucketConfig.granularity);
  const hasRewardMarkers = chartPoints.some((point) => (point.rewardValueUsd ?? 0) > 0);
  const hasChartValues = chartPoints.some((point) =>
    point.totalValueUsd !== null || point.deployedValueUsd !== null || point.idleValueUsd !== null,
  );
  const distributionSlices: OverviewResponse["distribution"]["slices"] = [];

  if (response.metrics.idleValueUsd && response.metrics.idleValueUsd > 0) {
    distributionSlices.push({
      dimension: "idle",
      label: "Idle assets",
      valueUsd: response.metrics.idleValueUsd,
      coverageStatus: "partial",
      composition: null,
    });
  }

  if (response.metrics.deployedValueUsd && response.metrics.deployedValueUsd > 0) {
    distributionSlices.push({
      dimension: "strategy",
      label: "Deployed positions",
      valueUsd: response.metrics.deployedValueUsd,
      coverageStatus: "partial",
      composition: null,
    });
  }

  response.coverage = {
    ...response.coverage,
    status: "partial",
    confidence: "medium",
    reasonCodes: coverageReasonCodes,
  };
  response.summary = {
    ...response.summary,
    coverageStatus: "partial",
    coverageReasonCodes,
    lastRefreshedAt: response.summary.lastRefreshedAt,
  };
  response.metrics = {
    ...response.metrics,
    coverageStatus: "partial",
    coverageReasonCodes,
    estimatedRealizedRewardsUsd,
  };
  response.chart = {
    ...response.chart,
    source: analyzedSnapshotRows.length > 0 ? "analyzed_history" : "partial_fallback",
    coverageStatus: "partial",
    coverageReasonCodes,
    range: input.range,
    hasRewardMarkers,
    rangeRewardsUsd: rangeRewards?.totalUsd ?? null,
    points: hasChartValues ? chartPoints : [],
    events: [],
  };
  response.distribution = {
    ...response.distribution,
    source: "partial_fallback",
    coverageStatus: "partial",
    coverageReasonCodes,
    slices: distributionSlices,
  };

  return response;
}

async function getRecentOverviewCurrentStateFallback(input: OverviewRequest): Promise<OverviewResponse> {
  const response = await getRecentOverviewShell(input);
  const coverageReasonCodes = buildProviderPartialReasonCodes(response.coverage.reasonCodes);

  response.coverage = {
    ...response.coverage,
    status: "partial",
    confidence: "medium",
    reasonCodes: coverageReasonCodes,
  };
  response.summary = {
    ...response.summary,
    coverageStatus: "partial",
    coverageReasonCodes,
    lastRefreshedAt: response.summary.lastRefreshedAt,
  };
  response.metrics = {
    ...response.metrics,
    coverageStatus: "partial",
    coverageReasonCodes,
    exclusions: null,
  };
  response.assets = {
    ...response.assets,
    source: "partial_fallback",
    coverageStatus: "partial",
    coverageReasonCodes,
    rows: [],
    hiddenSummary: null,
    defaultVisibleCount: 0,
  };

  return response;
}

function isAeroToken(chainId: number, address: string | null) {
  return lookupProtocolContract(chainId, address)?.role === "aero_token";
}

export function resolveAlchemyPricingAddress(
  chainId: number,
  tokenAddress: string | null,
  symbol: string | null,
  options?: {
    name?: string | null;
    nativeToken?: boolean;
    verifiedContract?: boolean;
  },
) {
  const normalizedAddress = tokenAddress?.toLowerCase() ?? null;
  const normalizedSymbol = normalizeTokenMetadata(symbol);
  const normalizedName = normalizeTokenMetadata(options?.name ?? null);
  const nativeToken = options?.nativeToken === true;
  const trustedToken = nativeToken || options?.verifiedContract === true;

  // Each AERO generation is priced by its own token (FR-009), never through the symbol fallback.
  if (isAeroToken(chainId, normalizedAddress)) {
    return normalizedAddress;
  }

  if (chainId === 8453) {
    if (
      nativeToken ||
      normalizedAddress === NATIVE_ETH_SENTINEL ||
      normalizedAddress === BASE_WETH_ADDRESS ||
      (trustedToken && (
        normalizedSymbol === "weth" ||
        (normalizedSymbol === "eth" && normalizedName === "ether") ||
        normalizedName === "wrapped ether"
      ))
    ) {
      return BASE_WETH_ADDRESS;
    }

    if (
      normalizedAddress === BASE_CBBTC_ADDRESS ||
      (trustedToken && (
        normalizedSymbol === "cbbtc" ||
        normalizedName === "coinbase wrapped btc" ||
        normalizedName === "coinbase wrapped bitcoin"
      ))
    ) {
      return BASE_CBBTC_ADDRESS;
    }

    if (
      normalizedAddress === BASE_AERO_ADDRESS ||
      (trustedToken && (
        normalizedSymbol === "aero" ||
        normalizedName === "aerodrome" ||
        normalizedName === "aerodrome finance"
      ))
    ) {
      return BASE_AERO_ADDRESS;
    }
  }

  return normalizedAddress;
}

export function isPriorityPricingAsset(pricingAddress: string | null) {
  return pricingAddress === BASE_WETH_ADDRESS ||
    pricingAddress === BASE_USDC_ADDRESS ||
    pricingAddress === BASE_CBBTC_ADDRESS ||
    isAeroToken(SUPPORTED_CHAIN_ID, pricingAddress);
}

function getHistoricalBaselinePrice(
  priceSeries: Map<string, number> | undefined,
  fallbackBucketTimestamp: string | null,
) {
  if (!priceSeries || !fallbackBucketTimestamp) {
    return null;
  }

  return priceSeries.get(fallbackBucketTimestamp) ?? null;
}

export async function getRecentOverview(input: OverviewRequest): Promise<OverviewResponse> {
  const response = createEmptyRecentOverviewResponse(input);
  const now = new Date();
  const bucketConfig = getRecentOverviewBucketConfig(input.range);
  const chartHistoryStartAt = input.range === "full_history"
    ? await readOverviewChartHistoryStartAt({
        walletAddress: input.walletAddress,
        chainId: input.chainId,
      })
    : null;
  const bucketTimestamps = buildBucketTimestamps(input.range, now, chartHistoryStartAt);
  const rangeStartAt = new Date(bucketTimestamps[0] ?? now.toISOString());
  const [tokensResult, latestRun, freshness, protocolMetadata, realizedRewardRows] = await Promise.all([
    getAlchemyWalletTokens(input.walletAddress, input.chainId).then(
      (value) => ({ status: "fulfilled" as const, value }),
      (error) => ({ status: "rejected" as const, reason: sanitizeProviderError(error) }),
    ),
    getLatestAnalysisRunWithLastSuccess(input.walletAddress, input.chainId),
    readOverviewFreshness(input),
    readKnownProtocolContracts({ chainId: input.chainId }),
    readOverviewRealizedRewardEvents({
      walletAddress: input.walletAddress,
      chainId: input.chainId,
      startAt: rangeStartAt,
      endAt: now,
    }),
  ]);

  if (tokensResult.status === "rejected") {
    throw new Error("PROVIDER_REQUEST_FAILED");
  }
  response.analysis = createOverviewAnalysisState({ latestRun, freshness });

  const analyzedActivityRows = canUseAnalyzedOverviewActivity(response.analysis)
    ? await readRecentOverviewAnalyzedActivity(
        buildOverviewAnalyzedActivityReadInput({
          surface: "chart",
          walletAddress: input.walletAddress,
          chainId: input.chainId,
          range: input.range,
          startAt: rangeStartAt,
          endAt: now,
        }),
      )
    : [];
  const engineV2ActivityRows = canUseAnalyzedOverviewActivity(response.analysis)
    ? await readEngineV2SurfaceRows<OverviewEngineV2ActivityChartRow>({
        chainId: input.chainId,
        walletAddress: input.walletAddress,
        surface: "activity",
      })
    : null;
  const engineV2ChartEvents = engineV2ActivityRows
    ? buildOverviewEngineV2ChartEvents({
        range: input.range,
        rows: engineV2ActivityRows,
        startAt: rangeStartAt,
        endAt: now,
      })
    : [];
  const claimRewardPricingAddresses = Array.from(
    new Set(
      analyzedActivityRows.flatMap((row) => {
        if (row.classification !== "claim") {
          return [];
        }

        return row.movements.flatMap((movement) => {
          if (!movement.directionIn) {
            return [];
          }

          const pricingAddress = normalizeOverviewRewardPricingAddress({
            chainId: input.chainId,
            tokenAddress: movement.tokenAddress,
            metadataJson: movement.metadataJson,
          });
          return pricingAddress ? [pricingAddress] : [];
        });
      }),
    ),
  );

  const tokens = tokensResult.value.result ?? [];
  const analyzedRewardRows = canUseAnalyzedOverviewActivity(response.analysis)
    ? await readOverviewAnalyzedRewardRows({
        walletAddress: input.walletAddress,
        chainId: input.chainId,
      })
    : null;
  const analyzedAccumulatedRewardsUsd = sumAnalyzedOverviewRewardTotals(analyzedRewardRows);
  const rangeRewards = buildOverviewRangeRewards({ rows: analyzedRewardRows, startAt: rangeStartAt, endAt: now });
  const estimatedRealizedRewardsUsd = analyzedAccumulatedRewardsUsd ?? sumRewardEventValueUsd(realizedRewardRows);

  const tokenPricingContexts = tokens.map((token) => {
    const tokenAddress = asString(token.token_address)?.toLowerCase() ?? null;
    const symbol = asString(token.symbol) ?? "UNKNOWN";
    const name = asString(token.name);
    const pricingAddress = resolveAlchemyPricingAddress(input.chainId, tokenAddress, symbol, {
      name,
      nativeToken: asBoolean(token.native_token),
    });

    return {
      token,
      tokenAddress,
      symbol,
      name,
      pricingAddress,
      isPriorityPricingAsset: isPriorityPricingAsset(pricingAddress),
    };
  });

  await insertOverviewRawProviderRecord({
    walletAddress: input.walletAddress,
    chainId: input.chainId,
    provider: "alchemy",
    endpoint: "/rpc/wallet-tokens",
    requestJson: { walletAddress: input.walletAddress, chainId: input.chainId },
    responseJson: {
      resultCount: tokens.length,
      tokens: tokens.map((token) => sanitizeWalletTokenForPersistence(token as WalletTokenRecord)),
    },
  });

  const uniqueTokenAddresses = Array.from(
    new Map(
      [
        ...tokenPricingContexts,
        ...claimRewardPricingAddresses.map((pricingAddress) => ({
          pricingAddress,
          isPriorityPricingAsset: isPriorityPricingAsset(pricingAddress),
        })),
      ]
        .sort((left, right) => Number(right.isPriorityPricingAsset) - Number(left.isPriorityPricingAsset))
        .filter((context) => Boolean(context.pricingAddress))
        .map((context) => [context.pricingAddress as string, context]),
    ).keys(),
  );

  const priceLookup = new Map<string, { priceUsd: number; pricedAt: string | null; confidence: "high" | "medium" }>();
  const historicalPriceLookup = new Map<string, Map<string, number>>();
  const latestHistoricalPriceLookup = new Map<string, { priceUsd: number; pricedAt: string | null }>();
  let priceFetchFailed = false;
  let historicalPriceFetchFailed = false;
  priceFetchFailed = await hydrateCurrentPriceLookup({
    walletAddress: input.walletAddress,
    chainId: input.chainId,
    addresses: uniqueTokenAddresses,
    now,
    priceLookup,
  });

  const historicalSnapshotRowsPromise = readOverviewPortfolioSnapshots({
    walletAddress: input.walletAddress,
    chainId: input.chainId,
    startAt: rangeStartAt,
    endAt: now,
  });

  historicalPriceFetchFailed = await hydrateHistoricalPriceLookup({
    walletAddress: input.walletAddress,
    chainId: input.chainId,
    range: input.range,
    bucketTimestamps,
    granularity: bucketConfig.granularity,
    addresses: uniqueTokenAddresses,
    historicalPriceLookup,
    latestHistoricalPriceLookup,
    currentPriceLookup: priceLookup,
  });

  const hydratedAssetRows = tokenPricingContexts.map((context) => {
    const decimals = asNumber(context.token.decimals);
    const balanceRaw = asString(context.token.balance);
    const balance = asString(context.token.balance_formatted) ?? formatBalance(balanceRaw, decimals);
    const pricingAddress = context.pricingAddress;
    const priceEntry = pricingAddress ? priceLookup.get(pricingAddress) : null;
    const historicalFallbackPriceEntry = pricingAddress ? latestHistoricalPriceLookup.get(pricingAddress) : null;
    const historicalSeries = pricingAddress ? historicalPriceLookup.get(pricingAddress) : undefined;
    const resolvedPriceEntry =
      priceEntry ??
      (historicalFallbackPriceEntry
        ? {
            priceUsd: historicalFallbackPriceEntry.priceUsd,
            pricedAt: historicalFallbackPriceEntry.pricedAt,
            confidence: "medium" as const,
          }
        : null);
    const priceUsd = resolvedPriceEntry?.priceUsd ?? null;
    const valueUsd = priceUsd !== null ? Number.parseFloat(balance) * priceUsd : null;
    const movement24hBaseline = getHistoricalBaselinePrice(
      historicalSeries,
      bucketTimestamps[Math.max(0, bucketTimestamps.length - 2)] ?? null,
    );
    const movement7dBaseline = getHistoricalBaselinePrice(historicalSeries, bucketTimestamps[0] ?? null);
    const knownProtocolMatch = resolveKnownProtocolAssetMatch(
      input.chainId,
      context.tokenAddress,
      protocolMetadata,
    );
    const trustInput: AssetTrustClassifierInput = {
      walletAddress: input.walletAddress.toLowerCase(),
      chainId: input.chainId,
      tokenAddress: context.tokenAddress,
      symbol: context.symbol,
      name: context.name,
      balanceRaw: balanceRaw ?? "0",
      balanceFormatted: balance,
      valueUsd,
      hasReliableAlchemyPrice: resolvedPriceEntry !== null,
      hasLogo: hasTokenLogo(context.token),
      hasMetadata: hasTokenMetadata(context.symbol, context.name, decimals),
      isKnownProtocolAsset: knownProtocolMatch !== null,
      isNativeAsset: asBoolean(context.token.native_token),
      isDustValue: valueUsd !== null ? valueUsd < DUST_VALUE_THRESHOLD_USD : Number.parseFloat(balance) === 0,
      classifierVersion: ASSET_TRUST_CLASSIFIER_VERSION,
    };
    const trustClassification = classifyWalletAssetTrust(trustInput, {
      knownProtocolReasonCode: knownProtocolMatch?.reasonCode ?? null,
    });

    return {
      assetRow: {
        tokenAddress: context.tokenAddress,
        chainId: input.chainId,
        symbol: context.symbol,
        name: context.name,
        balance,
        priceUsd,
        valueUsd,
        movement24hPct: calculatePercentChange(priceUsd, movement24hBaseline),
        movement7dPct: calculatePercentChange(priceUsd, movement7dBaseline),
        classification: "idle" as const,
        priceConfidence: resolvedPriceEntry?.confidence ?? null,
        trustStatus: trustClassification.trustStatus,
        trustReasonCodes: trustClassification.trustReasonCodes,
        isHiddenByDefault: trustClassification.isHiddenByDefault,
        classifierVersion: trustClassification.classifierVersion,
      },
      trustInput,
    };
  });

  const assetRows = hydratedAssetRows.map((row) => row.assetRow);
  const hiddenAssetRows = hydratedAssetRows.filter((row) => row.assetRow.isHiddenByDefault);
  const visibleAssetRows = hydratedAssetRows.filter((row) => !row.assetRow.isHiddenByDefault);
  const visibleIdleTokens = visibleAssetRows.flatMap((row) => {
    const tokenAddress = row.assetRow.tokenAddress;
    if (typeof tokenAddress !== "string" || tokenAddress.length === 0) {
      return [];
    }

    return [{
      tokenAddress,
      symbol: row.assetRow.symbol,
      name: row.assetRow.name,
      balanceFormatted: Number.parseFloat(row.assetRow.balance),
      currentPriceUsd: row.assetRow.priceUsd,
      decimals: asNumber(
        tokenPricingContexts.find((context) => context.tokenAddress === tokenAddress)?.token.decimals,
      ),
      possibleSpam: null,
      verifiedContract: null,
      isNativeAsset: row.trustInput.isNativeAsset,
    }];
  });
  const historicalSnapshotRows = await historicalSnapshotRowsPromise;
  const pricedVisibleAssetRows = visibleAssetRows.filter((row) => row.assetRow.valueUsd !== null);
  const idleValueUsd = sumNullableUsd(pricedVisibleAssetRows.map((row) => row.assetRow.valueUsd));
  const hiddenAssetReasonCodes = buildHiddenAssetReasonCodes(hiddenAssetRows);
  const exclusionSummary = buildExclusionSummary(hiddenAssetRows, visibleAssetRows);
  const protocolPositions = await detectProtocolPositions({
    walletAddress: input.walletAddress,
    chainId: input.chainId,
    now,
  });
  if (protocolPositions.artifacts.manualCurrentState) {
    await insertOverviewRawProviderRecord({
      walletAddress: input.walletAddress,
      chainId: input.chainId,
      provider: "alchemy",
      endpoint: "/rpc/aerodrome/manual-positions",
      requestJson: {
        walletAddress: input.walletAddress,
        chainId: input.chainId,
      },
      responseJson: protocolPositions.artifacts.manualCurrentState,
    });
  }
  if (protocolPositions.artifacts.mellowCurrentState) {
    await insertOverviewRawProviderRecord({
      walletAddress: input.walletAddress,
      chainId: input.chainId,
      provider: "alchemy",
      endpoint: "/rpc/mellow/strategy-wrappers",
      requestJson: {
        walletAddress: input.walletAddress,
        chainId: input.chainId,
      },
      responseJson: protocolPositions.artifacts.mellowCurrentState,
    });
  }
  const manualDepositsValueUsd = sumNullableUsd(
    protocolPositions.block.rows
      .filter((row) => row.family === "manual_deposit")
      .map((row) => row.valueUsd),
  );
  const automatedStrategiesValueUsd = sumNullableUsd(
    protocolPositions.block.rows
      .filter((row) => row.family === "strategy_exposure")
      .map((row) => row.valueUsd),
  );
  const governanceValueUsd = sumNullableUsd(
    protocolPositions.block.rows
      .filter((row) => row.family === "governance_lock")
      .map((row) => row.valueUsd),
  );
  const residualAttributedValueUsd = sumNullableUsd(
    protocolPositions.block.rows
      .filter((row) => row.family === "staked_lp")
      .map((row) => row.valueUsd),
  );
  const protocolPriceAddresses = Array.from(
    new Set(
      [
        ...(protocolPositions.artifacts.manualCurrentState?.priceAddresses ?? []),
        ...(protocolPositions.artifacts.mellowCurrentState?.priceAddresses ?? []),
      ].map((address) => address.toLowerCase()),
    ),
  );
  const missingCurrentProtocolPriceAddresses = protocolPriceAddresses.filter(
    (address) => !priceLookup.has(address),
  );

  if (missingCurrentProtocolPriceAddresses.length > 0) {
    priceFetchFailed =
      (await hydrateCurrentPriceLookup({
        walletAddress: input.walletAddress,
        chainId: input.chainId,
        addresses: missingCurrentProtocolPriceAddresses,
        now,
        priceLookup,
      })) || priceFetchFailed;
  }

  // Basic pool prices go into a copy, so they never change what the chart reads.
  const cardPriceLookup = new Map(priceLookup);
  const missingBasicPriceAddresses = buildCurrentDeployedTokenBalances(
    input.chainId,
    protocolPositions.block.rows.filter((row) => row.metadata.isFullRange),
  )
    .map((balance) => balance.tokenAddress)
    .filter((address) => !cardPriceLookup.has(address));
  if (missingBasicPriceAddresses.length > 0) {
    priceFetchFailed =
      (await hydrateCurrentPriceLookup({
        walletAddress: input.walletAddress,
        chainId: input.chainId,
        addresses: missingBasicPriceAddresses,
        now,
        priceLookup: cardPriceLookup,
      })) || priceFetchFailed;
  }

  const {
    chartRows,
    lastDayTokenBalances,
    liveBasicPoolAddresses,
    chartDeployedValueUsd,
    basicValueUsd,
    deployedValueUsd,
  } = splitOverviewDeployedValues(input.chainId, protocolPositions.block.rows, cardPriceLookup);
  // Chart and snapshot series total: idle + deployed, without governance locks.
  const totalValueUsd = sumNullableUsd([idleValueUsd, chartDeployedValueUsd]);

  historicalPriceFetchFailed =
    (await hydrateHistoricalPriceLookup({
      walletAddress: input.walletAddress,
      chainId: input.chainId,
      range: input.range,
      bucketTimestamps,
      granularity: bucketConfig.granularity,
      addresses: protocolPriceAddresses,
      historicalPriceLookup,
      latestHistoricalPriceLookup,
      currentPriceLookup: priceLookup,
    })) || historicalPriceFetchFailed;

  const historicalProtocolValues = buildHistoricalProtocolValueLookup({
    bucketTimestamps,
    seriesByToken: historicalPriceLookup,
    protocolRows: chartRows,
    manualArtifacts: protocolPositions.artifacts.manualCurrentState,
    mellowArtifacts: protocolPositions.artifacts.mellowCurrentState,
  });

  const analyzedSnapshotRowsRaw = canUseAnalyzedOverviewActivity(response.analysis) && bucketConfig.granularity === "day"
    ? await readOverviewAnalyzedPortfolioSnapshots({
      walletAddress: input.walletAddress,
      chainId: input.chainId,
      startAt: rangeStartAt,
      endAt: now,
      currentIdleTokens: visibleIdleTokens,
      currentDeployedTokenBalances: lastDayTokenBalances,
      liveBasicPoolAddresses,
    })
    : [];
  const analyzedSnapshotRows = revalueAnalyzedSnapshotRows({
    chainId: input.chainId,
    currentBucketTimestamp: toBucketTimestamp(now.toISOString(), bucketConfig.granularity),
    rows: analyzedSnapshotRowsRaw,
    granularity: bucketConfig.granularity,
    historicalPriceLookup,
    latestHistoricalPriceLookup,
    // Same current prices as the cards, so the last day matches them.
    currentPriceLookup: cardPriceLookup,
  });

  const snapshotValuesByBucket = buildSnapshotValueLookup({
    range: input.range,
    granularity: bucketConfig.granularity,
    snapshotRows: [...historicalSnapshotRows, ...analyzedSnapshotRows],
    currentPoint: {
      capturedAt: now,
      totalValueUsd,
      deployedValueUsd: chartDeployedValueUsd,
      idleValueUsd,
      rewardValueUsd: null,
    },
  });
  const rewardValuesByBucket = buildRewardValueLookup({
    granularity: bucketConfig.granularity,
    rewardRows: realizedRewardRows,
  });
  const rewardValueByTxHash = new Map(
    realizedRewardRows
      .filter((row) => (asNumber(row.amountUsd) ?? 0) > 0)
      .map((row) => [row.txHash.toLowerCase(), asNumber(row.amountUsd) ?? 0] as const),
  );
  const rewardPriceRows = claimRewardPricingAddresses.length > 0
    ? await readOverviewPricePointsInRange({
        chainId: input.chainId,
        tokenAddresses: claimRewardPricingAddresses,
        startAt: rangeStartAt,
        endAt: now,
      })
    : [];
  const rewardPriceState = buildOverviewRewardPriceState({
    granularity: bucketConfig.granularity,
    tokenAddresses: claimRewardPricingAddresses,
    currentPriceLookup: priceLookup,
    priceRows: rewardPriceRows,
  });

  const chartSeries = buildChartPoints(
    bucketTimestamps,
    historicalPriceLookup,
    visibleAssetRows
      .filter(
        (row) => Number.isFinite(Number.parseFloat(row.assetRow.balance)),
      )
      .map((row) => ({
        tokenAddress: resolveAlchemyPricingAddress(
          input.chainId,
          row.assetRow.tokenAddress,
          row.assetRow.symbol,
        ) ?? "",
        balance: Number.parseFloat(row.assetRow.balance),
      }))
      .filter((row) => row.tokenAddress.length > 0),
    snapshotValuesByBucket,
    rewardValuesByBucket,
    historicalProtocolValues.estimatedDeployedValueByBucket,
    chartRows.length > 0,
    historicalProtocolValues.hasPartialHistory,
  );
  chartSeries.points = applyOverviewLivePoint(
    applyOverviewRangeRewards(chartSeries.points, rangeRewards, bucketConfig.granularity),
    toBucketTimestamp(now.toISOString(), bucketConfig.granularity),
    isOverviewLiveReadComplete(protocolPositions.block, protocolPositions.providerPartial)
      ? { deployedValueUsd, idleValueUsd }
      : null,
  );
  const hasRewardMarkers = chartSeries.points.some((point) => (point.rewardValueUsd ?? 0) > 0);

  const firstChartValue = chartSeries.points.find((point) => point.totalValueUsd !== null)?.totalValueUsd ?? null;
  const lastChartValue = [...chartSeries.points]
    .reverse()
    .find((point) => point.totalValueUsd !== null)?.totalValueUsd ?? null;

  const providerPartial =
    isWalletTokenReadIncomplete(tokensResult.value) ||
    protocolPositions.providerPartial ||
    priceFetchFailed ||
    historicalPriceFetchFailed;
  const missingPrices = assetRows.some((row) => row.priceUsd === null);
  const chartPartial = chartSeries.hasPartialHistory || chartSeries.points.some((point) => point.totalValueUsd === null);
  const uniqueCoverageReasonCodes = Array.from(
    new Set([
      ...buildCoverageReasonCodes(hydratedAssetRows, {
        providerPartial,
        chartPartial,
        hasRecentActivity: analyzedActivityRows.length > 0 || (engineV2ActivityRows?.length ?? 0) > 0,
      }),
      ...(protocolPositions.block.coverageReasonCodes ?? []),
    ]),
  );
  const coverageStatus =
    providerPartial ||
    missingPrices ||
    hiddenAssetRows.length > 0 ||
    Boolean(exclusionSummary) ||
    chartPartial ||
    (protocolPositions.block.rows.length > 0 && protocolPositions.block.coverageStatus !== "full")
      ? "partial"
      : "recent";

  response.coverage = {
    status: coverageStatus,
    confidence: coverageStatus === "partial" ? "medium" : "high",
    reasonCodes: uniqueCoverageReasonCodes,
    details: null,
  };

  response.summary = {
    ...response.summary,
    coverageStatus,
    coverageReasonCodes: uniqueCoverageReasonCodes,
    lastRefreshedAt: now.toISOString(),
  };

  response.metrics = {
    ...response.metrics,
    coverageStatus,
    coverageReasonCodes: uniqueCoverageReasonCodes,
    netPortfolioValueUsd: calculateNetPortfolioValueUsd({ idleValueUsd, deployedValueUsd, governanceValueUsd }),
    deployedValueUsd,
    idleValueUsd,
    changeOverSelectedPeriodPct:
      chartRows.length > 0 ? null : calculatePercentChange(lastChartValue, firstChartValue),
    estimatedRealizedRewardsUsd,
    manualDepositsValueUsd,
    automatedStrategiesValueUsd,
    residualAttributedValueUsd,
    governanceValueUsd,
    exclusions: exclusionSummary,
  };

  response.chart = {
    ...response.chart,
    source: analyzedSnapshotRows.length > 0
      ? (chartPartial ? "partial_fallback" : "analyzed_history")
      : chartPartial
        ? "partial_fallback"
        : "recent_provider_data",
    coverageStatus: chartPartial ? "partial" : coverageStatus,
    coverageReasonCodes: chartPartial ? uniqueCoverageReasonCodes : uniqueCoverageReasonCodes,
    hasRewardMarkers,
    rangeRewardsUsd: rangeRewards?.totalUsd ?? null,
    points: chartSeries.points,
    events: mergeOverviewChartEvents(
      buildOverviewChartEvents({
        chainId: input.chainId,
        rows: analyzedActivityRows,
        range: input.range,
        rewardValueByTxHash,
        rewardPriceState,
        rewardRows: realizedRewardRows,
      }),
      engineV2ChartEvents,
    ),
  };

  await Promise.all(
    chartSeries.points
      .filter((point) => point.totalValueUsd !== null)
      .map((point) =>
        insertOverviewPortfolioSnapshot({
          walletAddress: input.walletAddress,
          chainId: input.chainId,
          capturedAt: new Date(point.capturedAt),
          totalValueUsd: String(point.totalValueUsd),
          deployedValueUsd: point.deployedValueUsd !== null ? String(point.deployedValueUsd) : null,
          idleValueUsd: point.idleValueUsd !== null ? String(point.idleValueUsd) : null,
          metadataJson: {
            range: input.range,
            source: "recent_provider_data",
            snapshotKind: "range_bucket",
            coverageStatus: response.chart.coverageStatus,
            coverageReasonCodes: uniqueCoverageReasonCodes,
            rewardValueUsd: point.rewardValueUsd,
          },
        }),
      ),
  );

  const distributionSlices: OverviewResponse["distribution"]["slices"] = [];

  if (idleValueUsd && idleValueUsd > 0) {
    distributionSlices.push({
      dimension: "idle",
      label: "Idle assets",
      valueUsd: idleValueUsd,
      coverageStatus,
      composition: null,
    });
  }

  if (manualDepositsValueUsd && manualDepositsValueUsd > 0) {
    distributionSlices.push({
      dimension: "manual_deposit",
      label: "Manual deposits",
      valueUsd: manualDepositsValueUsd,
      coverageStatus: toOverviewCoverageStatus(protocolPositions.block.coverageStatus),
      composition: buildDistributionSliceComposition(protocolPositions.block.rows, "manual_deposit"),
    });
  }

  if (automatedStrategiesValueUsd && automatedStrategiesValueUsd > 0) {
    distributionSlices.push({
      dimension: "strategy",
      label: "Automated strategies",
      valueUsd: automatedStrategiesValueUsd,
      coverageStatus: toOverviewCoverageStatus(protocolPositions.block.coverageStatus),
      composition: buildDistributionSliceComposition(protocolPositions.block.rows, "strategy_exposure"),
    });
  }

  if (governanceValueUsd && governanceValueUsd > 0) {
    distributionSlices.push({
      dimension: "governance",
      label: "Governance locks",
      valueUsd: governanceValueUsd,
      coverageStatus: toOverviewCoverageStatus(protocolPositions.block.coverageStatus),
      composition: buildDistributionSliceComposition(protocolPositions.block.rows, "governance_lock"),
    });
  }

  if (residualAttributedValueUsd && residualAttributedValueUsd > 0) {
    distributionSlices.push({
      dimension: "staked_lp",
      label: "Staked LP",
      valueUsd: residualAttributedValueUsd,
      coverageStatus: toOverviewCoverageStatus(protocolPositions.block.coverageStatus),
      composition: buildDistributionSliceComposition(protocolPositions.block.rows, "staked_lp"),
    });
  }

  response.distribution = {
    ...response.distribution,
    coverageStatus,
    coverageReasonCodes: uniqueCoverageReasonCodes,
    exclusions: exclusionSummary,
    slices: distributionSlices,
  };

  response.assets = {
    ...response.assets,
    coverageStatus,
    coverageReasonCodes: uniqueCoverageReasonCodes,
    rows: assetRows,
    hiddenSummary:
      hiddenAssetRows.length > 0
        ? {
            hiddenCount: hiddenAssetRows.length,
            hiddenValueUsd: sumNullableUsd(hiddenAssetRows.map((row) => row.assetRow.valueUsd)),
            reasonCodes: hiddenAssetReasonCodes,
            affectsTotals: true,
            allVisibleAssetsUnpricedOrZero:
              visibleAssetRows.length === 0 ||
              visibleAssetRows.every((row) => (row.assetRow.valueUsd ?? 0) <= 0),
          }
        : null,
    defaultVisibleCount: visibleAssetRows.length,
  };

  response.protocolPositions = protocolPositions.block;

  if (analyzedActivityRows.length > 0) {
    buildOverviewActivityFromAnalyzedRows({
      response,
      rows: analyzedActivityRows,
    });
  } else if (!(engineV2ActivityRows && buildOverviewActivityFromEngineV2Rows({ response, rows: engineV2ActivityRows }) > 0)) {
    buildOverviewActivityBlock({
      response,
      history: [],
      historyFulfilled: false,
      now,
      walletAddress: input.walletAddress,
    });
  }

  await insertOverviewCoverageReport({
    walletAddress: input.walletAddress,
    chainId: input.chainId,
    scope: "overview",
    status: coverageStatus,
    confidence: response.coverage.confidence ?? "medium",
    metadataJson: {
      reasonCodes: uniqueCoverageReasonCodes,
      range: input.range,
      classifierVersion: ASSET_TRUST_CLASSIFIER_VERSION,
      protocolPositions: {
        summary: protocolPositions.block.summary,
        coverageReasonCodes: protocolPositions.block.coverageReasonCodes,
        liveReadAgeSeconds: protocolPositions.liveReadAgeSeconds,
      },
      trustInputHydration: {
        source: "normalized_overview_response",
        totalAssets: hydratedAssetRows.length,
        hiddenAssetCount: hiddenAssetRows.length,
        visibleAssetCount: visibleAssetRows.length,
        knownProtocolMatchCount: hydratedAssetRows.filter((row) => row.trustInput.isKnownProtocolAsset).length,
      },
      exclusions: exclusionSummary,
    },
  });

  if (totalValueUsd !== null) {
    await insertOverviewPortfolioSnapshot({
      walletAddress: input.walletAddress,
      chainId: input.chainId,
      capturedAt: now,
      totalValueUsd: String(totalValueUsd),
      deployedValueUsd: chartDeployedValueUsd !== null ? String(chartDeployedValueUsd) : null,
      idleValueUsd: idleValueUsd !== null ? String(idleValueUsd) : null,
      metadataJson: {
        range: input.range,
        source: "recent_provider_data",
        classifierVersion: ASSET_TRUST_CLASSIFIER_VERSION,
        governanceValueUsd,
        basicValueUsd,
        protocolPositions: {
          summary: protocolPositions.block.summary,
          coverageReasonCodes: protocolPositions.block.coverageReasonCodes,
          liveReadAgeSeconds: protocolPositions.liveReadAgeSeconds,
        },
        hiddenSummary: response.assets.hiddenSummary,
        exclusions: exclusionSummary,
        trustInputs: hydratedAssetRows.map((row) => row.trustInput),
      },
    });
  }

  await upsertOverviewFreshness({
    walletAddress: input.walletAddress,
    chainId: input.chainId,
    lastAnalyzedAt: freshness?.lastAnalyzedAt ?? null,
    lastSuccessfulRunId: freshness?.lastSuccessfulRunId ?? null,
    metadataJson: {
      ...(freshness?.metadataJson ?? {}),
      lastOverviewRefreshedAt: now.toISOString(),
      lastOverviewRange: input.range,
    },
  });

  return response;
}
