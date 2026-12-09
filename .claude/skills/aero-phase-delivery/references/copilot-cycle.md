# One Copilot review cycle

Running this skill authorizes, on the phase PR only: push, open the PR, request Copilot, reply to and resolve threads.

1. Check the PR is still open (`gh pr view <n> --json state`). If merged, stop and tell the user.
2. Request: `gh pr edit <n> --add-reviewer @copilot`.
3. Wait with one background command that exits when a Copilot review exists for the head commit. Do not poll in the foreground.
4. Read the review body and every unresolved thread, including replies written by the user. A user comment on a finding is input to the triage.

   ```bash
   gh api graphql -f query='{repository(owner:"Nevtep",name:"thecab"){pullRequest(number:N){reviewThreads(first:100){nodes{id isResolved comments(first:20){nodes{databaseId path line author{login} body}}}}}}}'
   ```

5. Triage each finding against the specs, the verified Aero contract sources and the rule that Aerodrome history computes as before:

   | Verdict | Action |
   |---|---|
   | Valid | RED test, root-cause fix |
   | Invalid or unreachable | Show the evidence in the reply |
   | Product call or out of scope | Ask the user; record it where it belongs |

6. Extra audit: look for the same class of defect elsewhere and for regressions from the fixes. Fix what is found.
7. Run the checks, commit, push.
8. Reply to each thread in English with the commit, then resolve it (`addPullRequestReviewThreadReply`, `resolveReviewThread`).
9. Log the cycle in the ODD doc: findings, verdicts, commit.

After 5 cycles, stop even with open findings and report them.
