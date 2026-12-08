import assert from "node:assert/strict";
import test from "node:test";

import type { OverviewProtocolPosition } from "@/server/protocol-positions/protocolPositions.types";

import {
  extractAerodromeMintParamsFromTransactionInput,
  extractAerodromeRewardRecordTokenId,
  extractAerodromeRewardTokenIdFromTransactionInput,
  resolveAerodromeRewardCandidateTokenId,
  filterReconstructedRows,
  listAerodromeReaderTokenIds,
  selectRangeBackfillInputs,
} from "@/server/protocols/aerodrome/decodeDepositLifecycle";

test("extractAerodromeRewardRecordTokenId reads a single nested token id from decoded input", () => {
  const result = extractAerodromeRewardRecordTokenId({
    category: "token receive",
    decoded_call: {
      params: {
        tokenIds: [71093441],
      },
    },
  });

  assert.equal(result, "71093441");
});

test("extractAerodromeRewardTokenIdFromTransactionInput decodes direct CLGauge getReward calldata", () => {
  const result = extractAerodromeRewardTokenIdFromTransactionInput(
    "0x1c4b774b00000000000000000000000000000000000000000000000000000000043cccc1",
  );

  assert.equal(result, "71093441");
});

test("resolveAerodromeRewardCandidateTokenId keeps explicit token ids", () => {
  const result = resolveAerodromeRewardCandidateTokenId({
    explicitTokenId: "71093441",
    lifecycleTokenId: "71093441",
  });

  assert.equal(result, "71093441");
});

test("resolveAerodromeRewardCandidateTokenId falls back to the same-tx lifecycle token id", () => {
  const result = resolveAerodromeRewardCandidateTokenId({
    explicitTokenId: null,
    lifecycleTokenId: "71093441",
  });

  assert.equal(result, "71093441");
});

test("resolveAerodromeRewardCandidateTokenId stays unresolved when the tx has no provable token id", () => {
  const result = resolveAerodromeRewardCandidateTokenId({
    explicitTokenId: null,
    lifecycleTokenId: null,
  });

  assert.equal(result, null);
});

test("extractAerodromeMintParamsFromTransactionInput decodes Aerodrome mint calldata with tick bounds", () => {
  const result = extractAerodromeMintParamsFromTransactionInput(
    "0xb5007d1f0000000000000000000000004200000000000000000000000000000000000006000000000000000000000000833589fcd6edb6e08f4c7c32d4f71b54bda029130000000000000000000000000000000000000000000000000000000000000064fffffffffffffffffffffffffffffffffffffffffffffffffffffffffffcf25cfffffffffffffffffffffffffffffffffffffffffffffffffffffffffffcf5180000000000000000000000000000000000000000000000000a96f932a38fbcff0000000000000000000000000000000000000000000000000000000050a65ed200000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000ecd939b7fca4dc4a0675d8d28bad12cefae0954000000000000000000000000000000000000000000000000000000006a1223d800000000000000000000000000000000000000000000000000000000000000008779ce964b87d3f89643854abe0262635f7239717a66386f700b0080218021802180218021802180218021",
  );

  assert.deepEqual(result, {
    token0Address: "0x4200000000000000000000000000000000000006",
    token1Address: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
    tickSpacing: 100,
    tickLower: -200100,
    tickUpper: -199400,
  });
});
const LEGACY_MANAGER = "0x827922686190790b37229fd06084350e74485b72";
const AERO_MANAGER = "0x4857db576ee0e45f10525ec59527bfd10beec60b";

function record(tokenId: string, positionManagerAddress: string | null, txHash = "0xmint") {
  return {
    txHash,
    occurredAt: new Date("2026-05-20T00:00:00.000Z"),
    tokenId,
    action: "mint" as const,
    positionManagerAddress,
    poolAddress: null,
    category: null,
    methodLabel: null,
    summary: null,
  };
}

function reconstructedRow(tokenId: string, positionContractAddress: string | null) {
  return {
    protocol: "aerodrome",
    family: "manual_deposit",
    tokenId,
    metadata: { positionContractAddress },
  } as unknown as OverviewProtocolPosition;
}

test("listAerodromeReaderTokenIds skips token ids that only exist on another position manager", () => {
  assert.deepEqual(
    listAerodromeReaderTokenIds(8453, [
      record("1", LEGACY_MANAGER),
      record("2", AERO_MANAGER),
      record("3", AERO_MANAGER),
      record("3", LEGACY_MANAGER),
      record("4", null),
    ]),
    ["1", "3", "4"],
  );
});

test("filterReconstructedRows keeps another manager's row that shares a legacy token id", () => {
  const aeroRow = reconstructedRow("1", AERO_MANAGER);
  const rows = filterReconstructedRows({
    chainId: 8453,
    rows: [reconstructedRow("1", LEGACY_MANAGER), reconstructedRow("1", null), aeroRow],
    currentTokenIds: new Set(["1"]),
    failedTokenIds: new Set(),
  });

  assert.deepEqual(rows, [aeroRow]);
});

test("selectRangeBackfillInputs never backfills a legacy row from another manager's mint", () => {
  const legacyRow = reconstructedRow("1", LEGACY_MANAGER);
  const result = selectRangeBackfillInputs({
    chainId: 8453,
    lifecycle: [record("1", LEGACY_MANAGER, "0xlegacy"), record("1", AERO_MANAGER, "0xaero"), record("1", null, "0xunknown")],
    reconstructedRows: [legacyRow, reconstructedRow("1", AERO_MANAGER), reconstructedRow("1", null)],
    failedTokenIds: new Set(["1"]),
  });

  assert.deepEqual(result.candidateRows, [legacyRow]);
  assert.equal(result.mintRecordByTokenId.get("1")?.txHash, "0xlegacy");
});
