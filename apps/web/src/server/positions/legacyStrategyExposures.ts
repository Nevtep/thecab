import { readAuthenticatedWalletAddress } from "@/server/auth/walletAuth";
import { findStrategyExposures } from "@/server/strategies/strategies.repository";
import type { LegacyStrategyExposureRef } from "@/features/positions/positions.navigation";

/**
 * The signed-in wallet's strategy exposures on one chain, read from the engine v2 read model, to resolve an old
 * `/strategies/{id}` link (spec 019 FR-023). Null when the wallet is not signed in or the read fails: nothing is guessed.
 */
export async function readLegacyStrategyExposures(input: { chainId: number }): Promise<LegacyStrategyExposureRef[] | null> {
  try {
    const walletAddress = await readAuthenticatedWalletAddress({ unauthorizedMessage: "POSITIONS_REQUEST_FAILED:UNAUTHORIZED" });
    const rows = await findStrategyExposures({ walletAddress, chainId: input.chainId });
    return rows.map((row) => ({ strategyId: row.strategyId, strategyExposureId: row.strategyExposureId }));
  } catch {
    return null;
  }
}
