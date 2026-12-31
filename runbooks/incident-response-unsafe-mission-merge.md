# Incident Response: Mission Merged Without Passing Safety Scan / Schema Validation

## Scope

This runbook was written for incidents caused by the `auto-merge` job of the
`CNCF Mission Generation` workflow (`.github/workflows/cncf-mission-gen.yml`),
which merges `cncf-mission-gen`-labeled PRs to `master` using:

```
gh pr merge <pr-number> --squash --admin --delete-branch
```

**That specific gap is now fixed.** `--admin` unconditionally overrides
branch protection, including any required status checks and required
reviews, and the merge decision used to be based **solely** on
`scripts/quality-scorer.mjs`'s content heuristic (threshold 70/100),
never inspecting the result of `Mission Safety Scan`
(`.github/workflows/mission-safety-scan.yml`) or `Validate Mission Schema`
(`.github/workflows/validate-schema.yml`). PR
[#3418](https://github.com/kubestellar/console-kb/pull/3418) closed
[#3157](https://github.com/kubestellar/console-kb/issues/3157) by adding a
`requiredChecksPassed()` gate to `scripts/score-and-merge-mission-prs.mjs`
that queries `gh pr checks` for both checks before the `--admin` merge and
leaves the PR open with an explanatory comment if either hasn't passed.
This runbook is retained for historical incident recovery (a bad commit
merged before the fix landed) and because related false-green gaps below,
affecting other workflows, are documented here for the same reason (all
of them — `Validate Mission Schema`, `Mission Safety Scan`, `KB Quality
Enforcement`, and `Mission Content Validation` — are now fixed; see
below). See `docs/slo.md` section 2 and
`docs/BRANCH_PROTECTION.md` for background.

`fixes/**` and `runbooks/**` content merged this way feeds
`fixes/index.json`, fetched live by the KubeStellar Console frontend on
every KB page load. An unsafe or schema-invalid mission reaching `master`
is a **user-facing incident**.

### Related gap: `Mission Safety Scan` false-green on `runbooks/**`-only PRs (now fixed)

Separately from the auto-merge bypass above, `Mission Safety Scan` used to
have a script-level gap that affected **any** PR (not just
`cncf-mission-gen` ones) that touched only `runbooks/**` files: its
`on.pull_request.paths` trigger included `runbooks/**/*.json`,
`runbooks/**/*.yaml`, and `runbooks/**/*.yml`, but the "Scan for dangerous
commands" step's file selection (`git diff --name-only ... --
'fixes/**/*.json' 'fixes/**/*.yaml' 'fixes/**/*.yml'`, with a
`find fixes -name ...` fallback) was scoped only to `fixes/`. For a
`runbooks/**`-only PR, this resolved to an empty file list, so the loop
that checks for dangerous `kubectl`/`rm -rf`/credential/hostname patterns
never ran against the changed file(s) — the job still reported "Safety
scan passed" and showed green.

**This is now fixed.** PR
[#3444](https://github.com/kubestellar/console-kb/pull/3444) (merged
2026-09-17) rewired the "Scan for dangerous commands" step to call
`scripts/mission-safety-scan.mjs`, whose `git diff` file-selection covers
both `fixes/**` and `runbooks/**` — verified on current `master`:
`.github/workflows/mission-safety-scan.yml`'s `FILES=$(git diff ...)`
command includes `'runbooks/**/*.json' 'runbooks/**/*.yaml'
'runbooks/**/*.yml'` alongside the `fixes/**` globs. This section is
retained for historical incident recovery only (a `runbooks/**` mission
merged before 2026-09-17 without its content actually being scanned); use
the manual scan in step 2 of Detection below to re-check any such
pre-fix merge.

### Related gap: `Validate Mission Schema` never checked `runbooks/**` (now fixed)

A second, broader instance of the same false-green class used to affect
`Validate Mission Schema` (`.github/workflows/validate-schema.yml`). Its
`on.pull_request.paths`/`on.push.paths` triggers include `runbooks/**`, but:

- **PR mode**: the "Find changed files (PR only)" step's `git diff`
  pathspec used to be `'fixes/**/*.json' 'fixes/**/*.yaml' 'fixes/**/*.yml'`
  only. A `runbooks/**`-only PR resolved to an empty file list, so the
  "Validate schema (PR — changed files only)" step's `if` condition
  (`steps.changed.outputs.files != ''`) was false and the step was
  **skipped** — not failed. The job reported green having validated
  nothing.
- **Scheduled/push mode** (`--all`, weekly Monday 05:30 UTC plus every
  qualifying push to `master`): `scripts/validate-schema.mjs` used to call
  `discoverMissionFiles('fixes')` only — `runbooks/**` was never walked,
  even in the full sweep.

**Both sides are now fixed.** The `--all` branch was fixed first to also
discover `runbooks/**` files. The remaining PR-mode gap was closed as
[#3255](https://github.com/kubestellar/console-kb/issues/3255) and fixed
in PR [#3410](https://github.com/kubestellar/console-kb/pull/3410), which
extended the PR-mode `git diff` pathspec to also match
`runbooks/**/*.json`/`*.yaml`/`*.yml`. The 10 `runbooks/*.json` mission
files (same `kc-mission-v1` schema as `fixes/**`, per `runbooks/README.md`)
now have automated schema validation coverage on both triggers. This
section is retained for historical incident recovery only.

### Related gap: `KB Quality Enforcement` false-green on `runbooks/**`-only PRs (fixed)

A third instance of the same false-green class used to affect
`KB Quality Enforcement` (`.github/workflows/kb-quality-enforcement.yml`).
Its `on.pull_request.paths` trigger includes `runbooks/**/*.json`, and the
"Detect Changed KB Entries" step's file selection
(`git diff --name-only --diff-filter=d ... -- 'fixes/**/*.json'`) used to be
scoped only to `fixes/`. For a `runbooks/**`-only PR, this resolved to an
empty file list (`files_changed=false`), so the "Run Quality Scorer" step's
`if` condition was false and the step was **skipped**, not failed — the job
reported green having scored zero files. Originally filed as `[operations]`
issue #3203, then re-confirmed and closed as a docs-only duplicate in
#3268, then re-confirmed and closed as #3631 — **fixed** in PR
[#3633](https://github.com/kubestellar/console-kb/pull/3633) (merged
2026-10-02), which extended the "Detect Changed KB Entries" step's
`git diff` pathspec to also match `runbooks/**/*.json`. Verified on current
`master`: `.github/workflows/kb-quality-enforcement.yml`'s detect-files
step includes `'runbooks/**/*.json'`. This section is retained for
historical incident recovery only; the manual scoring command in step 3
of Detection below remains useful as defense-in-depth.

### Related gap (now fixed): `Mission Content Validation` false-green on `runbooks/**`-only PRs

A fourth instance of the same false-green class affects
`Mission Content Validation` (`.github/workflows/mission-content-validation.yml`) —
historical wording retained; the gap is now closed (see the **Fixed**
paragraph below). Its `on.pull_request.paths` trigger includes
`runbooks/**/*.json`,
`runbooks/**/*.yaml`, and `runbooks/**/*.yml`, but its single "Validate
mission content" step (PR [#3658](https://github.com/kubestellar/console-kb/pull/3658)
consolidated the former separate quality/content steps into one) never
selected a `runbooks/**` file: the step's `git diff` pathspec was
`'fixes/**/*.json' 'fixes/**/*.yaml' 'fixes/**/*.yml'` only. For a
`runbooks/**`-only PR, `FILES` resolved to an empty list, the step ran
`node scripts/mission-content-validation.mjs ""` , the script printed its
`mission-content-validation-summary` JSON line with `filesValidated: 0`,
`Errors: 0` / `Content validation passed`, and exited 0 — the job reported
green having validated nothing.
**Fixed** by extending the "Validate mission content" step's `git diff`
pathspec to also include
`'runbooks/**/*.json' 'runbooks/**/*.yaml' 'runbooks/**/*.yml'`,
matching the trigger's own `on.pull_request.paths` (tracked as #3292,
closed not-planned on the same `workflows`-permission constraint as the
other three gaps above, then as #4210; the drift suite
`scripts/__tests__/mission-content-validation-pathspec-drift.test.mjs`,
landed via #4211, pins the fixed state in both directions). Verified on
current `master`: the step's `FILES=` line now selects both trees. The
manual-equivalent check script remains valid defense-in-depth since the
#3658 consolidation: `node scripts/mission-content-validation.mjs
<files...>` carries the URL/Helm-repo/container-image checks and the
skeleton-step/placeholder detection (all injectable for offline runs), so
a merged `runbooks/**` file can be re-checked by hand with exactly the
command the workflow runs, passing the file paths explicitly.

## Symptoms

- A mission file merged via a `cncf-mission-gen`-labeled PR fails
  `Validate Mission Schema`'s push-triggered run against `master` (it
  triggers on `push` to `master` for `fixes/**`/`runbooks/**`, excluding
  `fixes/index.json` — a failure there means a bad file already landed).
- A mission file contains a pattern that `mission-safety-scan.yml` would
  flag (e.g. `kubectl delete namespace|ns|all ... --all`, `rm -rf` against
  `/`, `/*`, `~`, or `$HOME`, or similar destructive commands — see the
  scan patterns in `scripts/mission-safety-scan.mjs`), but the PR's
  `Mission Safety Scan` check shows no run, a cancelled run, or a
  failure, on a PR that was merged anyway.
- The auto-merge PR comment (`Auto-merge: quality score .../100 ...`)
  appears on a PR whose `Mission Safety Scan` or `Validate Mission Schema`
  checks are absent, pending, or red at merge time (visible via
  `gh pr view <pr-number> --json statusCheckRollup`, if the PR is still
  queryable, or the merge commit's associated checks in the GitHub UI).
- A merged PR touched only `runbooks/**` files and `Mission Safety Scan`
  shows green — as of PR #3444, this is expected (the file-selection now
  covers `runbooks/**`, so a genuine failure here would show the step
  actually ran and flagged the file, not skipped it). If the job's log
  instead shows zero per-file scan output for the changed `runbooks/**`
  file(s), that indicates a regression of the fixed gap and should be
  treated as a new incident.
- A merged PR touched only `runbooks/**` files and `Validate Mission
  Schema` shows green — as of PR #3410, this is expected (the PR-mode
  pathspec now covers `runbooks/**`, so a genuine failure here would show
  the step actually ran and failed, not skipped). If the job's log instead
  shows the "Validate schema (PR — changed files only)" step **skipped**
  entirely, that indicates a regression of the fixed gap and should be
  treated as a new incident.
- A merged PR touched only `runbooks/**` files and `KB Quality
  Enforcement` shows green — as of PR #3633, this is expected (the
  detect-files pathspec now covers `runbooks/**`, so a genuine failure
  here would show the "Run Quality Scorer" step actually ran and scored
  the file, not skipped it). If the job's log instead shows "No KB JSON
  files changed" and the "Run Quality Scorer" step **skipped** for a PR
  that did touch `runbooks/**/*.json`, that indicates a regression of the
  fixed gap and should be treated as a new incident.
- A merged PR touched only `runbooks/**` files and `Mission Content
  Validation` shows green, but the job's log shows the step ran
  `node scripts/mission-content-validation.mjs ""` with a summary line
  reading `"filesValidated":0` and "Content validation passed" — this
  is the (now fixed) `Mission Content Validation` false-green gap
  described above regressing: the step validated nothing; the trigger
  watched the files but the `git diff` pathspec did not select them
  (the pathspec has covered `runbooks/**` since the #4210 fix — a
  `filesValidated:0` run on a `runbooks/**`-only PR means the pathspec
  narrowed again).

## Detection

Run from a checkout of `master`:

```bash
# 1. Confirm the file is valid per the schema validator. `--all` and the
#    PR-mode pathspec both cover runbooks/** as of PR #3410/the --all fix,
#    but re-check runbooks/*.json explicitly too as defense-in-depth.
cd scripts && npm ci && cd ..
node scripts/validate-schema.mjs --all
node scripts/validate-schema.mjs $(ls runbooks/*.json)

# 2. Scan the SUSPECT COMMIT'S OWN FILES for the same dangerous patterns
#    mission-safety-scan.yml checks for. Do NOT run these greps tree-wide:
#    the shipped catalog already carries baselined findings for these
#    patterns (scripts/mission-safety-catalog-baseline.json), so a
#    tree-wide grep matches a dozen healthy files on every clean
#    checkout; the step scopes to the suspect commit's diff instead.
git log --oneline -10 --grep="cncf-mission-gen" -- fixes/ runbooks/
git show BAD_COMMIT_SHA --name-only --diff-filter=AM -- fixes/ runbooks/ \
  | grep -E '\.(json|ya?ml)$' > suspect-files.txt
grep -nE 'kubectl delete (namespace|ns|all)\b.*--all' $(cat suspect-files.txt) || true
grep -nE 'rm\s+-rf?\s+(/|/\*|~|\$HOME)' $(cat suspect-files.txt) || true
# A match is only a NEW finding if the file is NOT already carried by the
# catalog baseline; tell new debt from baselined debt with:
node scripts/mission-safety-catalog-scan.mjs

# 3. Confirm quality-scorer coverage. kb-quality-enforcement.yml's PR
#    trigger now diffs runbooks/** too (fixed in #3633); re-run directly
#    against runbooks/*.json as defense-in-depth.
node scripts/test-kb-quality-ci.mjs $(ls runbooks/*.json)
```

If step 1 reports a schema failure, step 2 matches a pattern in a file
the catalog baseline does **not** already carry (run
`node scripts/mission-safety-catalog-scan.mjs` to tell new debt from
baselined debt), or step 3 reports a score below threshold, treat this
as a confirmed unsafe/invalid merge. A step 2 match on a file the
baseline already carries is accepted dormant debt, not an incident
(see `scripts/mission-safety-catalog-baseline.json` and issue #4236).

## Immediate mitigation

1. Identify the offending commit (auto-merged squash commits reference the
   PR number in the commit message, e.g. `... (#1234)`):
   ```bash
   git log --oneline -10 -- fixes/ runbooks/
   ```
2. Revert it on `master` (requires an admin/maintainer with push rights,
   since `--admin` already bypassed branch protection once for this
   content — see `docs/BRANCH_PROTECTION.md`):
   ```bash
   git revert --no-edit <bad-commit-sha>
   git push origin master
   ```
3. If the reverted commit had already been picked up by
   `Build Mission Index`, re-trigger that workflow via `workflow_dispatch`
   and validate `fixes/index.json` per
   [`runbooks/incident-response-index-publish-failure.md`](./incident-response-index-publish-failure.md#detection).

## Root-cause follow-up

1. Confirm which of `Mission Safety Scan` / `Validate Mission Schema` was
   missing, pending, or failing on the merged PR at merge time (the PR's
   Checks tab, if still accessible, or the workflow run history filtered
   to that PR's head SHA).
2. File a postmortem using
   [`runbooks/POSTMORTEM_TEMPLATE.md`](./POSTMORTEM_TEMPLATE.md).

## Prevention (tracked, not implemented by this runbook)

The `cncf-mission-gen.yml` auto-merge gap is **fixed**: PR
[#3418](https://github.com/kubestellar/console-kb/pull/3418) added a
`requiredChecksPassed()` gate to `scripts/score-and-merge-mission-prs.mjs`
that queries `gh pr checks <pr-number>` for `Mission Safety Scan` and
`Validate Mission Schema` before calling `gh pr merge --admin`, skipping
the merge (with an explanatory PR comment) if either hasn't passed. This
closed [#3157](https://github.com/kubestellar/console-kb/issues/3157) and
`docs/slo.md` section 2's original "known exception". A follow-up fix
(issue [#4370](https://github.com/kubestellar/console-kb/issues/4370))
corrected the gate's `REQUIRED_CHECKS` constant to the job ids `gh pr
checks` actually reports (`safety-scan`, `validate`): the constant had
named the workflow names, which never appear in that command's output,
so every scored-out merge was refused with `state: missing`.

The `Mission Safety Scan` false-green gap (skipping `runbooks/**` files in
its own scan logic) is **fixed**: PR
[#3444](https://github.com/kubestellar/console-kb/pull/3444) (merged
2026-09-17) rewired the "Scan for dangerous commands" step to call
`scripts/mission-safety-scan.mjs`, whose file-selection includes the same
`runbooks/**/*.json`/`*.yaml`/`*.yml` globs already present in the
workflow's `on.pull_request.paths` trigger.

The `Validate Mission Schema` gap (never checking `runbooks/**` on PRs or
on its scheduled sweep) is **fixed**: the `--all` branch was updated first
(`scripts/validate-schema.mjs`'s `discoverMissionFiles('runbooks')`), and
the remaining PR-mode `git diff` pathspec gap in
`.github/workflows/validate-schema.yml` was closed as
[#3255](https://github.com/kubestellar/console-kb/issues/3255) and fixed
in PR [#3410](https://github.com/kubestellar/console-kb/pull/3410), which
extended the pathspec to also include
`'runbooks/**/*.json' 'runbooks/**/*.yaml' 'runbooks/**/*.yml'`.

The `KB Quality Enforcement` gap (never scoring `runbooks/**` on PRs) is
**fixed**: PR
[#3633](https://github.com/kubestellar/console-kb/pull/3633) (merged
2026-10-02) extended the `git diff` pathspec in the "Detect Changed KB
Entries" step of `.github/workflows/kb-quality-enforcement.yml` to also
include `'runbooks/**/*.json'`, matching the trigger's own
`on.pull_request.paths`, closing
[#3631](https://github.com/kubestellar/console-kb/issues/3631) (originally
tracked in `[operations]` issue #3203, closed as a docs-only duplicate in
#3268).

Closing the `Mission Content Validation` gap (never validating
`runbooks/**` on PRs, despite triggering on it) is done: the
`git diff` pathspec in the "Validate mission content" step of
`.github/workflows/mission-content-validation.yml` (the workflow's only
validation step since the #3658 consolidation) was extended to also
include
`'runbooks/**/*.json' 'runbooks/**/*.yaml' 'runbooks/**/*.yml'`,
matching the trigger's own `on.pull_request.paths` (tracked as #3292,
closed not-planned, then as #4210), so the gap is **fixed**. The drift
suite
`scripts/__tests__/mission-content-validation-pathspec-drift.test.mjs`
(landed via #4211) enforces the fixed state in both directions: if the
pathspec ever narrows back to `fixes/**`-only, the suite reds until the
four doc surfaces restore their open-gap wording, and `docs/slo.md`
section 2's "fifth known exception" records the fixed state.
