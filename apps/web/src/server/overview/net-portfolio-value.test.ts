import assert from "node:assert/strict";
import test from "node:test";

import {
  calculateNetPortfolioValueUsd,
  sumProtocolReportedDeployedValueUsd,
} from "./net-portfolio-value";

test("net portfolio value adds governance locks to idle and deployed value", () => {
  assert.equal(
    calculateNetPortfolioValueUsd({ idleValueUsd: 1200, deployedValueUsd: 146000, governanceValueUsd: 4000 }),
    151200,
  );
});

test("net portfolio value keeps unknown parts out and stays null when nothing is known", () => {
  assert.equal(
    calculateNetPortfolioValueUsd({ idleValueUsd: null, deployedValueUsd: null, governanceValueUsd: 4000 }),
    4000,
  );
  assert.equal(
    calculateNetPortfolioValueUsd({ idleValueUsd: 10, deployedValueUsd: 20, governanceValueUsd: null }),
    30,
  );
  assert.equal(
    calculateNetPortfolioValueUsd({ idleValueUsd: null, deployedValueUsd: null, governanceValueUsd: null }),
    null,
  );
});

test("protocol-reported deployed value leaves governance locks out so they are not counted twice", () => {
  assert.equal(
    sumProtocolReportedDeployedValueUsd([
      { family: "manual_deposit", valueUsd: 100 },
      { family: "governance_lock", valueUsd: 40 },
      { family: "staked_lp", valueUsd: null },
    ]),
    100,
  );
  assert.equal(sumProtocolReportedDeployedValueUsd([{ family: "governance_lock", valueUsd: 40 }]), null);
});
