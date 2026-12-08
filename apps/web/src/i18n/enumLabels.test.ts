import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";

import { REWARDS_POOL_CONTRIBUTION_VALUES } from "@/server/rewards/rewards.contract";

function locale(language: string, namespace: string) {
  return JSON.parse(readFileSync(resolve(process.cwd(), `src/i18n/locales/${language}/${namespace}.json`), "utf8"));
}

// Values the server can put in a label slot; each one needs a readable text.
const DOMAINS: Array<[string, string, readonly string[]]> = [
  ["rewards", "contributionStatus", REWARDS_POOL_CONTRIBUTION_VALUES],
  ["rewards", "countingRules", [
    "owner_resolved_pool", "wallet_pool_aggregate", "governance_explicit_pool", "governance_unassociated_no_pool",
    "no_pool_contribution", "unresolved_owner", "excluded_activity", "explicit_pool_evidence", "none", "unresolved",
    "excluded", "unavailable",
  ]],
  ["rewards", "sourceSurfaces", [
    "deposit", "strategy", "governance", "wallet", "pools", "governance_reward", "engine_v2_reward",
    "manual_deposit", "unresolved", "excluded", "unavailable",
  ]],
  ["activity", "events", [
    "approval_router", "approval_position_manager", "approval_strategy_wrapper", "excluded_unrecognized_asset_transfer",
    "failed_transaction", "rebalance_same_pool", "swap", "manual_gauge_reward_claim", "manual_position_created",
    "cash_in_token_transfer", "cash_out_native", "governance_vote", "unclassified_transaction", "governance_lock_increase",
    "governance_relay_exit",
  ]],
  ["strategies", "filterValues", ["active", "closed", "unknown"]],
];

for (const language of ["en", "es"]) {
  test(`server values shown as labels have a ${language} text`, () => {
    const missing = DOMAINS.flatMap(([namespace, section, values]) =>
      values.filter((value) => !locale(language, namespace)[section]?.[value]).map((value) => `${namespace}.${section}.${value}`),
    );

    assert.deepEqual(missing, []);
  });
}
