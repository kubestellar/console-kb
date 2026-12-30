# Incident Response: Scheduled/Publish Workflow Job Failure — part 2

<!-- Part 2 of the split runbook (#4145): the push-triggered Fuzzing/Scripts Tests incident class. Index: ./README.md -->

## Incident class: push-triggered `Fuzzing`/`Scripts Tests` failures raise no alert (three causes: the merge-race red flash, the coverage-threshold dip, and the exec-site ledger line drift)

### Cause A: the merge-race red flash

A mission merge that adds a `fixes/**/*.json` file lands on `master`
without a regenerated `fixes/index.json`: the merge commit itself does not
touch the index, and `.github/workflows/build-index.yml` (triggered by the
same push) regenerates and pushes it seconds later. But `Fuzzing`
(`fuzz.yml`) and `Scripts Tests` (`scripts-tests.yml`) also run on that
same push, with no `paths:` filter, checking out the merge tree before the
regenerated index exists. `runbook-catalog-invariants.test.mjs`'s
"every shipped fixes/**/*.json is registered in the index" invariant is
deliberately enforced on `push` (skipped only on `pull_request`, #3900/#3982)
precisely because a stale index on master is a real regression, so the
merge-commit run fails it. The auto-index commit that follows uses
`GITHUB_TOKEN`, which by design does not re-trigger push workflows, so
no later push run turns that SHA green: the merge commit's `Fuzzing` and
`Scripts Tests` runs stay red forever while the very next push run (on a
tree that includes the regenerated index) is green.

### Cause B: a coverage-threshold dip (first seen 2026-12-05, NOT a race)

The same two workflows fail the same `npm test` step for a second,
unrelated reason: `scripts/vitest.config.mjs`'s global coverage
thresholds. Any merge that lowers the suite's aggregate branch coverage
below 84% reddens both workflows on the merge commit, deterministically,
even though no mission file and no index is involved. The first verified
instance is PR #4022 (the `solutions/` catalog removal): deleting eight
`MALICIOUS_ALLOWLIST` entries and the 48-line
`scan-pr-solutions-baseline.test.mjs` that exercised them dropped the
branch ratio from 84.11% (merge `d202e47e`, green) to 83.97%, and all
four push runs on the next two master merges failed the vitest gate with
`ERROR: Coverage for branches (83.97%) does not meet global threshold
(84%)` - the branch floor at the time; it was re-baselined to 87% on
2026-12-09, then to 89% on 2026-12-22, then to 91% on 2026-12-30 (issue
#4123's staleness ratchet, measured baseline minus the
stale-tolerance slack; the 2026-12-30 re-baseline is issue #4539). The PR's
own checks never ran (see the detection note below), so
nothing caught the dip before it reached `master`. The third merge
(`65f7b7a8`, PR #4024's in-process test additions) lifted the ratio back
to 84.07% and the next push runs went green - a self-heal by luck of
merge order, not by design, and one that leaves the master margin above
the floor at 0.07 points.

### Cause C: exec-site ledger line drift racing a gate's own landing (first seen 2026-12-05, NOT a race, NOT a coverage issue)

The same two workflows can fail for a third reason with a different
signature: `.github/exec-sites.txt` pins every reviewed subprocess call
site to an exact `file:line` position, and any merge that inserts lines
above a ledgered site moves it without touching the site itself. The
`check-exec-sites-ledger` ratchet (unit tests plus the
`scripts/ exec-site ledger` job) then reports the moved site as missing
and the old line as stale, reddening both test workflows on the merge
commit. The first verified instance raced the gate's own introduction:
PR [#4011](https://github.com/kubestellar/console-kb/pull/4011) (the
ledger gate) merged at 2026-12-05T00:40:13Z, and PR
[#4016](https://github.com/kubestellar/console-kb/pull/4016) merged two
minutes later at 00:42:11Z with `validateProbeUrl` inserted above both
`execFileSync` sites in `scripts/mission-content-validation.mjs`, moving
them from lines 162/206 to 200/244. #4016's branch predated #4011, so
its PR CI ran at 00:15:28Z against a base with no ledger gate and was
green; the drift surfaced only on the post-merge push run
(`Scripts Tests` 47456284809 and `Fuzzing` 47456284840 on merge
`f57bec50`, both failing at 00:42:56Z, alongside the
`scripts/ exec-site ledger` job's own failure). Master stayed red for 44
minutes until the 01:26:16Z push on `821f07a` (PR #4015 carrying the
re-pin) went green; #4017 carried the same fix. Recorded at the time
only in closed issue #4018 and the fix PR bodies - not in this runbook's
incident class, which is why this row exists now.

**Why cause C is neither cause A nor cause B**: no mission file and no
index change is involved (not A), the aggregate coverage ratios are
healthy (not B), and every test passes except the two ledger ratchets
(2,466 of 2,469 in the first instance, the one expected fail aside). The
race discriminator is irrelevant (no orphans) and the coverage floor is
irrelevant (no `ERROR: Coverage` line). The distinguishing log lines are
the ledger assertions: `expected [ { …(2) }, { …(2) } ] to deeply equal []`
naming `scripts/<file>:<line>` keys, or the job-level
`scripts/ exec-site ledger` reporting `N missing, N stale`.

**Why cause C can bypass PR CI entirely**: a PR is only tested against
the workflows its branch contains. When a gate lands on master after a
branch's checks ran (two minutes, in the first instance), the branch's
green state says nothing about the merged tree, and nothing re-runs the
PR's checks against the new base before the merge. The same shape as
cause B's first-time-fork hold, with the opposite mechanism: there the
checks never ran at all, here they ran against a base that lacked the
gate that would have caught the change. Any PR that moves lines above a
ledgered exec site after a rebase gap carries this risk; the
`--strict` ledger run (`cd scripts && node check-exec-sites-ledger.mjs
--strict`) is the pre-push check that catches it in seconds.

**The alert does not see any of this.** `scheduled-workflow-failure-issue.yml`'s
gate fires on `conclusion == 'failure'` only when
`event == 'schedule'` or the name-based `Build Mission Index` case applies;
a push-triggered `Fuzzing`/`Scripts Tests` failure matches any cause's
runs identically. The contrast is the same workflow failing on its daily
schedule, which pages within minutes (#3905, 2026-11-06). Verified instances
(all with `event: push` on the merge commit, all silent, all self-healed on
the next push):

| Date (UTC) | Failed push runs | Failing invariant | Orphaned mission file(s) | Self-heal |
|------------|------------------|-------------------|--------------------------|-----------|
| 2026-11-08 01:50 | Fuzzing 42436009787 (run 20b538b0, PR #3906) | orphan-index (cause A) | `openyurt-2559-...` | auto-index commit, next push green |
| 2026-11-09 16:39 | Fuzzing 42657060621 (run b02923b5, PR #3912) | orphan-index (cause A) | `falco-0-42-1-...` | same |
| 2026-11-10 06:57 | Fuzzing 42771970250 (run d140fcd1, PR #3923) | orphan-index (cause A) | `litellm-...-oauth-accounts-...` | same |
| 2026-11-10 20:33 | Fuzzing 42896397569 (run e601c07f, PR #3926) | orphan-index (cause A) | `open-policy-agent-opa-...-tls-...` | same |
| 2026-11-11 06:54 | Fuzzing 42975653598 (run 51c7f397, PR #3931) | orphan-index (cause A) | `headlamp-3979-...` | same |
| 2026-12-04 03:39-03:40 | Fuzzing 47260819090 + 47260942071 (merges of #3956/#3957) | orphan-index (cause A) | `argo-workflows-5037-ui-dark-mode.json`; `keycloak-55293-...` | auto-index commits 58594897..41aad602, next push green |
| 2026-12-04 09:15-09:19 | Fuzzing 47304791351 + 47304958502 + 47305417340 (merges of #3955/#3974/#3954) | orphan-index (cause A, 2 runs); slo generated-count split (1 run, pre-#3982 scoping) | `containerd-14485-...`; kyverno orphan; `1,702` vs `1,703` pin | same |
| 2026-12-04 19:38 | Fuzzing 47410367160 + Scripts Tests 47410367167 (merge 9005acb, PR #3994) | orphan-index (cause A) | `argo-14947-server-side-pagination-to-make-argocd-ui-a-rocket.json` | auto-index commit 0b33c82 at 19:38:24Z (13s after merge), next push run 47410703489 green |
| 2026-12-05 04:22 | Fuzzing 47478282436 + Scripts Tests 47478282443 (merge 0d5e70fc, PR #4022) | coverage threshold: branches 83.97% vs 91% (cause B; no orphan, no index change; 84% was the floor at run time - re-baselined 87% 2026-12-09, 89% 2026-12-22, 91% 2026-12-30 by #4123) | none | next merge 65f7b7a8 lifted branches to 84.07% (over the then-84% floor), next push runs green |
| 2026-12-05 04:23 | Fuzzing 47478371665 + Scripts Tests 47478371686 (merge 3b1b9543, PR #4028) | same coverage-threshold failure, same 83.97% (cause B) | none | same |
| 2026-12-05 00:42 | Fuzzing 47456284840 + Scripts Tests 47456284809 (merge f57bec50, PR #4016; `scripts/ exec-site ledger` job also failed) | exec-site ledger line drift: mission-content-validation.mjs 162/206 -> 200/244 (cause C; no orphan, no index change, coverage healthy, 2,466 of 2,469 tests passing) | none | PRs #4017/#4015 re-pinned the ledger lines; next green push 47461331044 on 821f07a at 01:26:16Z (44 minutes red) |

Every cause-A `Fuzzing` run above failed in its "Run scanner regression
test suite" step (`npm test`), the `runbook-catalog-invariants` orphan
assertion naming the just-merged mission file, and the corresponding
`Scripts Tests` push run on the same SHA failed identically where one
exists in the record. The two cause-B rows failed the same step at the
vitest global coverage gate instead (`ERROR: Coverage for branches
(83.97%) does not meet global threshold (91%)` - the floor since the
2026-12-30 re-baseline, issue #4123 (89% at the 2026-12-22 one, 87% at
the 2026-12-09 one, 84% at
the time of the run), with all 2,467 tests
passing and the full coverage table printed in the log - the suite is
healthy, the aggregate ratio is not. The floor has since been
re-baselined three times by the #4123 staleness ratchet: 87% on 2026-12-09,
89% on 2026-12-22 (measured 90.82% on `5910e79`, Scripts Tests run
51113793119), 91% on 2026-12-30 (measured 92.05% on `4cc3fd53`, Scripts
Tests run 52789045175; issue #4539). The cause-C row failed the two
ledger ratchet tests (`check-exec-sites-ledger.test.mjs`'s real-tree
assertions) plus the `scripts/ exec-site ledger` job, with the ledger's
own `2 missing, 2 stale` report as the discriminator - the suite is
healthy and the ledger was never wrong about what runs at the sites,
only the pinned line numbers went stale.

**Why cause A is a race, not a content regression**: the auto-index commit
lands seconds after the merge and contains exactly the missing index
entries; the next push run on that tree is green. The red merge-commit run
is the visible cost, the silent-alert part is the coverage gap.

**Why cause B is not cause A**: no mission file and no index change is
involved; the merge itself (deleting tested code and its tests) moved the
aggregate ratio below the floor. The race discriminator in
`runbook-catalog-invariants.test.mjs` is irrelevant here - there are no
orphans to classify. The fix is either restoring the lost coverage or
deliberately re-baselining the threshold (`scripts/vitest.config.mjs`'s own
"Ratchet upward in follow-up PRs" comment is the standing convention),
carried by the same PR that lowers the ratio, so the PR's own `Scripts
Tests` check fails before the merge instead of master's push run after it.

**Fixed (the false-red half of cause A)**: `runbook-catalog-invariants.test.mjs`'s
orphan invariant now distinguishes the race from real staleness before
failing. When orphans exist on a push run, it rebuilds the index in memory
from the same tree (`computeIndex()` exported by
`scripts/build-index.mjs`, read-only): if every orphan is a file the
rebuild indexes, the tree is internally consistent, the run logs a
`[orphan-index race]` classification naming the lagging files, and the
test passes. A stale index a regeneration would not fix (hand-edit,
dropped entries, an unparseable new file) still fails as before. This
removes the guaranteed red flash on every mission merge without weakening
the invariant's real coverage; the alert-gap half (the runs still being
red on the merge commit is invisible either way) is the workflow-file
spec below. Cause B has no code half to fix: it is a real gate doing its
job at the wrong point in the pipeline (post-merge on master rather than
pre-merge on the PR), which is what the alert-gap spec below exists to
surface. Cause C has no code half either, for the same reason: the
ledger's line pinning is the enforcement working as designed (a moved
site SHOULD fail CI until a maintainer re-reviews it); the defect is that
a branch can go green against a base that lacks the gate, so the
enforcement first runs post-merge on the merge commit. The alert-gap spec
below is what turns that first firing into a signal instead of 44 silent
minutes.

**Why the PR's own checks did not catch cause B (the 2026-12-05
instance)**: PR #4022's five `pull_request` runs (Scripts Tests 47473752679,
Fuzzing 47473752744, Copilot DCO 47473753245, Lint Workflows 47473752642,
CodeQL 47473752542) sat for 50 minutes with zero jobs created and no
check runs, concluding `failure` at 04:22:12Z - one second after the
merge. The PR was the author's first from a fork, where GitHub holds
workflow runs pending maintainer approval; approving the PR is a separate
action from approving its workflows. The PR merged on maintainer approval
(whose body records "Approval requirements bypassed by maintainer") while
the runs were still unapproved, so the branch never had a red
`Scripts Tests` check visible to the reviewer. When triaging a cause-B
recurrence, check whether the merging PR's own check state was real runs
or a zero-job hold; the two need different fixes (coverage restoration
vs. workflow-approval practice for first-time fork PRs).

**Why the PR's own checks did not catch cause C (the 2026-12-05
instance)**: PR #4016's `pull_request` runs were genuinely green - they
ran at 00:15:28Z against the branch's base `1b516b9`, which predated the
ledger gate by 25 minutes (#4011 merged at 00:40:13Z), so its
`Scripts Tests` run had no `exec-sites-ledger` job and its vitest suite
had no `check-exec-sites-ledger.test.mjs` (180 test files on the branch
vs 181 after the gate landed). Nothing re-ran the PR's checks against the
post-gate base before the merge at 00:42:11Z. The mechanism is the
mirror image of cause B's: there the checks never ran at all, here they
ran against a base that lacked the gate that would have caught the
change. When triaging a cause-C recurrence, compare the merging PR's
green check timestamps against the gate's merge time on master; a green
run that predates the gate it needed is this mechanism, and the fix is
the ledger re-pin, not the PR.

**Detection** (the manual fallback; the alert's gate could not see
push-event failures until spec 2 landed 2026-12-05 - a red master push
run of either test workflow now files a `workflow-failure` issue, with
cause-A race flashes classified away by the discriminator below and
cause-B firings treated as signal. The command remains the way to audit
a window the alert missed, or to triage a firing):

```bash
gh run list --repo kubestellar/console-kb --workflow fuzz.yml \
  --event push --limit 20 --json conclusion,headSha,createdAt,databaseId
gh run list --repo kubestellar/console-kb --workflow scripts-tests.yml \
  --event push --limit 20 --json conclusion,headSha,createdAt,databaseId
```

Triage any push `failure` by its log, not by its position in the table:

- If the log names an orphaned mission file in the
  `runbook-catalog-invariants` orphan assertion, it is cause A (benign
  after the false-red fix above); confirm the next-push successor run is
  green.
- If the log ends with `ERROR: Coverage for <metric> (...) does not meet
  global threshold`, it is cause B: read the `All files` row for the
  failing metric, compare against `scripts/vitest.config.mjs`'s
  thresholds, and either restore coverage or re-baseline the threshold in
  the next PR. A `failure` that persists on the successor run is a real
  regression in the suite, not this class.
- If the log shows the `check-exec-sites-ledger` assertions failing (an
  `expected [ ... ] to deeply equal []` naming `scripts/<file>:<line>`
  keys, or the `scripts/ exec-site ledger` job reporting `N missing, N
  stale`), it is cause C: a merge moved a ledgered exec site's line.
  Re-pin the entry in `.github/exec-sites.txt` to the site's current line
  (run `cd scripts && node check-exec-sites-ledger.mjs --strict` to list
  every drift) and keep or strengthen the `validator-refs` annotation -
  the site's guards did not change, only its position.

**Immediate mitigation**:

1. Confirm the auto-index commit landed for the failing merge (it lands
   within seconds under normal conditions; `Build Mission Index` failures
   page via the name-based alert arm, so its absence has its own signal).
   Cause A only.
2. Confirm the next push run on the successor commit is green. Nothing
   else to do for cause A. For cause B, a green successor means a later
   merge re-lifted the ratio; the margin data below still applies.
3. If a red merge-commit run blocks something downstream (a required
   check pinned to that SHA), re-run it after the auto-index commit lands
   (`gh run rerun <id>`); the tree the run checks out is the merge commit,
   so only the rerun-after-fix path applies. The invariants fix above
   makes this unnecessary going forward for cause A.
4. Cause B: compute the current margin before merging any PR that deletes
   tests or tested code (`cd scripts && npm test` prints the four
   percentages; the thresholds are in `scripts/vitest.config.mjs`). At
   2026-12-05 the master branch margin was 0.07 points (84.07% measured
   against the 84% floor), so a PR removing a handful of covered branches
   can silently cross it. If master is already red from cause B, the
   fastest repair is a follow-up PR that either restores the deleted
   coverage or re-baselines the threshold with the maintainer's consent.
   The margin has an upper bound too, added 2026-12-09 (issue #4123,
   after the thresholds went stale twice - #3359, #3935, then
   85/84/86/85 against a measured 93.33/88.79/91.15/94.1):
   `scripts/lib/ci-test-summary.mjs`'s `staleThresholdMetrics` names any
   metric whose measured total sits more than 2 points above its
   threshold, records it as `coverage_stale` in the `scripts-test-summary`
   line, and marks the step-summary row `ratchet stale` - warning-only
   for one release per the owner ruling, then enforced by flipping
   `ENFORCE_STALE_THRESHOLDS`. A `ratchet stale` marker means the bump,
   not a code fix: re-measure, raise the threshold to the new baseline
   minus ~2 points, and update the floor test's pins in the same PR.
5. Cause C: before merging any PR that edits a file listed in
   `.github/exec-sites.txt` (or that inserts lines above a listed site),
   run `cd scripts && node check-exec-sites-ledger.mjs --strict` on the
   rebased tree - it is seconds and reports every moved site. When a
   branch has sat open while master moved (especially after a gate landed
   or a large refactor merged), the rebase gap is exactly what the first
   instance exploited: the gate can be two minutes old and still miss the
   PR that needed it. If master is already red from cause C, the repair
   is the two-line re-pin (see the cause-C row's self-heal column; both
   #4017 and #4015 carried the identical fix, and whichever merges first
   wins the race).
