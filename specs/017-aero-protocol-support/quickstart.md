# Quickstart: manual sign-off

Run from `apps/web`: `pnpm dev`. Run a new analysis first: stored data predates the phase 4 accounting changes.

## Screens (phase 4)

Check each screen in English and Spanish. Attach a screenshot when something fails.

| Screen | What to check | Signed |
|---|---|---|
| Overview | No internal event names; no "history pending" notice with an up-to-date analysis; rewards card shows no marker count | [ ] |
| Pools | Closed pools show and sort by residual value; invested days count only days with capital | [ ] |
| Deposits | Fee label is not the tick spacing; open deposit without live value shows no dollar result; pending amounts on an open deposit | [ ] |
| Strategies | Statuses and reasons are readable; row selection opens the detail | [ ] |
| Rewards | Selected panel does not overflow; shares show `%`; same-symbol tokens are distinct; pending amounts | [ ] |
| Governance | Epoch cards do not overlap; large lock amount fits; no raw codes; age shown for a stale read; voted pools | [ ] |
| Activity | Donut legend is not cut or overlapped; wallet operations are not "Unknown"; KPIs do not change with filters | [ ] |
| Pool detail | Current value is the open positions, with idle balances apart, per token; value change and impermanent loss apart from rewards; capital chart keeps other positions after an exit | [ ] |
| Deposits and Strategies | Value change and reward return shown separately | [ ] |
| Governance (lock) | Selecting a lock filters its rewards and shows its history; "Show all locks" restores them; estimated return | [ ] |
| Governance (register) | Lock table with filters; selected lock header; epochs follow the selected lock after a new analysis | [ ] |
| Coverage text | Limited figures read "Partial: reason" in selected panels, pool detail and Overview | [ ] |
| Governance (strip and lifecycle) | The locks card counts active, managed and past; lifecycle entries show amount or duration change and the transaction | [ ] |
| Tables | A limited row shows its reason next to the badge | [ ] |
| Pool history | An unpriced idle balance is a gap, not zero; a redeposit with new funds shows only the new part as capital in | [ ] |
| Pool detail (basis) | The value change card says the capital is as of the last analysis | [ ] |
| Deposits (detail) | Detail panel figures are coherent with the selected row (DEP-8) | [ ] |
| All | "Aerodrome (legacy)" or "Aero" next to shared names; token icons load; no huge unscaled amounts | [ ] |
| Settings / Landing | Protocol copy says Aero | [ ] |

## Same entity, same value

- [ ] Pick one open deposit, one pool and one strategy and compare Overview, Pools, Deposits, Strategies and Rewards.

## Reconciliation

Run from `apps/web` after the analysis. It reads the live positions once.

```bash
pnpm accounting:reconcile <wallet>
```

- [ ] All checks pass, or each failure is understood.

Compare the wallet token balances rebuilt from the analysed history with the on-chain balances at the last analysed block (read-only; needs a fresh analysis):

```bash
pnpm accounting:balances <wallet>
```

- [ ] Every token matches, or each difference is listed with its rebuilt and on-chain amounts. The command does not explain differences.

## Live state (phase 5)

Evidence for each line: a screenshot, and the transaction hash when a value comes from one.

| Check | What to compare | Signed |
|---|---|---|
| Connected wallet | Overview positions match app.aero.xyz and Basescan | [ ] |
| Ranges | Range bounds and in/out state match the Aero app | [ ] |
| Open / closed | A withdrawn position is closed everywhere | [ ] |
| Locks | "Staked AERO" shows the Relay stake as Delegated and Perpetual | [ ] |
| Basic pool | Pending fees are shown for staked and unstaked shares | [ ] |
| Rebalance | A withdraw, swap and redeposit reads as one rebalance | [ ] |
| Partial coverage | A figure that cannot be read says so, never zero | [ ] |
| Aerodrome history | Legacy deposits, rewards and strategies are still there | [ ] |

Signature and date: general sign-off of the screens by the user, 2026-12-08, before testing production. The numbers look right; design details are expected to be improved. Individual lines were not ticked one by one.
