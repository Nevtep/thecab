# Feature Spec 020: Out-of-Range Decision Panel

**Status**: Implemented on 2026-12-11 with the open decisions below. **Depends on**:
- spec 017 (live current-state reads, FR-006);
- spec 018 (impermanent loss, net LP result, asset and capital break-even prices);
- phase 8 (`docs/aero-migration/fases/fase-8-rebalanceo.md`: one-transaction rebalance through the Aero Metarouter).

## Goal

When a concentrated-liquidity position leaves its range, The Cab shows one panel that answers two questions with numbers instead of intuition:

1. What does waiting cost compared with re-ranging now?
2. Is it worth being a liquidity provider at the current volatility at all?

Each option in the panel can be executed with the fewest possible transactions. The panel presents scenarios computed from on-chain state and a stated model. It does not tell the user what to buy or sell, and the decision stays with the user.

## Reference case (on-chain, 2026-12-10)

Position 7203233 in WETH/USDC (pool `0x4a7af46b…366c`, fee 0.0343%, gauge `0x46a9dca7…89fb`), Base.

**Entry**
- 15.8657 WETH + 11,903.95 USDC at ETH 1,520.09, worth $36,021.
- Range 1,469.4–1,631.3 (11% wide).
- Open for 1.3 days.

**Now**
- ETH is 1,462.2, which is 0.46% below the range.
- The position holds 23.833 WETH and 0 USDC, worth $34,849.
- Pending AERO: 1,169.65, worth $383 at $0.327.
- Earning rate while in range: about $294 a day.

**Results**
- Impermanent loss against holding: −$254.
- Net LP result: +$129.
- Result against the capital put in, with AERO: −$789.

**Break-even prices**
- ETH price that recovers the capital: 1,495 (+2.3%).
- ETH price at which the LP basket equals the holding basket: 1,446. ETH is already above it.

**Market readings**

| Indicator | 1h | 4h |
|---|---|---|
| Realized volatility | 81% annualized | 125% annualized |
| Bollinger (20, 2) | 1,452 / 1,469 / 1,486 | 1,400 / 1,458 / 1,516 |
| MA 7 / 30 / 99 | 1,466 / 1,479 / 1,459 | 1,476 / 1,453 / 1,572 (MA99 falling) |
| EMA 7 / 30 / 99 | 1,464 / 1,469 / 1,465 | 1,470 / 1,469 / 1,567 |

**Model result.** Under the driftless model of FR-004, the expected AERO earned divided by the expected impermanent loss at exit is about 0.96 at 81% volatility and about 0.40 at 125%, almost regardless of range width (FR-005).

## Definitions

- **Waiting**: leave the position as it is. Outside the range it earns no AERO and holds 100% of one token.
- **Re-ranging**: close the position, swap to the new range's composition, open a new position and stake it. A swap at market price changes future exposure. It does not destroy value beyond the swap fee and the slippage, so it does not "realize" the impermanent loss. That loss already exists, compared with holding, whether or not the user swaps.
- **Expected days in range**: for log-distances `d₁` to the lower edge and `d₂` to the upper edge, with daily variance `σ²` from realized volatility, `E[T] = d₁·d₂ / σ²`. The probability of exiting below is `d₂ / (d₁ + d₂)`.
- **Impermanent loss at an edge**:
  - below: `stable × (1 − √(pₗ/p))`;
  - above: `volatile × pₕ × (1 − √(p/pₕ))`.
  - These are the same formulas as the "days needed" analysis.
- **Coverage ratio**: expected rewards during the expected stay, divided by the expected impermanent loss at exit (the edge losses weighted by their exit probabilities). A ratio of 1 means the LP is expected to break even with holding.
- **Break-even volatility**: `σ* = σ · √(coverage ratio)`, the realized volatility at which the current reward rate exactly covers the expected impermanent loss.

## Requirements

- **FR-001 (trigger)** The panel opens on any open position whose live tick is outside its range. It is also available on demand for in-range positions. It shows the side of the exit, the distance to the nearest edge in percent, and the time since the exit.
- **FR-002 (where you stand)** The panel shows, from spec 018:
  - the result against the capital put in (with and without AERO);
  - the net LP result (rewards minus impermanent loss, labeled "difference vs holding");
  - the capital break-even price (FR-015) and the asset break-even price (FR-014), each with the percentage move needed;
  - the pending AERO and its USD value at the current price.
- **FR-003 (market)** The panel shows the pair's chart with:
  - the position's range overlaid;
  - the entry price marked as "zero impermanent loss": at that price the net LP result equals all rewards earned so far;
  - Bollinger (20, 2) and MA and EMA 7/30/99 on three timeframes, 1D, 4h and 1h, with a switch (user decision, 2026-12-10). The 1D view gives the wider reference levels.
  - the realized volatility over 24 h and 7 days.

  Candles come from the price history that workers store (`AGENTS.md`). Requests only read it. The current price may be read live.
- **FR-004 (model)** Return probabilities and expected days in range use a driftless model with the realized volatility of FR-003. Both windows (24 h and 7 days, user decision 2026-12-10) are shown, never only the more favorable one. The model and its assumptions are named in the UI.

  Technical indicators are displayed as context only. They do not enter any computed recommendation, because their direction signal is a heuristic that this spec does not adopt (`AGENTS.md`, "No Invented Heuristics"). Changing that requires a user decision.
- **FR-005 (break-even volatility)** The panel shows the pool's break-even volatility `σ*` for the position's actual reward rate. It compares `σ*` with both realized volatility windows, using three states: below, near (within ±10%) and above.
  - The copy explains that range width scales rewards and impermanent loss together, so it changes how often the user has to act, not the expected economics.
  - Reference case: `σ*` is about 79%, against 81% (24 h) and 125% (7 days).
- **FR-006 (options)** The panel compares these options side by side. Each one is computed from live state and is fully reproducible:

  | Option | What it does |
  |---|---|
  | **Wait** | No transaction. Shows the reward rate lost per hour out of range, the probability of touching the range again in 6, 24 and 72 hours, and the token exposure that is kept. |
  | **Re-range centered** | Same width as the current range, centered on the current price. |
  | **Re-range widened toward the exit side** | Keeps the far edge and moves the near edge past the current price by the user-chosen distance. |
  | **Re-range on a band** | Edges taken from the Bollinger band the user picks (1h or 4h). |
  | **Exit** | Withdraw, claim and keep the tokens. |

  For every re-range option the panel shows:
  - the swap amount and its cost (pool fee, quoted slippage and gas);
  - the resulting token exposure;
  - the expected reward rate, scaled by the liquidity per dollar against the current position's measured rate;
  - the impermanent loss at each edge and the days needed to cover each one;
  - the expected days in range;
  - the coverage ratio, for both volatility windows;
  - the new capital break-even price.
- **FR-007 (no single verdict)** The panel ranks the options by coverage ratio and states the deciding numbers in one sentence. Example: "At 81% volatility every re-range is about break-even with holding; at 125% it covers about 40% of the expected impermanent loss. Waiting costs about $12 an hour of AERO, and the price is 0.46% from the range."

  It never labels an option as "recommended" without the numbers that support it. The copy states that the panel is not financial advice.
- **FR-008 (actions, fewest transactions)** Every action is one Metarouter `execute` transaction as defined in phase 8. That is one signature, plus approvals that are missing the first time: `gauge.setApprovalForAll(router)` once per gauge, and exact `approve` calls for free balances that are added.

  | Button | Steps inside the single transaction |
  |---|---|
  | "Re-range" (one per option) | unstake, decrease, collect, claim AERO, swap, mint, stake |
  | "Widen range" | Same as "Re-range", with the widened bounds |
  | "Exit and keep tokens" | unstake, decrease, collect, claim |
  | "Claim AERO" | Claim only |
  | "Wait" | No transaction |

  - Before signing, the plan is rebuilt with fresh state and simulated. If the price moved more than the chosen slippage, the user is warned and nothing is signed (phase 8).
  - A toggle lets the claimed AERO be swapped into the new position inside the same transaction, as an option. It is off by default, so AERO stays a separate decision (spec 018 FR-009).
- **FR-009 (history comparison)** The panel shows how the user's own closed positions in the same pool and pair compare to the chosen option: their width, duration, volatility at entry, coverage ratio achieved and net LP result. This is the same breakdown as "When did it go better for you?" (wins against losses by volatility, width and duration). With fewer than 10 closed positions, the copy says the comparison is a hint, not a rule.
- **FR-011 (where it lives)** The analysis is the detail screen of a position: the position cockpit. It opens by tapping any position in the positions list or in the Overview, and it is the screen described in "UX layout". Every number in it has a tooltip that states its formula, its inputs and the model assumption behind it. The screen fits under the unified Positions view (spec 019).
- **FR-012 (quick status badge)** Every open position in the Overview and in the positions list shows one badge. The badge is computed only from the numbers of this spec, never from technical indicators (FR-004). Its wording states a fact with its number, not an order.

  *Rule approved by the user on 2026-12-10, as `AGENTS.md` requires for a heuristic:*

  | Badge | Condition | Example wording |
  |---|---|---|
  | **In range** | The live tick is inside the range | "In range · AERO covers IL at 81% vol" |
  | **Near the range** | Out of range, and the probability of touching it again within 24 h is ≥ 70% | "Near the range · 91% chance to touch within 24 h" |
  | **Re-range covers** | Out of range, not near, and the realized 24 h volatility is below `σ*` | "Out of range · re-ranging covers expected IL" |
  | **Volatility above break-even** | The realized 24 h and 7-day volatilities are both above `σ*` | "Volatility above break-even · AERO does not cover expected IL" |
  | **Unavailable** | Any input is missing | The reason code |

  The badge links to the matching section of the position cockpit.
- **FR-010** All identities carry `chainId`. Live reads follow spec 017 FR-006. If the price, volatility or reward rate is missing, the affected numbers show `unavailable` and their buttons are disabled.

## UX layout (desktop, top to bottom)

1. **Status strip.** "Out of range, below, by 0.46% · 3 h ago · 100% WETH". It also shows the reward rate lost so far.
2. **Where you stand.** Four tiles:
   - against capital: −$789;
   - against holding: +$129;
   - ETH to recover the capital: 1,495 (+2.3%);
   - pending AERO: 1,170 ($383).
3. **Market.** The chart with the range band, Bollinger and moving averages, and a 1h/4h switch. Beside it, the volatility gauge shows realized 24 h, realized 7 d and the break-even `σ*` on one bar.
4. **Options.** One card per option, in a row, all with the same rows (FR-006). The leading card is highlighted only by its coverage ratio. Each card has one primary button with its transaction count ("1 signature").
5. **Your history here.** A compact table (FR-009).
6. **Model notes.** A collapsible section with the formulas and assumptions.

## Out of scope

- Automatic execution or keepers.
- Limit orders (shelved by the user, 2026-12-10).
- Hedging.
- Push alerts.
- Any use of technical indicators as a predictive score.

## Success criteria

- For position 7203233, the panel reproduces the reference-case numbers within rounding.
- For the earlier closed positions 6338802, 6730644 and 7199926, the expected days in range at entry match their actual durations in order of magnitude. Reference: position 7203233 had 1.33 expected days at entry against 1.30 actual.

## Open decisions

1. Whether the default option order is by coverage ratio or by fewest swaps. *Implemented*: coverage ratio (both windows give the same order, because coverage scales with 1/σ²).

Questions found during implementation (2026-12-11), each implemented as stated until decided:

2. **Measured reward rate (FR-006, FR-005).** The reference case gives $294 a day as $383 of AERO over 1.3 days open. *Implemented*: AERO earned by the deposit (claimed and pending, spec 018) × current AERO price / days since opening; non-AERO income is not included. Should the rate divide by the time in range instead of the time open, now that hourly prices are stored, and should fees or other rewards count?
3. **Badge rule gap (FR-012).** Out of range, not near, 24 h volatility at or above `σ*` and 7-day volatility at or below it matches no row of the approved table. *Implemented*: "Unavailable" with `status_rule_not_defined`. Which badge applies to that case?
4. **"Near the range" window (FR-012).** *Implemented*: the 24 h touch chance uses the 24 h volatility only, as in the example wording (91%). Should it also require, or use, the 7-day window?
5. **Volatility freshness (FR-003).** Hourly prices are stored by the analysis worker (`backfill-hourly-prices.ts`), so the 24 h window ends at the newest stored hour and shows that time. *Implemented*: no maximum age. After how long should an old window count as missing?
6. **Difference vs holding (FR-002).** The reference case (+$129) includes pending AERO, while the spec 018 block counts only claimed rewards. *Implemented*: impermanent loss + claimed rewards + pending AERO × current price. Should the spec 018 block include pending AERO as well?
7. **Capital and asset break-even prices (FR-002, FR-006).** They depend on spec 018 FR-014 and FR-015, which wait for chain-scoped stablecoin legs (spec 018 open decision 6). *Implemented*: `unavailable` with `break_even_price_not_implemented`.
8. **Exit, claim-only and the AERO swap toggle (FR-008).** The phase 8 plan builder only builds the rebalance batch. *Implemented*: "Re-range" and "Widen range" open the phase 8 panel with the option's range (one signature, rebuilt and simulated before signing); "Exit and keep tokens" and "Claim AERO" are disabled with `action_not_in_rebalance_plan`, and the AERO swap toggle is not offered. Should the plan builder add exit-only and claim-only batches?
9. **Slippage and gas per option (FR-006).** *Implemented*: each card shows the swap amount and the pool fee; slippage and gas are quoted by the phase 8 plan with fresh state when the action opens. Is a quote per card at request time needed?
10. **Widened distance default (FR-006).** *Implemented*: 2%, editable between 0.1% and 50%. Which default should it have?
11. **Entry price marker (FR-003).** *Implemented*: the stored hourly pair price of the opening hour, or `entry_price_unavailable`. Should it read the pool tick at the mint instead?
12. **Success criterion for 6338802, 6730644 and 7199926.** Not verified: their entries are older than the 17 days of hourly prices the worker stores.
