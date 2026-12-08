---
name: aero-phase-delivery
description: "Trigger: arrancar/continuar una fase, next phase, fase N del plan Aero. Deliver a migration phase with ODD, audit, PR and Copilot review cycles."
license: Apache-2.0
metadata:
  author: "Nevtep"
  version: "1.0"
---

## Activation Contract

Run when the user asks to start, continue or close a phase of `docs/aero-migration/`.

## Hard Rules

- The user merges. Never merge, never push to `main`. Phase PRs target `aero-migration`.
- Authority order and "no invented heuristics": `AGENTS.md`. Missing evidence stays `unresolved` or partial.
- Aero-only scope. Fix root causes; no patch on patch.
- Live state reads the chain; history reads the analysis.
- Verify before claiming: check which table a screen reads and whether code has callers. A user report is reproduced before it is dismissed.
- Product decisions are the user's: ask one at a time. Keep doing unblocked work.
- Out-of-scope findings are written into the phase document that owns them, not fixed.
- Report what was not run. Never call a partial requirement met.
- No AI attribution in commits or PRs.
- Data, secrets and network limits: `references/safety.md`.

## Decision Gates

| Situation | Action |
|---|---|
| Previous phase PR not merged | Stop and ask |
| Phase branch exists | Resume from `odd/tasks/` and Engram |
| Phase needs a subagent (independent verifier, parallel writers) and the user has not allowed it | Ask once, before it is needed |
| Finding or requirement conflicts with the spec | Spec wins; tell the user |
| Task would change stored data or drop a table | Write the migration; the user runs it |

## Execution Steps

1. **Start.** Fetch; branch `aero/fase-<n>-<slug>` from `origin/aero-migration`.
2. **Plan.** Read the phase doc, its linked specs and the "pendientes" it lists. Create `odd/tasks/aero-fase-<n>-<slug>.md` (ODD format) with every task and requirement quoted verbatim, and mirror it to Engram. List open user decisions.
3. **Build every task.** RED test first, then fix. One work-unit commit per task with tests and docs. Update the ODD doc after each.
4. **Audit.** Compare each `S#` and acceptance criterion with the code, not with the task list. Verdict per `S#`: met, partial, not met, with evidence. Fix gaps. Compare legacy output against the baseline; explain each difference.
5. **Check.** Run `references/checks.md`.
6. **Publish.** Push; open the PR (scope, out of scope, checks, not verified); update the phase doc.
7. **Review, at most 5 cycles:** follow `references/copilot-cycle.md`. Stop early when Copilot reports no open issues on the head commit.
8. **Close.** Report and hand the user the local test steps. Record their findings as new `S#` in the same ODD doc; fix only what they ask.

## Output Contract

Return: PR link and state; verdict per `S#`; review cycles used and result; checks run and not run; open user decisions; follow-ups and where each was recorded.

## References

- `references/checks.md`
- `references/copilot-cycle.md`
- `references/safety.md`
