/**
 * Calls made straight to an Aero contract, without the Metarouter
 * (odd/tasks/aero-fase-2-protocolo-aero.md S12). The selector says what was
 * asked; the quantities come from the receipt logs through the same readers,
 * position ledger, identities and reward items as a router batch:
 * - position manager `mint`, `increaseLiquidity`, `decreaseLiquidity`,
 *   `collect`, `burn`, and `multicall` by its subcalls;
 * - gauge `deposit` and `withdraw`, which can also pay emissions and fees
 *   (`getReward` and `claimEmissions` are claims, see aero-classifier.ts);
 * - basic pool `claimFees`, read from the pool's `Claim` log;
 * - `setApprovalForAll` on the new escrow, which moves nothing.
 * Only contracts of the Aero registry are covered, so Aerodrome history keeps
 * its classification. Any other selector is not handled here.
 */
import { decodeFunctionData, toFunctionSelector, type Abi, type Hex } from "viem";

import { ZERO_ADDRESS, type Address, type MoralisDecodedTransaction } from "@/server/analysis/decoded-history";
import { extractCanonicalMovements } from "@/server/analysis/engine-v2/canonicalization/canonical-movements";
import { getBundledAbi } from "@/server/protocols/aero/bundledAbis";
import { NO_AERO_BASIC_FACTS, type AeroBasicFacts } from "@/server/protocols/aero/basicPools";
import { listProtocolContracts } from "@/server/protocols/registry";

import { CLAIM_FEES_SELECTORS, lookupAeroContract } from "./aero-basic-contracts";
import { batchClaimDrafts, gaugeDrafts, netByAsset, positionDrafts } from "./aero-classifier";
import {
  readPositions,
  toClassification,
  toEventMovement,
  type Draft,
  type Movement,
  type Position,
} from "./aero-draft";
import { poolFeeClaimDrafts } from "./aero-pool-fees";
import type { EngineV2Classification } from "./base-classifiers";
import type { PositionStateBefore } from "./position-ledger";

const OUTSIDE_REASON = "recipient_outside_wallet";
const WITHOUT_EVIDENCE_REASON = "direct_operation_without_evidence";
const UNRESOLVED_REASON = "direct_call_unresolved_operations";
const UNEXPLAINED_FLOW_REASON = "wallet_flow_not_explained_by_operations";

const selectorsOf = (...signatures: string[]) => new Set(signatures.map((signature) => toFunctionSelector(`function ${signature}`)));
const NPM_SELECTORS = selectorsOf(
  "mint((address,address,int24,int24,int24,uint256,uint256,uint256,uint256,address,uint256,uint160))",
  "increaseLiquidity((uint256,uint256,uint256,uint256,uint256,uint256))",
  "decreaseLiquidity((uint256,uint128,uint256,uint256,uint256))",
  "collect((uint256,address,uint128,uint128))",
  "burn(uint256)",
  "multicall(bytes[])",
);
const STAKE_SELECTOR = toFunctionSelector("function deposit(uint256)");
const UNSTAKE_SELECTOR = toFunctionSelector("function withdraw(uint256)");
const SET_APPROVAL_SELECTOR = toFunctionSelector("function setApprovalForAll(address,bool)");

const POSITION_OPERATIONS = new Set(["mint", "increaseLiquidity", "decreaseLiquidity", "collect", "burn"]);
/** Subcalls that only pay out or authorize what the others did. */
const HELPER_CALLS = new Set([
  "refundETH", "unwrapWETH9", "sweepToken",
  "selfPermit", "selfPermitIfNecessary", "selfPermitAllowed", "selfPermitAllowedIfNecessary",
]);

type DirectInput = {
  tx: MoralisDecodedTransaction;
  wallet: string;
  chainId: number;
  target: string;
  selector: string;
  movements: Movement[];
  positionsBefore: PositionStateBefore;
  basicFacts: AeroBasicFacts;
};

type Call = { name: string | null; selector: string; args: readonly unknown[] };

const lower = (value: unknown) => (typeof value === "string" ? value.toLowerCase() : null);
const paramsOf = (call: Call) => (call.args[0] && typeof call.args[0] === "object" ? call.args[0] as Record<string, unknown> : {});

/** The calls of a position manager transaction, with `multicall` replaced by its subcalls. */
function positionManagerCalls(abi: Abi, data: Hex): Call[] {
  const selector = data.slice(0, 10).toLowerCase();
  try {
    const decoded = decodeFunctionData({ abi, data });
    const args = (decoded.args ?? []) as readonly unknown[];
    return decoded.functionName === "multicall"
      ? (args[0] as Hex[]).flatMap((item) => positionManagerCalls(abi, item))
      : [{ name: decoded.functionName, selector, args }];
  } catch {
    return [{ name: null, selector, args: [] }];
  }
}

/** Whether the logs of the transaction show that a call did what it asks. */
function evidenced(call: Call, positions: Position[], manager: string) {
  if (call.name === "mint") return positions.some((position) => position.manager === manager && position.minted && position.increase);
  const tokenId = String(call.name === "burn" ? call.args[0] : paramsOf(call).tokenId);
  const position = positions.find((item) => item.manager === manager && item.tokenId === tokenId);
  if (!position) return false;
  if (call.name === "increaseLiquidity") return Boolean(position.increase);
  if (call.name === "decreaseLiquidity") return Boolean(position.decrease);
  if (call.name === "collect") return Boolean(position.collect);
  return Boolean(position.burned);
}

/**
 * Closes a direct call: wallet flows that no operation explains and shared
 * reasons mark every event, and what could not be read keeps its own
 * unresolved event.
 */
function finish(input: DirectInput & {
  drafts: Draft[];
  sharedReasons?: string[];
  unresolvedReasons?: string[];
  unresolvedOperations?: Array<{ name: string | null; selector: string }>;
  calls?: string[];
}): EngineV2Classification[] {
  const walletMovements = input.movements.filter((movement) => movement.direction === "in" || movement.direction === "out");
  const net = netByAsset(walletMovements);
  for (const [asset, amount] of netByAsset(input.drafts.flatMap((draft) => [...draft.movements, ...(draft.unbooked ?? [])]))) {
    net.set(asset, (net.get(asset) ?? 0n) - amount);
  }
  const unresolved = [...new Set(input.unresolvedReasons ?? [])];
  const shared = [
    ...(input.sharedReasons ?? []),
    ...(unresolved.includes(UNRESOLVED_REASON) ? [UNRESOLVED_REASON] : []),
    ...([...net.values()].some((amount) => amount !== 0n) ? [UNEXPLAINED_FLOW_REASON] : []),
  ];
  const drafts = [...input.drafts].sort((left, right) => left.order - right.order);
  for (const draft of drafts) draft.reasons.push(...shared);
  if (unresolved.length > 0 || drafts.length === 0) {
    drafts.push({
      eventType: "protocol_contract_call_unmapped",
      eventFamily: "activity",
      order: Number.MAX_SAFE_INTEGER,
      reasons: unresolved.length > 0 ? unresolved : [WITHOUT_EVIDENCE_REASON],
      unresolved: true,
      movements: [],
      metadata: {
        unresolvedOperations: input.unresolvedOperations ?? [],
        walletMovements: walletMovements.map(toEventMovement),
      },
    });
  }
  const evidence = { sourceClassifier: "aero-direct", selector: input.selector, ...(input.calls ? { calls: input.calls } : {}) };
  return drafts.map((draft) => toClassification(draft, evidence));
}

function classifyPositionManagerCall(input: DirectInput) {
  const abi = getBundledAbi(input.chainId, input.target)?.abi as Abi | undefined;
  if (!abi) return null;
  const calls = positionManagerCalls(abi, (input.tx.input ?? "0x") as Hex);
  const operations = calls.filter((call) => call.name && POSITION_OPERATIONS.has(call.name));
  const unsupported = calls.filter((call) => !call.name || (!POSITION_OPERATIONS.has(call.name) && !HELPER_CALLS.has(call.name)));
  const positions = readPositions({ tx: input.tx, chainId: input.chainId, movements: input.movements });
  const missing = operations.filter((call) => !evidenced(call, positions, input.target));

  // `collect` to the zero address or to the manager keeps the tokens there for a later sweep.
  const ownSide = new Set([input.wallet, input.target, ZERO_ADDRESS]);
  const outside = [
    ...calls.flatMap((call) => {
      if (call.name === "mint" || call.name === "collect") return [lower(paramsOf(call).recipient)];
      if (call.name === "unwrapWETH9") return [lower(call.args[1])];
      return call.name === "sweepToken" ? [lower(call.args[2])] : [];
    }),
    ...positions.flatMap((position) => position.collectRecipients),
  ].some((recipient) => recipient !== null && !ownSide.has(recipient));

  const drafts = positionDrafts({
    chainId: input.chainId,
    wallet: input.wallet,
    movements: input.movements,
    positions,
    mintOperations: operations.filter((call) => call.name === "mint").map((call) => ({ args: { params: paramsOf(call) } })),
    stakeGauges: new Set(),
    positionsBefore: input.positionsBefore,
    sentOutside: outside,
    outsideReason: OUTSIDE_REASON,
  });
  return finish({
    ...input,
    drafts,
    sharedReasons: outside ? [OUTSIDE_REASON] : [],
    unresolvedReasons: [
      ...(unsupported.length ? [UNRESOLVED_REASON] : []),
      ...(missing.length ? [WITHOUT_EVIDENCE_REASON] : []),
    ],
    unresolvedOperations: [...unsupported, ...missing].map((call) => ({ name: call.name, selector: call.selector })),
    calls: calls.map((call) => call.name ?? call.selector),
  });
}

function classifyGaugeStakeCall(input: DirectInput) {
  const stake = input.selector === STAKE_SELECTOR;
  const operation = {
    operationClass: "gauge_stake" as const,
    name: stake ? "STAKE_GAUGE" : "UNSTAKE_GAUGE",
    args: { gauge: input.target },
    mayHaveReverted: false,
  };
  const basicPools = new Set(listProtocolContracts({ chainId: input.chainId, role: "basic_pool" }).map((item) => item.address));
  const gauges = gaugeDrafts({
    chainId: input.chainId, movements: input.movements, operations: [operation], basicPools, gaugePools: input.basicFacts.gauges,
  });
  const drafts = [
    // The gauge collects the position's fees on the way in or out.
    ...positionDrafts({
      chainId: input.chainId,
      wallet: input.wallet,
      movements: input.movements,
      positions: readPositions({ tx: input.tx, chainId: input.chainId, movements: input.movements }),
      mintOperations: [],
      stakeGauges: new Set([input.target]),
      positionsBefore: input.positionsBefore,
      sentOutside: false,
    }),
    ...gauges.drafts,
    ...batchClaimDrafts({
      tx: input.tx,
      wallet: input.wallet,
      chainId: input.chainId,
      movements: input.movements,
      claims: [],
      // Either call can pay the position's pending emissions.
      unstakes: true,
      migrates: false,
      calledGauges: [input.target],
      basicFacts: input.basicFacts,
    }),
  ];
  return finish({
    ...input,
    drafts,
    unresolvedReasons: gauges.unexplained.length ? [WITHOUT_EVIDENCE_REASON] : [],
    unresolvedOperations: gauges.unexplained.map(() => ({ name: stake ? "deposit" : "withdraw", selector: input.selector })),
  });
}

function classifyPoolFeeClaim(input: DirectInput) {
  const { drafts } = poolFeeClaimDrafts({ ...input, pools: new Set([input.target]), outsideReason: OUTSIDE_REASON });
  return finish({ ...input, drafts });
}

/**
 * The domain events of a successful call the wallet made straight to an Aero
 * contract, or null when it is not one of the covered selectors.
 */
export function classifyAeroDirectTransaction(input: {
  tx: MoralisDecodedTransaction;
  walletAddress: Address;
  chainId: number;
  positionsBefore: PositionStateBefore;
  basicFacts?: AeroBasicFacts;
}): EngineV2Classification[] | null {
  const wallet = input.walletAddress.toLowerCase();
  if (input.tx.receipt_status !== "1" || input.tx.from_address?.toLowerCase() !== wallet) return null;
  const basicFacts = input.basicFacts ?? NO_AERO_BASIC_FACTS;
  const contract = lookupAeroContract(input.chainId, input.tx.to_address, basicFacts);
  if (contract?.protocolVersion !== "aero") return null;
  const selector = (input.tx.input ?? "0x").slice(0, 10).toLowerCase() as Hex;
  const handler = contract.role === "position_manager" && NPM_SELECTORS.has(selector) ? classifyPositionManagerCall
    : contract.role === "gauge" && (selector === STAKE_SELECTOR || selector === UNSTAKE_SELECTOR) ? classifyGaugeStakeCall
      : contract.role === "basic_pool" && CLAIM_FEES_SELECTORS.has(selector) ? classifyPoolFeeClaim
        : null;
  const approval = contract.role === "voting_escrow" && selector === SET_APPROVAL_SELECTOR;
  if (!handler && !approval) return null;
  const movements = extractCanonicalMovements({ walletAddress: wallet, transaction: input.tx })
    .filter((movement) => movement.movementKind !== "failed_internal_transfer");
  if (approval) {
    return [toClassification(
      { eventType: "approval_protocol_contract", eventFamily: "approval", order: 0, reasons: [], movements: [], metadata: {} },
      { sourceClassifier: "aero-direct", selector },
    )];
  }
  return handler!({
    tx: input.tx, wallet, chainId: input.chainId, target: contract.address, selector, movements,
    positionsBefore: input.positionsBefore, basicFacts,
  });
}
