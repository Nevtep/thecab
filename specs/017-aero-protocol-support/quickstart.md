# Quickstart: manual sign-off

Run from `apps/web`: `pnpm dev`. Voted pools and the concentrated gauge withdraw fix need a new analysis run first.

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
| Settings / Landing | Protocol copy says Aero | [ ] |

## Same entity, same value

- [ ] Pick one open deposit, one pool and one strategy and compare Overview, Pools, Deposits, Strategies and Rewards.
