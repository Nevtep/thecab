import { getLiveSnapshot, type LiveSnapshotResult } from "@/server/live/snapshot";
import type { OverviewProtocolPosition } from "@/server/protocol-positions/protocolPositions.types";

import { buildCapitalBreakEven, netCapitalFromFlows, type CapitalBreakEvenView, type NetCapital } from "./capitalBreakEven";
import { compositionFromOverview, type IdleAssetInput } from "./capitalBreakEven.composition";
import { readWalletCashFlows } from "./wallet-result/wallet-result.repository";

export type CapitalBreakEvenDeps = {
  now: () => Date;
  readCashFlows: typeof readWalletCashFlows;
  getLiveSnapshot: (input: { chainId: number; walletAddress: string }) => Promise<LiveSnapshotResult | null>;
};

const defaultDeps: CapitalBreakEvenDeps = {
  now: () => new Date(),
  readCashFlows: readWalletCashFlows,
  getLiveSnapshot: (input) => getLiveSnapshot(input).catch(() => null),
};

/**
 * Capital break-even of the Overview (spec 018 FR-016). History (net capital) comes from the
 * stored cash flows; the current state (curves of open positions, prices) from the shared live
 * read, already used by the Overview's own protocol rows. Nothing is written.
 */
export async function readCapitalBreakEven(
  input: { chainId: number; walletAddress: string; assets: IdleAssetInput[]; rows: OverviewProtocolPosition[]; walletTokensIncomplete?: boolean },
  overrides: Partial<CapitalBreakEvenDeps> = {},
): Promise<CapitalBreakEvenView> {
  const deps = { ...defaultDeps, ...overrides };
  const scope = { chainId: input.chainId, walletAddress: input.walletAddress };
  const [flows, live] = await Promise.all([
    deps.readCashFlows({ ...scope, startAt: new Date(0), endAt: deps.now() }).then((rows) => ({ rows }), () => null),
    deps.getLiveSnapshot(scope),
  ]);
  const netCapital: NetCapital = flows
    ? netCapitalFromFlows(flows.rows)
    : { usd: null, reasonCodes: ["capital_net_capital_unavailable"], unavailable: true };
  const composition = compositionFromOverview({ chainId: input.chainId, assets: input.assets, rows: input.rows, live, walletTokensIncomplete: input.walletTokensIncomplete });
  return buildCapitalBreakEven({ chainId: input.chainId, netCapital, composition });
}

/** The figure when it could not be built at all. */
export function unavailableCapitalBreakEven(chainId: number): CapitalBreakEvenView {
  return { chainId, netCapitalUsd: null, walletValueUsd: null, resultUsd: null, rows: [], coverage: { state: "unavailable", reasonCodes: ["capital_break_even_unavailable"] }, pendingUsd: null, withoutPending: null };
}
