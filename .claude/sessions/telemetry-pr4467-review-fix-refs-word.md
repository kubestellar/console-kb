# Session: PR #4467 review fix - the Refs-not-Closes word

Date: 2026-12-25 (~18:40-18:55Z). Branch
`telemetry/pr-verifier-summary-script` (local pr4467), head 6c1bd058,
PR #4467, review-fix pass 1 of 6.

## The finding (intent-alignment, medium)

The PR body opened with `Fixes #4466`, but this PR lands only the
script half - the workflow half (Prevention spec 22) stays on #4466
(its acceptance boxes 2 and 3 unchecked, and this PR's own
`pr-verifier-summary-wiring-doc-drift.test.mjs` records
`SUMMARY_STEP_INVOKE = false`). GitHub's closing keywords are
file-blind, so the merge would auto-close the tracker and leave the
workflow half's exact YAML readable only inside a closed issue - the
#3980/#4030/#4063 class CONTRIBUTING.md:393-399 wrote the rule for.
Verified live: the PR's `closingIssuesReferences` listed #4466.

## What was fixed (no code change; the finding is PR-body metadata)

1. **The body edit**: `Fixes #4466 (the finding; ...)` ->
   `Refs #4466 (the finding; the workflow half remains there and
   needs a workflows-capable lane)` - the exact wording the finding
   and CONTRIBUTING prescribe, applied through
   `gh api .../pulls/4467 --method PATCH` (the byte-identical
   body-restore shape the docs-7830/kb-4104 precedent uses). The
   `<!-- hive:issue-link-fixed -->` relay marker dropped with the
   rewrite it tagged; `closingIssuesReferences` verified empty twice
   (REST + GraphQL) after the edit.
2. **The relay constraint recorded on #4466** (the finding's
   conditional): a comment on the tracker states that the opening
   relay rewrote the submitted `Refs` into `Fixes` when it bound the
   PR (the marker was in the live body), that the body has been
   restored, and that a maintainer should expect to reopen #4466 at
   merge if the relay re-attaches the keyword - plus the durable
   spec homes (runbook spec 22, the `SPLIT_HALVES` tracker guard) so
   the YAML stays reachable either way. Posted 18:52Z.

## Why the relay rewrite is the real cause

The submitted body already said the workflow half remained; the relay
upgraded the citation to a closing keyword when it linked the PR to
the tracker (the marker was its signature). The fix therefore had to
be the post-open verification CONTRIBUTING's rule implies: check
`closingIssuesReferences` after `hive-open-pr`, not only the drafted
text. This session note records that the check is now part of this
PR's own history.

## Verification

- Body line 7 reads `Refs #4466 (the finding; the workflow half
  remains there and needs a workflows-capable lane)`.
- `closingIssuesReferences` empty (both API surfaces), issue #4466
  OPEN, PR #4467 OPEN/MERGEABLE.
- No repo file changed semantics; the only tree change is this note.

## Pass 2 (2026-12-26, ~01:55Z): the same keyword, one channel over

The follow-up review (correctness, medium) found the closing
keyword riding this PR through the **commit-message channel**: this
note's own introducing commit said, mid-prose on its line 4, the
bare keyword-reference pair `Fixes` + `#4466` - the exact grammar
GitHub parses out of every commit message merged to the default
branch (github/docs, "Linking a pull request to an issue using a
keyword"), so a merge commit, a squash (`squash_body=COMMIT_MESSAGES`),
or a rebase would each have carried it into master's history and
auto-closed the tracker. The pass-1 verification above checked only
the PR body; GitHub's referenced-events on #4466 already showed both
head commits parsed against the tracker.

Fix: the head commit was amended in place (author, tree, and parent
unchanged - the diff is the message only), rewording line 4 to
describe the keyword without being one ("a live closing keyword on
#4466", the finding's own suggested shape) and rewording the
pass-1 body's remaining `into Fixes` phrase the same way. The tree
is untouched - per the finding, file contents do not auto-close
issues (only PR/issue text and commit messages merged to the
default branch do), so this note's quoted examples keep their words
on purpose: they are the record of what was wrong.

Verification: `git log --format=%B` on the amended head contains no
`keyword + reference` pair (checked against GitHub's grammar
keyword list); issue #4466 still OPEN (state_reason `reopened`, the
14:02Z reopen after the 14:01Z mis-close); PR #4467 OPEN/MERGEABLE;
`closingIssuesReferences` still empty after the force-push.
`Hive-Fix-Attempt: 2/6` rides the amended commit (the amend is this
pass's fix commit; rework metrics count the attempt, not the
original's number).
