import assert from "node:assert/strict";
import test from "node:test";

import { listProtocolContracts, type ProtocolContractRole, type ProtocolVersion } from "@/server/protocols/registry";

import { governanceLockFromTransferBackfill } from "./lock-identity-backfill";
import { managedLockStateSnapshot } from "./managed-lock-state.worker";
import { poolDefinitionSnapshot } from "./pool-enrichment.worker";
import { toPricePointValues } from "./pricing.worker";
import { toTokenMetadataValues } from "./token-metadata.worker";

const addressOf = (role: ProtocolContractRole, protocolVersion: ProtocolVersion) =>
  listProtocolContracts({ chainId: 8453, role, protocolVersion })[0]!.address;

for (const version of ["aerodrome", "aero"] as const) {
  test(`enrichment workers keep the ${version} addresses they are given`, () => {
    const token = addressOf("aero_token", version);
    const escrow = addressOf("voting_escrow", version);

    assert.equal(toPricePointValues({ chainId: 8453, tokenAddress: token, sourceProvider: "alchemy", resolution: "historical" }).tokenAddress, token);
    assert.equal(toTokenMetadataValues({ chainId: 8453, metadata: { tokenAddress: token } }).tokenAddress, token);
    assert.equal(
      (poolDefinitionSnapshot({ chainId: 8453, poolAddress: "0x00000000000000000000000000000000000000d1", token0: token }).stateJson as { token0: string }).token0,
      token,
    );
    assert.equal(managedLockStateSnapshot({ chainId: 8453, votingEscrowAddress: escrow, userTokenId: "7" }).subjectAddress, escrow);
    assert.equal(
      governanceLockFromTransferBackfill({
        chainId: 8453,
        walletAddress: "0x0000000000000000000000000000000000000001",
        votingEscrowAddress: escrow,
        tokenId: "7",
        originTxHash: "0xaaa",
        source: "nft_transfer_history",
      }).votingEscrowAddress,
      escrow,
    );
  });
}
