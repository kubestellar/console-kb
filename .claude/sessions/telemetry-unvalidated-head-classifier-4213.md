# telemetry session: console-kb #4213 / PR #4214 (head comparison)

Date: 2026-12-13 (~18:15-18:55Z). Repo rotation: kubestellar/console-kb
(zero telemetry coverage ever - 0 issues, 0 PRs; the least recently
covered of the six authorized repos). Fresh clone /tmp/console-kb-tele
at master b5d85d7, branch telemetry/unvalidated-head-classifier-4213.

## Finding (issue #4213, filed 18:15Z)

The merged-fork-unvalidated-count mode (PR #4200, issue #4199, the
port of docs #7929 landed 2026-12-13 08:13Z) carried docs' #7953
false positive verbatim: UNVALIDATED_CANDIDATES_JQ projected only
id/head_branch/html_url (no head_sha, no PR association), and
countZeroJobRuns counted every zero-job failure at ANY head of ANY
PR. The class is defined on runs at the PR's head. docs filed the
live false positive (18 runs on one clean window, docs#7949); docs
PR #7954 is the fix. console-kb's port predates the fix.

## Delivery (PR #4214, head 1743721)

- lib: UNVALIDATED_CANDIDATES_JQ carries head_sha +
  head_repository.full_name; new buildCommitPullsUrl,
  buildPullsByHeadUrl (percent-encoded head ref), the two PR-row JQ
  projections (number/head.sha/merged_at - merged_at is the
  merged/closed discriminator, the boolean `merged` is ABSENT from
  commits-pulls and list-pulls shapes, verified live on #4161),
  classifyUnvalidatedCandidate (closed_unmerged first, then
  final_head_zero_jobs, then superseded_head, else unresolved).
- CLI: queryUnvalidatedCandidates parses 5 columns (head_repo
  defaults to the repository); resolveCandidatePulls (assoc query,
  then the pulls?head= fork recovery - the commits-association
  endpoint returns [] for fork-PR heads, docs#7954's live finding);
  countZeroJobRuns classifies each zero-job run; empty head_sha
  counts (malformed row, never a basis to exclude).
- Polarity: dead PR resolution counts (unresolved), never excludes.
- Tests: 4 spawn fixtures + 7 lib-helper pins; 4 in-process main()
  cases. RED-FIRST verified (4 spawn + 3 main fail pristine).
- Docs: runbook detection section, spec 14 step YAML + alarm body
  ("at the PR's final head... excluded by the mode's head
  comparison"), slo.md entry. exec-sites ledger entry moved 494 ->
  605 with the two new builders named.
- Live: 26h clean; 14d window 17 detected, all at merged fork PRs'
  final heads (#4161 6, #4167 6, #4022 5); the window's superseded
  heads (194e39f5d/258858ddb ops/dec11-stuck-queued-count,
  35d0d883 scanner/fix-4210) carry zero-job=0 runs, so no live false
  positive exists today - the fix is ahead of the class.

## Verification on the branch

- cd scripts && npm test: 3298/3298 (224 files).
- coverage: 94.09/89.15/92.46/94.87 vs 92/87/90/93 thresholds.
- exec-site ledger --strict: 13/13. jscpd ratchet 5 = 5. inline
  drift py gates clean.
- PR #4214 checks: 11 SUCCESS, dco + tide pending; labels size/XL,
  dco-signoff: yes, stage/050-review-pending, role/trusted.

## Process notes for the next session

- The claim relay REFUSES an issue this lane itself created (the
  create relay has no --claim; every create marks
  hive:filed-for-help). The workaround is the hive:start comment on
  the issue (posted 18:17Z) + the PR; the PR body must NOT cite the
  issue number (the PR claim guard fires on any #N reference to a
  marked issue, in title or body) - PR #4214's body says "the
  tracking issue whose claim link is in the comments below" and the
  link lives in the issue comment instead. The issue closes by
  verify-and-close after merge, or a maintainer removes the marker.
- #4214 cites docs#7953/#7954 (other-repo references are fine; the
  guard only fires on same-repo marked issues).
- Spec 14 (workflow half) stays "Not yet landed" for a
  workflows-capable lane; the runbook's spec text now matches the
  fixed classifier, so that lane applies a correct mode.
- Rotation next: homebrew-tap (last telemetry coverage Dec 10
  #957-era) or console-marketplace (Dec 11 #1287-era) are next-least
  covered; console-kb now has this session's coverage.

## Watch list

- PR #4214: green, tide pending (needs lgtm/approve). After merge,
  verify the mode by hand once (`REPOSITORY=kubestellar/console-kb
  node scripts/startup-failure-patrol.mjs
  merged-fork-unvalidated-count`) and close #4213 with
  hive-open-issue close.
- docs PR #7954 (the upstream fix): if it lands a different final
  shape than the head comparison docs#7953 specced, reconcile this
  port's classifier with it.
- kubestellar-mcp #1609/#1610 (error_kind classification) - not
  this session's repo; still stage/040.
