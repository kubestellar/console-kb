# Service Level Objectives: `kubestellar/console-kb`

This repository has no runtime backend of its own — no confirmed OTel/Prometheus/commercial
backend is wired up in this repo. Its user-facing product is the **published mission
catalog**: `fixes/index.json` on `master`, fetched live by the KubeStellar Console frontend
on every KB page load (see `scripts/build-index.mjs`, and `kubestellar/console#8148`, which
serves these index fields via `/api/missions/scores`). CI health on `master` for the
publish/validation pipeline is therefore the closest available user-facing signal, in the
same spirit as `kubestellar/homebrew-tap`'s `docs/slo.md` (formula CI health as SLI proxy).

No exporter or external data flow is added by this document — recommendations only.

## User-facing adoption signals (GA4, via kubestellar/console)

CI health is the closest signal queryable from *inside* this repository, but it is not the
closest user-facing signal that exists: the KubeStellar Console frontend emits a full GA4
event set for this repository's product, in another repository's property, and has since
spring 2026. The emitters live in
[`web/src/lib/analytics-events/missions.ts`](https://github.com/kubestellar/console/blob/main/web/src/lib/analytics-events/missions.ts)
in kubestellar/console; the events most relevant to this catalog are:

| GA4 event | Meaning for this repo |
|---|---|
| `ksc_fixer_viewed` | a KB fixer detail page was opened (`title`, `cncf_project` params) |
| `ksc_fixer_imported` | a KB fixer was imported into a Console (`title`, `cncf_project`) |
| `ksc_fixer_import_error` | an import of a KB fixer failed (`title`, `error_count`, `first_error`) |
| `ksc_fixer_link_copied` | a KB fixer share link was copied (`title`, `cncf_project`) |
| `ksc_fixer_search` / `ksc_fixer_search_done` | the fixer browser search was used (`cluster_connected` / `found`, `scanned`) |

`ksc_fixer_imported` is the closest thing this repository has to an install counter, and
`ksc_fixer_import_error` is a real user-facing quality signal for mission content: a fixer
that fails on import is broken regardless of whether `Validate Mission Schema` passed on
its PR. Two caveats keep them out of the SLI tables below:

1. **Access is owner-only.** Querying GA4 requires the console project's Google Analytics
   property access, which is not held by repository credentials; nothing in this
   repository's workflows can read these numbers. CI health remains the only adoption
   signal queryable from inside this repository.
2. **No targets here.** SLOs need a baseline; defining one against numbers no one in this
   repo can pull would be aspirational, so this section is a pointer, not a commitment.

The console-side field definitions (which event answers which adoption-metrics row, plus
the community-vs-generated author split this repo can compute locally from
`fixes/index.json`'s `author` fields, excluding the automation and placeholder
identities that are not external contributors (#4087): 18 community-authored missions from 3 authors,
9 owner-authored under a partner project's name, against 1,721 generated ones, ~1% community content) are mapped in
[kubestellar/console#25218](https://github.com/kubestellar/console/pull/25218)'s
`docs/ADOPTION-METRICS.md` update. A doc-drift test pins this section's claims to the
files that carry them (`scripts/__tests__/slo-ga4-adoption-signals-drift.test.mjs`).
The generated count is refreshed by automation (`build-index.yml` re-commits
`fixes/index.json` after every mission merge; `platform-install-gen.yml` regenerates it
4x daily), so the split pin is enforced on `pull_request` CI only — the one event
context where `docs/slo.md` and `fixes/index.json` both come from the same tree and a
human can refresh the doc in the same change (community count and author count still
pin on every event, since only human PRs can move them: automation authors every
mission it ingests as `KubeStellar Bot`). A push-triggered run after an automated
ingest therefore no longer reddens master on a number no PR carried
(#3980, same event-scoping pattern as `shouldEnforceOrphanIndexCheck()` in
`runbook-catalog-invariants.test.mjs`).

Closing the pull-side half of the same race is the tested refresh tool
`scripts/slo-prose-refresh.mjs` (issue #4363): it rewrites the one
`<N> generated ones` number above from the index with the same
author-default counting rule the pin applies, idempotently (no-op when the
prose already matches; no-op when the anchor sentence is absent, a reworded
doc the pin must catch rather than this tool paper over), pinned by
`scripts/__tests__/slo-prose-refresh.test.mjs` and registered in
`render-ci-step-summary.mjs`'s `KNOWN_EVENTS`
(`slo-prose-refresh-summary`). **Both halves have landed**: the script
half by PR #4366, and the workflow half (one line inside
`build-index.yml`'s `Commit and push index` step, plus `docs/slo.md`
staged beside `fixes/index.json` in the same commit, and the same
invocation in `platform-install-gen.yml`'s `Rebuild index` step with
`docs/slo.md` in its `Create PR` staging) is Prevention spec 20 in the
scheduled-workflow-failure runbook, applied 2026-12-20 by a
workflows-capable lane; the third index-committing workflow
(`cncf-install-gen.yml`) gained the same invocation 2026-12-21, so the
prose refresh runs on every auto-ingest all three workflows carry and
the window between such an ingest and the
next hand refresh can no longer redden a mission-adding PR. The run also
mirrors its record into `$GITHUB_STEP_SUMMARY` as the standard
two-column table (issue
[#4450](https://github.com/kubestellar/console-kb/issues/4450)): the
three auto-ingest workflows invoke the script inside their commit steps
and never pipe its log through the renderer, so the table the CLI
appends itself — from the same `SLO_PROSE_REFRESH_ROWS` the renderer's
registry entry reads, emit-before-table so the JSON line stays
grep-able — is the run's only Summary-tab surface, and a
`current`/`updated`/`input_error` run is distinguishable from the
Summary tab, not only from a raw log download. The by-hand
form still works from any checkout between runs
(`node scripts/slo-prose-refresh.mjs`).

**Third index-committing workflow, covered since 2026-12-21**: the
third workflow that rebuilds and directly commits a regenerated
`fixes/index.json` — `cncf-install-gen.yml`, whose `collect` job's
"Review: Rebuild index" step runs `node scripts/build-index.mjs` and
whose `auto-review` job's "Create PR" step stages `git add
fixes/cncf-install/ fixes/index.json docs/slo.md` — carries the same
refresh (`node scripts/slo-prose-refresh.mjs` before the staging),
landed by a workflows-capable lane, so the PR this workflow opens can
never carry an index/prose pair the drift pin reddens either (before
the landing, its PRs passed only through the drift pin's warn-and-pass
race escape, whose "the doc refresh lands with the branch's next
rebase" justification was false for an automation-authored branch no
rebase ever refreshes; last live full-path run without the refresh:
2026-10-21, run 39555180644, whose PR #3864 committed the regenerated
index with no `docs/slo.md`). The script's import chain is
node-builtin-only, so the auto-review job needs no `npm ci` to run
it. The wiring doc-drift suite
(`scripts/__tests__/slo-prose-refresh-wiring-doc-drift.test.mjs`) pins
`cncf-install-gen.yml`'s state — wired or deliberately unwired — so
the invocation, this paragraph, and the spec's third-workflow note
flip together (a revert of one without the others fails the suite).
Refs #4347 (folded finding).

## SLIs and SLOs

### 1. Index publish integrity

- **SLI**: `fixes/index.json` on `master` parses as valid JSON and its mission `count`
  matches the number of valid mission files under `fixes/**` and `runbooks/**`.
- **SLO**: 100% of commits to `master` leave `fixes/index.json` valid and in sync.
  Any bad publish is a confirmed incident (see
  [`runbooks/incident-response-index-publish-failure.md`](../runbooks/incident-response-index-publish-failure.md)),
  not a tolerated error budget — this file is read on every Console KB page load.
- **Source**: `Build Mission Index` workflow (`.github/workflows/build-index.yml`) run
  status, plus the manual detection commands in the incident-response runbook.

### 2. Mission content safety

- **SLI**: percentage of merged mission files (`fixes/**`, `runbooks/**`) that pass
  `Mission Safety Scan` (`.github/workflows/mission-safety-scan.yml`) and
  `Validate Mission Schema` (`.github/workflows/validate-schema.yml`) on their
  introducing pull request.
- **SLO**: 100% — `Mission Safety Scan` runs `on: pull_request` only, while
  `Validate Mission Schema` also runs on qualifying `push`es to `master`, weekly
  on schedule, and on dispatch (a post-merge full-tree backstop, not a merge
  gate); nothing merged by a
  human reviewer should bypass both (see `docs/BRANCH_PROTECTION.md`). **Formerly
  known exception, now fixed**: the `CNCF Mission Generation` workflow's
  `auto-merge` job (`.github/workflows/cncf-mission-gen.yml`) used to merge
  `cncf-mission-gen`-labeled PRs with `gh pr merge --admin` based solely on a
  content-heuristic quality score, without ever inspecting `Mission Safety Scan`
  or `Validate Mission Schema` results — closed as
  [#3157](https://github.com/kubestellar/console-kb/issues/3157) and fixed in
  PR [#3418](https://github.com/kubestellar/console-kb/pull/3418), which added a
  `requiredChecksPassed()` gate to `scripts/score-and-merge-mission-prs.mjs` that
  queries `gh pr checks` for both checks before allowing the `--admin` merge, and
  leaves the PR open with an explanatory comment if either check hasn't passed.
  Recovery steps for the historical incident class remain documented in
  [`runbooks/incident-response-unsafe-mission-merge.md`](../runbooks/incident-response-unsafe-mission-merge.md).
  **Second known exception**: `Mission Safety Scan` used to have a script-level gap,
  **now fixed** — its `on.pull_request.paths` trigger watched `runbooks/**/*.json`/
  `*.yaml`/`*.yml`, but the "Scan for dangerous commands" step's `git diff`/`find`
  file selection was scoped only to `fixes/`, so a `runbooks/**`-only PR resolved to
  zero scanned files and reported "Safety scan passed" without ever evaluating the
  changed content. PR
  [#3444](https://github.com/kubestellar/console-kb/pull/3444) (2026-09-17)
  rewired the step to call `scripts/mission-safety-scan.mjs`, whose `git diff`
  pathspec covers both `fixes/**` and `runbooks/**` (verified on current `master`:
  `.github/workflows/mission-safety-scan.yml`'s file-selection command includes
  `'runbooks/**/*.json' 'runbooks/**/*.yaml' 'runbooks/**/*.yml'`). Recovery
  guidance for the historical incident class remains in
  [`runbooks/incident-response-unsafe-mission-merge.md`](../runbooks/incident-response-unsafe-mission-merge.md).
  **Third known exception**: `Validate Mission Schema` itself has a broader
  version of this same gap, **now fixed** — it used to never validate
  `runbooks/**` at all, on *either* trigger. The scheduled/push `--all` mode
  side (`scripts/validate-schema.mjs` only walking `fixes/`) was fixed first,
  so the weekly cadence sweep discovers mission files under `runbooks/` too.
  The remaining PR-mode `git diff` pathspec gap — it covered only
  `fixes/**/*.json`/`*.yaml`/`*.yml`, so a `runbooks/**`-only PR resolved to
  an empty file list and the validation step was skipped (job still reported
  green) — was closed as
  [#3255](https://github.com/kubestellar/console-kb/issues/3255) and fixed in
  PR [#3410](https://github.com/kubestellar/console-kb/pull/3410), which
  extended `.github/workflows/validate-schema.yml`'s "Find changed files (PR
  only)" step to also match `runbooks/**/*.json`/`*.yaml`/`*.yml`. Recovery
  guidance for the historical incident class remains in
  [`runbooks/incident-response-unsafe-mission-merge.md`](../runbooks/incident-response-unsafe-mission-merge.md).
  **Fourth known exception**: `KB Quality Enforcement`
  (`.github/workflows/kb-quality-enforcement.yml`) had the same
  false-green gap for a third workflow, **now fixed** — its
  `on.pull_request.paths` trigger includes `runbooks/**/*.json`, but the
  "Detect Changed KB Entries" step's `git diff` pathspec used to cover
  only `fixes/**/*.json`, so a `runbooks/**`-only PR resolved to zero
  changed files and the "Run Quality Scorer" step was skipped (job still
  reported green, having scored nothing). Closed as
  [#3631](https://github.com/kubestellar/console-kb/issues/3631) and
  fixed in PR
  [#3633](https://github.com/kubestellar/console-kb/pull/3633) (merged
  2026-10-02), which extended the "Detect Changed KB Entries" step's
  `git diff` pathspec to also match `runbooks/**/*.json`. Verified on
  current `master`: `.github/workflows/kb-quality-enforcement.yml`'s
  detect-files step includes `'runbooks/**/*.json'` alongside
  `'fixes/**/*.json'`. Recovery guidance for the historical incident
  class remains in
  [`runbooks/incident-response-unsafe-mission-merge.md`](../runbooks/incident-response-unsafe-mission-merge.md).
  **Fifth known exception**: `Mission Content Validation`
  (`.github/workflows/mission-content-validation.yml`) had the same
  false-green gap for a fourth workflow — its `on.pull_request.paths`
  trigger includes `runbooks/**/*.json`/`*.yaml`/`*.yml`, but its single
  "Validate mission content" step's `git diff` pathspec (`fixes/**/
  *.{json,yaml,yml}`) never selected a `runbooks/**` file. **Now fixed**:
  PR [#3658](https://github.com/kubestellar/console-kb/pull/3658)
  consolidated the former separate quality/content steps into the single
  `node scripts/mission-content-validation.mjs "$FILES"` call but left
  that step's `git diff` pathspec unchanged — a `runbooks/**`-only PR
  resolved `FILES` to an empty list, the script printed its "no files"
  message, and `exit 0`, so the job reported green having validated
  nothing. The gap itself (originally tracked as #3292, closed not-planned
  on the same `workflows`-permission constraint as the other exceptions
  above, then tracked as #4210) was closed by extending the
  "Validate mission content" step's `git diff` pathspec to also match
  `'runbooks/**/*.json' 'runbooks/**/*.yaml' 'runbooks/**/*.yml'`,
  matching the trigger's own `on.pull_request.paths`; the drift suite
  `scripts/__tests__/mission-content-validation-pathspec-drift.test.mjs`
  (landed via #4211) pins both directions. Verified on current `master`:
  the step's `FILES=` line now selects both trees, so a `runbooks/**`-only
  PR resolves to its real changed files. Recovery guidance for the
  historical incident class remains in the same
  [`runbooks/incident-response-unsafe-mission-merge.md`](../runbooks/incident-response-unsafe-mission-merge.md).
  **Dormant-false-error surface (tracked, not an exception)**: `Scan Mission
  Files` (`.github/workflows/scan-missions.yml`) reddens on the
  malicious-content checks for shipped files a PR merely touches - 55 files
  on master `951abec` carry such findings (issue
  [#4322](https://github.com/kubestellar/console-kb/issues/4322)) - because
  its weekly `--all` run skips exactly those checks by design. The
  catalog-wide coherence gate `scripts/mission-safety-catalog-scan.mjs`
  pins that surface with its own ratchet baseline
  (`scripts/mission-safety-catalog-malicious-baseline.json`), so a
  contributor hitting the red can tell pre-existing catalog debt from a
  finding their diff introduced with one command, and the debt cannot grow
  silently.
  **Depth-1 selection gap closed**: the "fifth known exception" fix above
  closed the `runbooks/**`-omission gap, but the five PR-mode gates'
  runbooks globs (`scan-missions.yml`, `validate-schema.yml`,
  `mission-safety-scan.yml`, `mission-content-validation.yml`,
  `kb-quality-enforcement.yml`) were then spelled with the bare
  double-star pathspec form only, which in git's default pathspec
  semantics requires a subdirectory under `runbooks/` - and every shipped
  runbook mission file sits directly in `runbooks/`, so every
  runbook-only PR still resolved its changed-files diff to an empty list
  and reported green having scanned nothing (confirmed on PRs #3838 and
  #4463; tracked as
  [#4508](https://github.com/kubestellar/console-kb/issues/4508)). Closed
  by [#4515](https://github.com/kubestellar/console-kb/issues/4515)'s fix,
  which added the single-star `runbooks/*.json`/`*.yaml`/`*.yml` globs
  alongside the double-star forms on all five gates' `git diff` lines, so
  both depths are selected; the drift suites
  `scripts/__tests__/runbook-pathspec-drift.test.mjs` and
  `scripts/__tests__/pr-gate-pathspec-direct-child-drift.test.mjs` pin
  the selection against git in both directions.

### 3. Time-to-detect a bad publish

- **SLI**: elapsed time from a bad `fixes/index.json` commit landing on `master` to
  the first confirmed detection (manual validation per the incident-response runbook,
  or a future automated check).
- **SLO target**: detect within 24 hours. **Formerly a gap, now fixed**: PR
  [#3762](https://github.com/kubestellar/console-kb/pull/3762) added
  `Build Mission Index` to `scheduled-workflow-failure-issue.yml`'s failure
  alert (special-cased to fire on any `conclusion == 'failure'` for this
  workflow, not just `event == 'schedule'`, since `build-index.yml` itself
  runs `on: push`/`workflow_dispatch`) — a job failure now files a tracked
  `kind/bug` issue instead of relying on a maintainer noticing a broken
  Console KB page. A passing-but-corrupt publish (bad content that doesn't
  fail the job) is still undetected by this alert; until a content-level
  check exists, use
  [`runbooks/incident-response-scheduled-workflow-failure/`](../runbooks/incident-response-scheduled-workflow-failure/)
  to manually check for that case.

### 4. Time-to-rollback

- **SLI**: elapsed time from confirmed detection to a reverted `fixes/index.json` on
  `master`.
- **SLO target**: rollback within 1 hour of detection, via
  `git revert --no-edit <bad-commit-sha>` as documented in the incident-response
  runbook's "Immediate mitigation" section.

### 5. CI gate integrity for `scripts/` tests

- **SLI**: whether the `Scripts Tests / test` check (`.github/workflows/scripts-tests.yml`)
  actually blocks a merge when `npm test` in `scripts/` fails, versus only displaying
  green regardless of the suite's real outcome.
- **SLO**: 100% — a check with this name and a green checkmark should mean the suite
  passed, not "informational only." **Formerly known gap, now fixed**: the `Run
  tests` step in `scripts-tests.yml` used to carry `continue-on-error: true`,
  added intentionally while 4 tests were failing on `master` (#3023) with an
  explicit follow-up to remove it once the suite went green — tracked as
  [#3199](https://github.com/kubestellar/console-kb/issues/3199) and fixed in PR
  [#3417](https://github.com/kubestellar/console-kb/pull/3417) (merged
  2026-09-16), which dropped the flag and switched `npm test` to
  `vitest run --coverage` with a coverage summary appended to
  `$GITHUB_STEP_SUMMARY`. Verified on current `master`: the `Run tests` step in
  `.github/workflows/scripts-tests.yml` has no `continue-on-error`, so a real
  test failure now fails the check instead of merging behind a green
  checkmark.
- **Source**: `.github/workflows/scripts-tests.yml`, `Scripts Tests / test` check
  status on `master` and on pull requests.

## Follow-up not covered by this document

**Formerly a gap, now mostly fixed**: `.github/workflows/scheduled-workflow-failure-issue.yml`
("Open Issue on Scheduled Workflow Failure", added in
[#3719](https://github.com/kubestellar/console-kb/pull/3719), trigger-name
fix in [#3721](https://github.com/kubestellar/console-kb/pull/3721),
extended to the mission-generation workflows in
[#3728](https://github.com/kubestellar/console-kb/pull/3728), and to
`scan-missions.yml`/`validate-schema.yml`/`fuzz.yml` in
[#3754](https://github.com/kubestellar/console-kb/pull/3754), and to
`build-index.yml` in
[#3762](https://github.com/kubestellar/console-kb/pull/3762)) now files a
`kind/bug` + `lifecycle/frozen` issue whenever a `workflow_run` with
`event == 'schedule'` completes with `conclusion == 'failure'` for
`codeql.yml`, `scorecard.yml`, `stale.yml`, `cncf-mission-gen.yml`,
`cncf-install-gen.yml`, `platform-install-gen.yml`, `scan-missions.yml`,
`validate-schema.yml`, `fuzz.yml`, and `mission-freshness-audit.yml`
(added by
[#4021](https://github.com/kubestellar/console-kb/pull/4021)) — plus, as
a special case keyed on
workflow name rather than `event == 'schedule'`, any failure (regardless of
triggering event) of `build-index.yml` ("Build Mission Index"), since that
workflow runs `on: push`/`workflow_dispatch` rather than a schedule.
`platform-install-gen.yml`, which generates
`fixes/platform-install/**` and `fixes/index.json` changes at the highest
cadence of any workflow in this repo (landing them through a PR, not a
direct `master` write - #4398 corrected this paragraph's former
"writes directly to" claim, wrong since #3180), is included.

One workflow remains genuinely uncovered: `mission-safety-scan.yml`, which
runs `on: pull_request` only — neither a schedule nor a push to `master`,
so neither the `event == 'schedule'` branch nor the `build-index.yml`-style
name-based special case applies to it.

Adding equivalent alerting for it requires a different trigger shape: a
`workflow_run` completion *does* fire for `pull_request`-triggered runs,
but gating on `conclusion == 'failure'` the way `build-index.yml` is
special-cased would be wrong here — an ordinary scan rejection of bad
mission content is an expected, frequent `failure` on this PR-only gate,
not an incident. The correct signal is GitHub's distinct
`conclusion == 'startup_failure'` value, which only occurs when the job
never ran at all (the same failure class documented for `pr-verifier.yml`
below), never when the scan step itself ran and found a violation. But
no `workflow_run`-triggered arm can see that signal: GitHub never
dispatches a `workflow_run`-triggered run for a source run that failed
at startup (verified 2026-12-04 against #3972's identical arm — 81
alert runs, all skipped, against 22 `startup_failure` completions, zero
issues), and the landed patrol scopes to `pull_request_target` runs
only (`PATROL_EVENT` in `scripts/lib/startup-failure-patrol.mjs`), so
this one PR-only gate stays outside it. The startup failures of
`mission-safety-scan.yml` therefore remain manually detected via the
scheduled-workflow-failure runbook's Detection section; the record of
the gap, the dead arm and the two live coverage options (widen the
patrol's scope, or record an acceptance of manual detection for this
one gate) is that runbook's ["Prevention (specs tracked, not
implemented)"](../runbooks/incident-response-scheduled-workflow-failure/prevention-specs.md#prevention-specs-tracked-not-implemented-by-this-runbook)
section, spec 4 (originally filed as
[#3774](https://github.com/kubestellar/console-kb/issues/3774), closed
by its docs-only companion; refreshed by
[#4070](https://github.com/kubestellar/console-kb/issues/4070), which
marked the arm half superseded by the patrol and refreshed the
watch-list block to the then-live 18-entry list).

`stale.yml` (daily, `0 0 * * *`) is covered by the same alert for
job-level `failure` and is
worth calling out separately because it has a real-world precedent: it
previously failed silently with `startup_failure` due to an invalid
`secrets:` token passed to `reusable-stale.yml` (#3057/#3071), visible only
via the Actions tab at the time. A repeat of that failure mode today would
still generate no issue: a `startup_failure` produces no `workflow_run`
event for the alert to evaluate (see the 2026-12-04 verification below),
so the #3057 failure mode remains outside the alert's reach.

A second alert blind spot was confirmed on 2026-12-04 (first seen
2026-11-09): correlated `startup_failure` bursts in which **every**
`pull_request_target`-triggered workflow in this repo (`PR Verifier`,
`Greetings`, `AI Fix with Copilot`, `Copilot PR Automation`) fails with
zero jobs and zero check runs in a single short window, while every
`pull_request`-triggered workflow succeeds on the same head SHAs in the
same minute. Two bursts are on record: 2026-11-09 (three windows across
`hive/adopt-3910`, `fix/build-index-regen-on-race-3914`, and
`quality/fix-mission-index-falco-3733`/PR #3917) and 2026-12-04
02:55:46-02:56:24 UTC (all four workflows, all six adoption PRs
#3954-#3959, 24 runs). Neither burst was visible to the alert as it
stood then: its gate was `conclusion == 'failure'` only, and these runs
conclude `startup_failure`. The 2026-12-04 window stayed open for
over five days and ended 2026-12-09 by owner action, not by any
repository change: final measured state 130.7 hours from first
failure to the last in-class failure (2026-12-09T13:39:36Z), 607
`startup_failure` runs (PR Verifier 205, Copilot PR Automation 176,
AI Fix with Copilot 114, Greetings 112), zero
`pull_request_target` successes on any of the four from 2026-12-02
06:02:28 UTC until the policy (175.6 hours at the last failure), and
104 PRs merged
with no verify check - while the same
workflows' files kept working on other events (`Greetings` succeeded on
`issues` throughout) and a mid-outage change to `pr-verifier.yml`
(commit `46c4ddfc`, 2026-12-04 04:02:54 UTC) changed nothing about the
failures. The workflow files themselves are provably not the
cause - `pr-verifier.yml` has been self-contained since #3441, and the
four files' blobs are byte-identical between the last good run
(2026-12-01, PR #3951) and the failing heads. Full evidence, detection
commands, impact assessment (merge-safety content gates are unaffected;
only PR-hygiene and cosmetic checks are lost) and mitigation guidance are
in
[`runbooks/incident-response-scheduled-workflow-failure/`](../runbooks/incident-response-scheduled-workflow-failure/)'s
"Incident class: correlated `startup_failure` bursts across all four
`pull_request_target` workflows" section. **Attempted coverage does not
work**: issue [#3967](https://github.com/kubestellar/console-kb/issues/3967)'s
workflows-lane change (PR
[#3972](https://github.com/kubestellar/console-kb/pull/3972)) added a
`startup_failure`-gated arm to `scheduled-workflow-failure-issue.yml`
and put the four `pull_request_target` workflow names on its watch
list, but verification on 2026-12-04 showed the arm is unreachable:
GitHub does not start a `workflow_run`-triggered run for a source run
that failed at startup, so the arm's condition is never evaluated. In
the ~3.5 hours after #3972 merged, 22 `startup_failure` completions of
the four watched workflows produced zero alert issues (all 81 alert
runs in the window skipped, each traceable to a non-`startup_failure`
completion). The gap this paragraph tracked is now closed: the scheduled
Actions-API patrol that can actually see the `startup_failure`
conclusion, specified in
[`runbooks/incident-response-scheduled-workflow-failure/prevention-specs.md`'s "Prevention
(specs tracked, not implemented)"](../runbooks/incident-response-scheduled-workflow-failure/prevention-specs.md#prevention-specs-tracked-not-implemented-by-this-runbook),
spec 1 (origin: issue
[#3980](https://github.com/kubestellar/console-kb/issues/3980), whose
docs-only companion closed it), landed 2026-12-07 as
`.github/workflows/startup-failure-patrol.yml` from a workflows-capable
lane, calling the tested `list-runs`/`patrol-body` modes of
`scripts/startup-failure-patrol.mjs` daily on a 26-hour lookback.
First-run state (verified 2026-12-08 19:25 UTC; the pre-slot record
below is kept as history): both halves of the split landed 12:12 UTC
Dec 7 and both first cron slots ran and completed `success` on
2026-12-08 - the alert canary at 06:39:45Z (run 48004060366; alert
workflow run count 100 in its 24-hour window, so the watched alert is
alive and the canary filed nothing) and the patrol at 08:22:17Z (run
48018929376). The patrol's first run is the wiring's first live
proof: it found the burst in its 26-hour lookback (87 in-window
`startup_failure` runs across 19 branches), dedup-searched for an open
tracker with its exact title, found none, and opened tracker #4095 at
08:22:27Z, which now carries the running count record. The landed
files are therefore detection-in-force as of the first slot. Two
timing limits on that first run: it predates the spec 8 steps' merge
(14:07:17Z, PR #4096), so the Dec 9 slot is the first to exercise the
clean-window comment path and the outcome record; and its 26-hour
lookback cannot see the window's full 112.5h extent, so the runbook's
window row remains the full-window record. The tracker itself was
collateral-closed one second after PR #4096 merged (a `Fixes #4095`
keyword the relay rewrote into the PR body over the commit's `Refs`;
the same rewrite was caught pre-merge on kubestellar/docs#7830) and
reopened the same evening by the operations lane - the fifth instance
of the #4065 collateral-close class, now recorded in the runbook's
post-first-run verification paragraph. A sixth followed the same
evening (2026-12-08 20:21:38Z, one second after the count-refresh PR
#4104 merged, with no closing keyword anywhere: the close rode the
hive sweep's association over the PR's `Refs` citation, a second
mechanism beyond the rewritten keyword; reopened 21:28 UTC over live
burst evidence, all five siblings still firing) - recorded in the
runbook's post-merge verification paragraph, with the operational
rule it proves: a burst tracker's closed state is not evidence the
window closed; check the runbook's window row, not the issue state.
A seventh followed within the hour
(2026-12-08 22:38:39Z, one second after the audit-landing PR #4107
merged: the PR's own `Fixes` closes the audit-gap issue #4106, but
the sweep's association had also connected it to the tracker, so the
merge closed both; reopened 23:30 UTC over live burst evidence,
newest in-class failure 22:48:08Z, and observed by the audit #4107
itself landed - its first by-hand run returned VIOLATION for the
close it had been seconds too late to stop, which is why the spec 9
workflow half was owed). An eighth followed at 23:48:13Z - no merge, no keyword:
the hive's own sweep closed the tracker directly over stale PR claim
metadata ("Fixed by #4096", the spec 8 wiring PR from ten hours
earlier; reopened 23:57 UTC, window unchanged), a third mechanism:
the class now covers keyword closes, sweep associations, and the
sweep's own direct closes. A ninth followed at 2026-12-09T00:06:43Z,
silent in both directions: the sweep closed the tracker with no
comment, no marker and no merge (PR #4108, the record, was still
open then), and the 01:51:12Z reopen was equally quiet, so for 104
minutes the issue alone read closed with no explanation while the
burst was verifiably live - the shape only the window row can
contradict, and the reason the spec 9 workflow half was owed until it
landed: the patrol workflow's "Audit closed burst trackers" step now
runs the audit on every patrol run). The manual history check in the
runbook's Detection section remains the way to audit a window between
patrol runs or to triage a firing. A tenth followed at
2026-12-09T17:03:22Z, and it is the shape the class record had to
keep honest: the window itself ended that day (the org owner applied
repository Actions policies re-allowing `pull_request_target` at
15:41Z; last in-class failure 13:39:36Z, first healthy start
16:44:06Z; 607 in-window runs over 130.7h, 104 PRs merged with no
verify feedback), the owner stated the tracker would close "once the
next pull request produces a normal `pull_request_target` run"
(met at 16:44:06Z), and the sweep then closed it silently at
17:03:22Z - no comment, no marker, over the owner's `hold` label -
19 minutes after the owner's condition was met but before the
patrol's clean-window all-clear can first arrive (the 2026-12-11
08:13 UTC slot is the first whose 26h lookback reaches fully past
the last in-class failure; the 2026-12-10 slot still sees it). The
audit reports it as the tracker's sixth VIOLATION, and the
operations lane records it without reopening: the hold label is the
owner's and the owner's stated close condition was met, so the
tenth close stands as the first in the class whose legitimacy the
runbook's contract and the owner's stated condition disagree on -
which is exactly why the durable signal is the patrol's own
clean-window all-clear, not the tracker's closed state or any
single close event.

**The successor tracker the next patrol run files (verified
2026-12-10 07:00 UTC, pre-slot)**: the 2026-12-10 08:13 UTC patrol
slot cannot comment on the finally-closed #4095 - its dedup read is
open-only - so it files a successor burst tracker (10 in-window
`startup_failure` runs at the verification, the lookback still
reaching the 13:39:36Z last in-class failure). The file is the
reporting half of the close condition, not a defect; the successor's
own all-clear can first arrive at the 2026-12-11 08:13 UTC slot,
and until then its close condition is unmet exactly as #4095's was.
**Superseded 2026-12-10 14:34:56Z**: the org owner closed the
successor with a detector-replay ruling before any all-clear could
arrive (the event gate has been open since the 2026-12-09 policy;
the filing's lookback still held pre-policy runs), so the all-clear
the paragraph waited for can no longer land on any timeline, and
the 2026-12-11 slot's expected shape is instead a green silent
clean window with no open tracker to comment on. The successor's
owner close is a `User` close with its ruling on the timeline - its
own evidence, not a contract violation - but the close audit as first landed
had no human-close arm, so it reported that close as a standing
false VIOLATION on every patrol run until the classifier learned
the closer-actor read (the human-close arm, landed 2026-12-11 in
#4158: the audit now reads the close event's own actor, and a
`User` close is its own evidence). The six real violations #4158
deliberately left standing - every bot close on #4095 from the
ten-close war - are settled debt, not fresh signal, so the audit's
summary record now reports them against a committed baseline with a
breach leg (issue #4229, the badge-ratchet shape): the steady state
reads `"violations":6,"baseline":6,"breach":0` at the warn level,
and a NEW collateral close - the one event the audit exists to
catch - reads `"breach":1` at the error level instead of the
indistinguishable `violations: 7` the bare count reported. The
durable
window facts are unchanged: zero in-class `startup_failure` runs
in this repository since 2026-12-09T13:39:36Z.

**The audit's own blind spot, found and fixed the day after its
wiring landed (#4131)**: the audit as landed walked only the
closed-issue listing, so a collateral-closed tracker that a lane
reopens - the established remediation for this class - returned to
`state=open` and vanished from the audit's read entirely, taking its
past closes with it. The live proof was the 2026-12-09 08:26Z patrol
run: the wired audit step reported a `pass`/`trackers: 0` record
minutes after the same run's comment step posted the burst table on
the tracker carrying all five recorded collateral closes, every one
ended in a reopen, zero carrying the clean-window all-clear. The fix
(all in the pushable script half; the wired step flows through on
the next patrol run) walks the open listing beside the closed one
and reads each tracker's close-event history from the events
endpoint, judging one verdict per close event; verified live after
the fix, the by-hand run returns one VIOLATION per recorded close
(`trackers:1, closes:5, violations:5`) where the pre-fix run
returned `trackers:0`. The full record is the incident-response
runbook's spec 9 section.

Pre-slot record (verified 2026-12-07 19:55 UTC, re-verified 2026-12-08
03:48 UTC pre-first-slot): both halves of the split landed 12:12 UTC
that day and neither had run yet at either verification; the first
cron slots were 2026-12-08 (06:30 UTC for the alert canary, 08:13 UTC
for the patrol), so until the first patrol run the manual history
check in the runbook's Detection section remained the only live
detector - the landed files were not yet detection-in-force - and the
re-verification confirmed the burst was live in the patrol's 26-hour
lookback (67 in-window `startup_failure` runs through 00:45:00Z that
morning), so the first run was known in advance to open the tracker
rather than report a clean window. Both predictions held.

This silent-failure gap is not limited to cron-triggered workflows: `PR
Verifier` (`.github/workflows/pr-verifier.yml`, triggered on
`pull_request_target`) had a 100% `startup_failure` rate from at least
2026-08-30 through 2026-09-17 (12+ consecutive days, zero jobs ever created
on any run) — the same residual stale-pin issue `#3071` left open for this
file specifically (see
[`runbooks/postmortem-2026-08-stale-workflow-startup-failure.md`](../runbooks/postmortem-2026-08-stale-workflow-startup-failure.md)'s
action-item table). Every PR opened, edited, synced, or reopened in that
window received zero verifier feedback, with no alert distinguishing that
from a healthy "no issues found" result. Filed as
[#3336](https://github.com/kubestellar/console-kb/issues/3336) and
**now fixed**: PR
[#3441](https://github.com/kubestellar/console-kb/pull/3441) (merged
2026-09-17) replaced the broken `uses:` call to
`kubestellar/infra`'s nonexistent `reusable-pr-verifier.yml` with a
minimal self-contained title/body check, closing #3336. Runs have been
green with real jobs created since 2026-09-17T14:20 UTC. This was the
fifth recorded `startup_failure` incident for this workflow since
2026-06-29 (#2704, #2780, #2883, #2975, #3336) — see
[`runbooks/postmortem-2026-09-pr-verifier-chronic-startup-failure.md`](../runbooks/postmortem-2026-09-pr-verifier-chronic-startup-failure.md)
for the retrospective on why none of the first four incidents produced a
safeguard against this recurring failure class before #3441 finally broke
the cycle. The underlying silent-failure gap (no alert distinguishing a
`startup_failure` from a healthy run) is closed for the burst class by
the patrol, and open for every other workflow: the `startup_failure`
arm added to
`scheduled-workflow-failure-issue.yml` by #3972 cannot fire, because a
`workflow_run`-triggered workflow is never started for a source run
that failed at startup (see above and the runbook's Prevention
section); the working alternative, the scheduled Actions-API patrol
specified in the same runbook's ["Prevention (specs tracked, not
implemented)"](../runbooks/incident-response-scheduled-workflow-failure/prevention-specs.md#prevention-specs-tracked-not-implemented-by-this-runbook)
section, spec 1 (origin: issue
[#3980](https://github.com/kubestellar/console-kb/issues/3980), whose
docs-only companion closed it), landed 2026-12-07 as
`.github/workflows/startup-failure-patrol.yml` from a workflows-capable
lane: it calls the tested `list-runs`/`patrol-body` modes of
`scripts/startup-failure-patrol.mjs` daily on a 26-hour lookback and
files or comments on one deduplicated burst-tracking issue.

A third alert blind spot was confirmed on 2026-12-04 (instances back to
2026-11-08): push-triggered failures of `Fuzzing` and `Scripts Tests` on
`master` raise no `workflow-failure` issue. The alert's gate fires on
`conclusion == 'failure'` only for `event == 'schedule'` or the name-based
`Build Mission Index` case, and both test workflows run `on: push` to
`master` with no `paths:` filter. The first cause is the merge race:
a mission merge lands with the new `fixes/**/*.json` file but without the
regenerated `fixes/index.json` (which `build-index.yml` pushes seconds
later with `GITHUB_TOKEN`, which by design does not re-trigger push
workflows), so the merge commit's test runs see an orphaned mission and
fail the deliberately-push-enforced orphan-index invariant - permanently
red for that SHA while the next push run is green. Eleven such silent red
push runs were verified between 2026-11-08 and 2026-12-04 for the race
cause alone (the sharpest:
Fuzzing run 47410367160 and Scripts Tests run 47410367167 on merge
`9005acb` at 2026-12-04T19:38Z, auto-index commit `0b33c82` landing 13
seconds later, next push run green); the same `Fuzzing` workflow failing
on its daily schedule pages within minutes (#3905), which is the
controlled contrast proving the gate, not the workflow, is the difference.
The false-red half of the race is now fixed in
`scripts/__tests__/runbook-catalog-invariants.test.mjs`: when orphans
exist on a push run, the invariant rebuilds the index in memory
(`computeIndex()` exported read-only from `scripts/build-index.mjs`) and
classifies "every orphan is a file the rebuild indexes, nothing else
diverges" as the known race (logged, passed) while real staleness still
fails. A second cause was confirmed on 2026-12-05:
the same two workflows fail the same `npm test` step at
`scripts/vitest.config.mjs`'s global coverage threshold when a merge
lowers the suite's aggregate branch ratio below its floor. PR
[#4022](https://github.com/kubestellar/console-kb/pull/4022) (the
`solutions/` catalog removal) dropped branch coverage from 84.11% to
83.97%, and all four push runs on the next two master merges
(Fuzzing 47478282436 + Scripts Tests 47478282443 on `0d5e70fc`, Fuzzing
47478371665 + Scripts Tests 47478371686 on `3b1b9543`) failed with
`ERROR: Coverage for branches (83.97%) does not meet global threshold
(84%)` - all 2,467 tests passing, no orphan involved, the race
discriminator irrelevant - while the alert workflow created 11 runs in
the window and skipped every one. The PR's own checks never ran (its five
`pull_request` runs sat 50 minutes with zero jobs pending first-time-fork
workflow approval and concluded `failure` one second after the merge), so
nothing caught the dip before `master`; the third merge lifted the ratio
back to 84.07%, leaving a 0.07-point margin above the floor. This cause
is not self-limited to mission merges: any PR that deletes tested code or
tests can cross it, and the race fix does not address it. A third cause
was confirmed on 2026-12-05T00:42Z: `Scripts Tests` run 47456284809 and
`Fuzzing` run 47456284840 failed on the push run of merge `f57bec50`
(PR #4016) because `.github/exec-sites.txt` still pinned both
`scripts/mission-content-validation.mjs` exec sites at lines 162/206
while the merge had moved them to 200/244 - the exec-site ledger gate
(PR #4011) had merged two minutes earlier, after #4016's green PR checks
ran against a base that lacked the gate, so the drift surfaced only
post-merge. All tests passed except the two ledger ratchets (2,466 of
2,469), no orphan and no coverage shortfall was involved, the alert
workflow created 28 runs in the 44-minute red window and skipped every
one, and no issue was filed; the record of the instance lived only in
closed issue #4018 and the fix PR bodies until the runbook's cause-C
section carried it. The
alert-coverage half (no issue was filed for a push-triggered
test-workflow failure of any cause) was a `.github/workflows/**`
change specified in the scheduled-workflow-failure runbook's
["Prevention (specs tracked, not implemented)"](../runbooks/incident-response-scheduled-workflow-failure/prevention-specs.md#prevention-specs-tracked-not-implemented-by-this-runbook)
section, spec 2 (extended for the push-event shape; origin issues #3980
and the issue attached to the invariants fix); it landed on 2026-12-05
from a workflows-capable lane: `scheduled-workflow-failure-issue.yml`
now names `Scripts Tests` in its watch list and its failure arm carries
the event-scoped push arm for both test workflows, so a red master push
run of `Fuzzing` or `Scripts Tests` files (or comments on, via the
dedup-by-open-issue check) a `workflow-failure` issue. Cause-A race
flashes are still classified away by the invariants discriminator;
cause-B coverage-threshold and cause-C ledger-drift firings are signal,
per the runbook.

A fourth alert blind spot exists for the alert's own liveness:
`scheduled-workflow-failure-issue.yml` ("Open Issue on Scheduled Workflow
Failure") is the only automated detector for a job-level `failure` of the
watched workflows, and a `workflow_run`-triggered arm only fires when a
source run completes - so the mode where the alert itself never runs
(disabled by 60 days of repository inactivity, a broken
`on.workflow_run.workflows` list, a watch-list name that no longer matches
a workflow's `name:`) is invisible to every layer this repository has,
including the alert. Both sibling repositories run a liveness canary for
this mode (`kubestellar/homebrew-tap` and `kubestellar/kubestellar-mcp`
each ship an `alert-canary.yml`); and since 2026-12-07 this repository
ships one too. **Both halves have landed**:
`scripts/workflow-failure-notify.mjs` gained `canary-run-count` (one
`run_count=<N>` line from a `gh run list` count scoped to the alert
workflow, any conclusion counting, exit 1 on a failed query so a dead
query can never read as a clean or stale window) and `canary-body` (the
single-line alarm body), with pure helpers in
`scripts/lib/alert-canary.mjs` and coverage in
`scripts/__tests__/alert-canary.test.mjs` /
`scripts/__tests__/workflow-failure-notify-canary-cli.test.mjs`, and
`.github/workflows/alert-canary.yml` (the same runbook's ["Prevention
(specs tracked, not
implemented)"](../runbooks/incident-response-scheduled-workflow-failure/prevention-specs.md#prevention-specs-tracked-not-implemented-by-this-runbook)
section, spec 5) landed 2026-12-07 from a workflows-capable lane: it
runs daily at 06:30 UTC, and zero alert-workflow runs in its 24-hour
window files (or comments on) a liveness issue and reds the canary
job. The runbook's Detection section (the manual history check)
remains the fallback for triaging a firing.

The canary's own run outcome is the fourth blind spot's remaining
detection half, and both its halves have landed: the canary job's log
carried only its two run-count echo lines, so a green window, a
detected dead alert or patrol (the alarm branch files an issue and
exits 1), and a dead query were indistinguishable from the log
alone. The tested script half:
`scripts/workflow-failure-notify.mjs` gained the
`canary-summary` mode (one bounded `alert-canary-summary` record
line - status, run_count, patrol_liveness, scheduled_staleness,
late_count, patrol_run_count, alert_health, alert_failure_count,
alert_total_runs, window_hours, action -
keyed on `CANARY_STATUS`, never the count alone, with `run_count`
carrying the literal `unknown` after a failed query so the record can
never read as a clean zero; exit 0 on `pass` and `stale` - a stale
window is the canary detecting its class - and 1 on `query_error`
after emitting, the `patrol-summary` contract), with the pure record
builder in `scripts/lib/alert-canary.mjs`, coverage in
`scripts/__tests__/workflow-failure-notify-canary-summary-main.test.mjs`
(in-process, per the CLI entry coverage floor) and
`scripts/__tests__/alert-canary.test.mjs`, and the record registered
in `render-ci-step-summary.mjs`'s `KNOWN_EVENTS`. The record also
carries the canary's SECOND detector window (the patrol-liveness
step's outcome, a `patrol_liveness` leg in the homebrew-tap #978
shape): the leg is optional env `PATROL_LIVENESS`, defaults to the
literal `unknown` - never `success`, so an absent measurement cannot
read as a measured-clean patrol window - validates its vocabulary
(`success|failure|skipped|cancelled|unknown`) with a fail-fast exit
before any emission, and keeps a detected patrol window (`failure`,
the alarm that step filed) at info level and exit 0, the same
polarity the record's own `stale` status carries. The record carries
a THIRD detector window the same way (issue #4256, the scheduled-set
staleness leg): `scheduled_staleness` binds the
`Check scheduled workflows ran within their cadence` step's outcome,
defaults to the literal `unknown`, and the canary-summary emission
and step-summary table both name it. The second and third windows
also carry their magnitudes now (issue #4299, the script half
landed): `patrol_run_count` and `late_count` read the two steps'
published `run_count` / `late_count` outputs - counts that were
written to `$GITHUB_OUTPUT` and consumed by nothing, so a
detected-then-cleared window was indistinguishable from a
still-firing one in the one grep-able line - each optional with the
literal-`unknown` absent-measurement default and a polarity-only
cross-check (a bound count must be a non-negative integer; a count
bound while its status leg reads `unknown` is a broken binding).
The staleness window also has its own record emitter now, the
`scheduled-staleness-summary` mode: the `watched`/`late_count`/
`status` record `SCHEDULED_STALENESS_ROWS` has described since #4256
with no mode producing it, registered in
`render-ci-step-summary.mjs`'s `KNOWN_EVENTS` and covered in
`scripts/__tests__/workflow-failure-notify-scheduled-staleness-summary-main.test.mjs`.
Both halves' workflow wiring - binding the two counts into the
canary record step's env, and the `if: always()` step invoking the
new mode - landed too (spec 12's step-update in the runbook,
applied by a workflows-capable lane; its exact YAML is held in both
directions by
`scripts/__tests__/spec12-step-update-drift.test.mjs`), so every
canary record now carries `patrol_run_count` and `late_count` as
measured legs and the staleness window leaves its own record. The run-wide
`action` leg is guarded the same way (the tracker's #4249 fold, the
#4238 `PATROL_ACTION` class ported to the canary record - its last
unguarded leg): `CANARY_ACTION` validates against
`CANARY_ACTION_VOCABULARY`
(`none|issue|comment|skipped|unknown`, in
`scripts/lib/alert-canary.mjs`) with the same fail-fast exit before
any emission, and a status/action coherence check keyed on the
canary workflow's own step gating refuses the pairs a wired run can
never produce - `stale`+`none` (the invisible-filing shape: a stale
window's alarm branch always reached its write), a filing action on
a `pass` status unless `patrol_liveness` is `failure` or
`scheduled_staleness` is `failure` (the patrol window's and the
scheduled-set window's alarms are the two reachable writers of a
filing on a pass-status run; the third leg was conditioned into the
pair check in the same landing's follow-up, because the first shape
- patrol-only conditioning - would have refused the first real
staleness detection's own record), a filing action on a `pass`
status with both liveness legs `skipped` unless `alert_health` is
`failure` (the fourth conditioning, #4383: the health step's alarm
runs SECOND of the four writers, so its detected exit 1 skips the
two later windows and its coherent pair is the both-skipped tuple
no other writer can produce - carried by the record's optional
`alert_health` leg, whose workflow-half binding - the one line
`ALERT_HEALTH: ${{ steps.alert-health.outcome || 'unknown' }}` in
the record step's env map - **landed with issue #4386's workflow
half** (the script half had landed alone, so until the binding
every canary record read `alert_health: "unknown"` and the first
real health detection's own record was refused with exit 1 and no
emission, the exact tuple on the unbound leg - the drift suite
`scripts/__tests__/alert-health-leg-wiring-doc-drift.test.mjs`
pinned both directions until the binding flipped its
`LEG_BINDING_LANDED` constant in the same change)),
and the fourth window carries its magnitude pair the same way the
second and third carry theirs (the #4421 folded finding, the #4299
class one window later): `alert_failure_count` and
`alert_total_runs` read the health step's published
`failure_count`/`total` outputs - the pair the alarm body the step
files carries while the record bound only the verdict, so the
number a health triage starts from (how many of the alert's runs
are failing, of how many) died in the step log - each optional env
(`ALERT_FAILURE_COUNT` / `ALERT_TOTAL_RUNS`) with the
literal-`unknown` absent-measurement default, a
non-negative-integer shape check and a polarity-only cross-check
against `ALERT_HEALTH` (a count bound while the outcome leg reads
`unknown` is a broken binding that exits 1 before any emission).
Both halves have landed (the script half by #4430, the workflow
half - the two bindings in the record step's env map, applied from
runbook Prevention spec 16's
`alert_failure_count`/`alert_total_runs` step-update by a
workflows-capable lane - by #4472's fix, PR #4473, held in both
directions by
`scripts/__tests__/alert-health-magnitude-wiring-doc-drift.test.mjs`
the same two-half shape the `ALERT_HEALTH` outcome leg's landing
took one landing earlier), so every record now carries both legs as
measured: the daily 06:30 UTC canary slot writes the pair the
health step publishes, and the literal `unknown` survives only as
the absent-measurement default on a skipped or dead step.
and any measured action on a
`query_error` status
(the dead alert query skips the patrol-liveness step, so nothing
could have filed). The `none` word is in the vocabulary and now has
its write: **every pass arm in `alert-canary.yml` writes the leg**
(issue #4269's three-writer wiring - the `COUNT -gt 0` arm of both
liveness steps and the `LATE_COUNT -eq 0` arm of the
scheduled-staleness step each publish
`canary_action=none` to `$GITHUB_OUTPUT` ahead of their `exit 0`),
all six alarm-arm writes moved to `$GITHUB_OUTPUT` ahead of the
`gh` calls they precede (the tap #1028 wiring's shape, so a `gh`
failure under `set -e` can no longer lose the write while the
filing may have landed), and the summary binding reads
`steps.scheduled-staleness.outputs.canary_action || steps.patrol-liveness.outputs.canary_action || steps.alert-liveness.outputs.canary_action || 'unknown'`
- the three-writer fall-through chain the #4249 fold comment's
two-term spec lacked, ordered last-run first (issue #4287): a chain
of ANY length reads the first real staleness detection's filing as
`action:"none"` on a pass-status run whenever its earlier terms are
always-written pass arms (the alert-first order #4269 landed did
exactly that - every pass arm's `none` write made the chain's later
terms unreachable on the runs where they mattered), so the chain
must read the last-run step - the only one whose output can be a
filing - before the pass arms that always write `none`, and a
future fourth writer step must be PREPENDED, never appended, the
invisible-filing shape the coherence guard accepts by design being
why the order, not the term count, carries the fix, so a green
window with all three windows green still records the honest
`action:"none"` instead of `"unknown"`. The workflow half
- an `if: always()` step in `alert-canary.yml` invoking the mode
with `PATROL_LIVENESS: ${{ steps.patrol-liveness.outcome || 'unknown' }}`
among its env bindings, the same final-record shape
`startup-failure-patrol.yml`'s summary step takes - has landed too
(runbook spec 12, applied by a workflows-capable lane): every canary
run now leaves the record on every exit path, and the wired state is
pinned in both directions by
`scripts/__tests__/canary-summary-wiring-doc-drift.test.mjs` (the
tap's `test_canary_summary_wiring_doc_drift.py` shape, its #901
family). The by-hand form still works from any checkout:
`REPOSITORY=kubestellar/console-kb CANARY_STATUS=pass RUN_COUNT=<n>
PATROL_LIVENESS=success
node scripts/workflow-failure-notify.mjs canary-summary`.

One more blind spot of the same shape, this time a whole set at
once: the eleven `schedule:`-bearing workflows other than the canary
itself had no detector that notices them stopping (the canary's two
liveness steps watched the alert and the patrol; #4135 closed only
the patrol). Since the issue
[#4256](https://github.com/kubestellar/console-kb/issues/4256)
landing, the canary's third step (`Check scheduled workflows ran
within their cadence`, the kubestellar-mcp #1636/#1660 shape) measures
every entry of the watch table pinned in
`scripts/lib/scheduled-set-staleness.mjs` (the other ten scheduled
workflows plus the patrol; `alert-canary.yml` itself stays exempt -
watching the watcher) against its cron period plus a grace (36h daily
and weekly, 6h on the 4x-daily platform-install-gen), files or
comments on one deduplicated
`Workflow failure: Scheduled Workflow Set` issue on an overdue
workflow, and binds its verdict into the canary record's
`scheduled_staleness` leg. The coverage map is pinned in both
directions by
`scripts/__tests__/scheduled-workflow-liveness-doc-drift.test.mjs`:
a workflow that gains a `schedule:` trigger without a watch-table
entry fails CI in the same PR. The step's capture shape carries the
mode's exit status past its `tee` (`PIPESTATUS[0]`, with no `|| true`
on the pipeline) so a dead staleness query reds the step instead of
reading an unmeasured window as the all-clean verdict - the
[#4263](https://github.com/kubestellar/console-kb/issues/4263)
defect 2 fix, pinned by the same drift suite.

A fifth blind spot of the same shape exists one workflow short: the
startup-failure patrol - the only detector for the correlated
`pull_request_target` `startup_failure` burst class the section above
records - has no liveness check of its own. The canary's count query
scopes to the alert workflow (`ALERT_WORKFLOW_FILE` in
`scripts/lib/alert-canary.mjs`), and the alert's gate reaches the
patrol only through `failure AND schedule`, so a patrol that silently
stops being scheduled (GitHub's 60-day inactivity auto-disable, a
dropped or renamed `schedule:` block, a manual disable in the Actions
UI) produces zero `workflow_run` events, zero gate evaluations and
zero signal anywhere, while every `pull_request` merge gate stays
green - the same liveness hole the canary closed for the alert
itself, one workflow short, and the exact pre-patrol blindness
[#4135](https://github.com/kubestellar/console-kb/issues/4135)
filed. The tested script half has landed (same PR as this
paragraph): `scripts/workflow-failure-notify.mjs` gained
`patrol-canary-run-count` (one `run_count=<N>` line from the Actions
API's own `.total_count` for the patrol's runs endpoint, the window
stated server-side, exit 1 on a failed query so a dead query can
never read as a clean or stale window) and `patrol-canary-body` (the
single-line alarm body with the schedule-trigger failure-mode
wording), pure helpers in `scripts/lib/patrol-canary.mjs`, coverage
in `scripts/__tests__/patrol-canary.test.mjs` /
`scripts/__tests__/workflow-failure-notify-patrol-canary-cli.test.mjs`,
and the runbook's spec 10 step (a
`Check startup-failure patrol ran in last 24h` step in
`alert-canary.yml`) is landed in the same PR: the canary job now
counts the patrol's own runs through `patrol-canary-run-count` and
raises the `Workflow failure: Startup Failure Patrol` alarm on a
zero-run window, so the patrol's liveness is watched by the same
canary that watches the alert's (the by-hand form in spec 10 still
works between canary runs).

A sixth blind spot of a different shape exists on the run side: the
run-that-never-starts class (a workflow run that enters `queued` and
never starts has no conclusion, no jobs and no events, so no
`workflow_run`-triggered arm can ever fire for it and no conclusion
reading can ever see it). The worst case is a PR-gating workflow
stuck this way: the check sits `queued` on the PR forever with no
failure to alert on, silently blocking the merge. The sibling
evidence shows the class is real and recurring - console 35 live
instances (oldest 2026-03-05), docs 27 (oldest 2026-05-12),
kubestellar-mcp 1 (queued since 2026-12-07), every one found by an
agent querying the Actions API by hand - and this repository holds
zero today, which is when the detector should land. **The tested
script half has landed**: `scripts/startup-failure-patrol.mjs` gained
the `stuck-queued-count` mode (one `run_count=<N>` line from the
Actions API's own server-computed `total_count` over a server-side
`created=*..<before>` window bounded by `STUCK_THRESHOLD_HOURS`,
default 6h - far above this repository's ~0s queue latency - plus
the status vocabulary line `clean` / `stuck` / `query_error`; exit 0
whether the count is zero or non-zero, since a non-zero count is the
detected state and the alarm branch belongs to the caller; exit 1 on
a failed or unparsable query or a malformed threshold, so a dead
query can never read as a clean window), with the pure helpers in
`scripts/lib/startup-failure-patrol.mjs` and coverage in
`scripts/__tests__/startup-failure-patrol.test.mjs` and the
in-process `scripts/__tests__/startup-failure-patrol-main.test.mjs`.
The workflow half has landed: the `Check for stuck queued runs`
step in `startup-failure-patrol.yml` (Prevention spec 13, applied)
invokes the mode on every patrol run whose list step succeeded,
dedupes its alarm onto the stable `Workflow failure: run stuck in
queued and never started` title through the tested
`select-tracker` mode, and files on a non-zero count while
concluding `success` - the outcome record's `stuck_status` leg
carries the detection, and the `exit 1` the branch used to end in
is dropped (issue #4360, the #4355 workflow half: redding the job
on a detection filed a false `Workflow failure: Startup Failure
Patrol` twin beside the real tracker). The outcome record carries both windows
a patrol run measures (the console #25737 landed shape, issue
#4188): its `stuck_status`/`stuck_run_count` legs are the stuck
window's verdict - `stuck` a detection, `query_error` a dead stuck
query at level `error`, the literal `unknown` an unbound measurement
(never a clean window) - sitting between the burst legs and
`lookback_hours`. Both halves have landed: the stuck step (with its
`id: stuck` outputs capture) sits before the record step and the
record step's env binds `STUCK_STATUS`/`STUCK_RUN_COUNT` from those
outputs, so every patrol run whose list step succeeded carries a
measured stuck verdict in the one grep-able record line.
The wired state is pinned in both
directions by `scripts/__tests__/stuck-queued-wiring-doc-drift.test.mjs`.
The stuck arm's action rides the record beside its measurements
(issue #4197, the console #25766 class, the layer above #4188): the
record's `action` leg names only the burst arm's filings, so the
stuck arm's filing has its own `stuck_action` leg from the closed
vocabulary `none|issue|comment|cancel_clean|unknown` - `none` a
MEASURED clean window, `issue`/`comment` the alarm branch's filing,
`cancel_clean` reserved for a self-heal sweep, `unknown` an unbound
action (never the measured did-nothing `none`). Both halves have
landed: the script half carries the record leg, the
vocabulary-validated `STUCK_ACTION` env and the `Stuck arm action`
summary row, and the workflow's stuck step writes `stuck_action` to
its outputs on every non-error exit path while the summary step
binds `STUCK_ACTION` from them, so every patrol run whose stuck step
ran carries the arm's measured action in the one grep-able record
line (a skipped or dead-before-publish stuck step still records the
honest `stuck_action: "unknown"`, never a false `none`).
The run-wide `action` leg beside those measurements is the burst
arm's own filings, and it is guarded like every other leg (issue
#4238, the homebrew-tap #1028 class wired here): the workflow binds
it through `env.PATROL_ACTION` (the burst steps' `comment`/`issue`
writes, the clean-window step's `clean_window`/`none`), the mode
validates it against the closed vocabulary
`none|issue|comment|clean_window|skipped|unknown`, and the
status/action pair must be one the workflow's own step gating can
produce - `pass` pairs with `none`/`clean_window`, `burst` pairs
with a filing word (never the measured did-nothing `none`, the
invisible-filing shape), and `query_error` pairs with `unknown`
(this repository's burst steps are gated behind the list step's
success, so no action word exists on a dead-query run here; the
vocabulary keeps the tap sibling's `skipped` word for a wiring that
ever adopts its shape). A by-hand run that binds no `PATROL_ACTION`
keeps every status and records `unknown`. The wiring pins in
`scripts/__tests__/startup-failure-patrol-doc-drift.test.mjs` hold
the binding, the four `PATROL_ACTION` writes and the guards in
place in both directions.
The by-hand form still works from any checkout between patrol runs:
`REPOSITORY=kubestellar/console-kb node
scripts/startup-failure-patrol.mjs stuck-queued-count`.

A seventh blind spot is the inverse of the sixth: a run that never
starts because its PR was a fork PR whose workflows were never
approved - and the PR merged anyway. A fork PR merged by tide while
carrying `needs-ok-to-test` leaves every `pull_request` workflow at
its head concluded `failure` with zero jobs (created at push, flipped
to `failure` at merge time, 404 logs, no prow test job either), so
the merged content lands with zero validation of any kind - and no
detector queried that shape: `list-runs` reads `startup_failure`
(these are plain `failure`), `stuck-queued-count` reads runs still
`queued` (these concluded), and a `workflow_run`-triggered arm can
never observe a run that never started. This repository carries six
instances (PR #4161/#4167, 12 zero-job red runs, merged 2026-12-11; PR
#4324, 9 zero-job red runs at head `97fe9ad5`, merged 2026-12-18 - the
wired step's first live catch, issue #4349, triaged green at the merge
commit the next morning: every skipped gate re-ran and passed, and the
narrower-than-9-runs residual is the three PR-only changed-file gates
with no push arm; PRs #4479/#4483, 18 zero-job red runs, merged
2026-12-28 - invisible to the wired detector until issue #4536's
flip-keyed window because both waited ~50h between push and merge, a
gap the created-keyed fetch could never span, triaged green 2027-01-01
(issue #4561): both changed files pass content validation, safety scan
and schema on current master, and both pinned charts (2.5.1 / 2.0.23)
are the upstream index's newest; and PR #4353, 9 zero-job red runs at
head `409c426f`, merged 2026-12-21 - doubly orphaned (issue #4561): a
53.7h push-to-merge gap put its flip outside the pre-fix
`created=`-keyed window AND outside the post-fix 26h flip-keyed window,
so no patrol on either side of #4536's re-key could ever see it; found
only by the hand replay, triaged green and superseded on master by
commit `21a954af`'s validated chart 31.3.4 bump); docs,
console-marketplace and homebrew-tap carried
five more the same December-11 week, and docs' issue
[#7929](https://github.com/kubestellar/docs/issues/7929) is the
canonical write-up. **The tested script half has landed** (this
repository's port of docs' #7929 landed shape, with the #4213 head
comparison): `scripts/startup-failure-patrol.mjs` gained the
`merged-fork-unvalidated-count` mode - a staged query (the
candidates page `status=failure&event=pull_request&created=<fetch-since>..*`
whose fetch bound is the `UNVALIDATED_WINDOW_HOURS` window (default
26h) pushed back 96h (`DEFAULT_UNVALIDATED_FETCH_WINDOW_HOURS`,
issue #4536: the class's `failure` conclusion only arrives at merge
time while `created=` keys on push time and the endpoint has no
server-side `updated=` filter, so a run pushed outside the window
whose flip sits inside it - the 51.5h push-to-merge gap of PRs
#4479/#4483 - would otherwise scroll out of every patrol's fetch;
the real window is restored client-side on each row's `updated_at`,
the flip instant, so the mode's semantics stay "merged within the
window"), then one
`repos/<repo>/actions/runs/<id>/jobs` total_count per candidate, then,
for each zero-job run, the PR resolution that compares the run's head
to the PR's current head: `commits/<sha>/pulls` first, the
`pulls?head=<owner>:<branch>&state=all` fork recovery when that
answers empty, the fork-PR blind spot docs' ci-maintainer lane
verified live on docs#7954; the recovery's `head` parameter takes
the `<owner>:<branch>` form only - GitHub answers the full
`<owner>/<repo>:<branch>` form with an empty array even when the PR
exists, verified live on PR #4161 (#4218), so the builder cuts the
run's `head_repository.full_name` to its owner segment) that
prints `run_count=<N>` plus the status vocabulary line `clean` /
`detected` / `query_error`; exit 0 whether the count is zero or
non-zero, since a non-zero count is the detected state and the alarm
branch belongs to the caller; exit 1 on a failed or unparsable query
at any stage, a capped candidate walk, or a malformed window, so a
dead query can never read as a clean window - with one carve-out
(issue #4220): a dead or unparsable jobs query on a run the head
comparison already excludes (a superseded head, a closed-unmerged
PR) defers to the classification and continues with a stderr
warning, because such a run cannot count whatever its jobs endpoint
would say (measured live: GitHub 502'd one run record's jobs
endpoint for 40+ minutes while every sibling endpoint answered, and
without the carve-out that single corrupt record would have reddened
the first wired patrol window); the carve-out is one-sided - a dead
jobs query on a final-head run or an unresolved resolution keeps the
exit-1 contract - with the pure helpers
in `scripts/lib/startup-failure-patrol.mjs` and coverage in
`scripts/__tests__/startup-failure-patrol.test.mjs` and the
in-process `scripts/__tests__/startup-failure-patrol-main.test.mjs`.
The head comparison is the docs #7953 false-positive fix (#4213):
only a zero-job run at the PR's FINAL head counts - a run at a
superseded head (the pre-approval pushes of a fork PR approved
mid-flight, whose merged content ran green at its final head) and a
run whose PR closed unmerged (content never landed) do not count,
while a dead or empty PR resolution still counts, so an unresolved
lookup never reads as an exclusion.
The workflow half has landed: the patrol's
`Check for merged-without-validation runs` step (Prevention spec 14
of the incident-response runbook) invokes
`merged-fork-unvalidated-count` on every patrol run whose list step
succeeded, and the wiring drift pins in
`scripts/__tests__/merged-fork-unvalidated-wiring-doc-drift.test.mjs`
hold this entry and the runbook's detection section to the wired
state in both directions. The `patrol-summary` outcome record already
carries the window (the stuck-legs shape): its
`unvalidated_status`/`unvalidated_run_count` legs default to the
literal `unknown` - never `clean`/`"0"` - so an absent measurement
cannot read as a measured clean window, a bound status is validated
against the `clean`/`detected`/`query_error` vocabulary and
cross-checked against its count, and a `query_error` exits 1 after
emitting (the same rules the stuck legs carry). The unvalidated arm's
action rides the record beside its measurements too (issue #4234,
the #4197 stuck-action class one window later): the workflow step
already writes `unvalidated_action` outputs on its three non-error
exit paths, and the summary step binds `UNVALIDATED_ACTION` to them
(the #4234 workflow half, landed from Prevention spec 14's update),
so every record carries the measured action - the literal `unknown`,
never `none` the measured did-nothing word, when the step was
skipped or wrote nothing - held to that state in both directions by
the `SUMMARY_STEP_BINDS_UNVALIDATED_ACTION` recorded-state pin in
the same wiring suite. The by-hand backstop
works from any checkout between patrol runs:
`REPOSITORY=kubestellar/console-kb node
scripts/startup-failure-patrol.mjs merged-fork-unvalidated-count`.

A further blind spot of the same family, the event-triggered
reusable-caller class (issue #4311):
`add-help-wanted.yml`, `assignment-helper.yml`,
`copilot-dco.yml`, `feedback.yml` and `label-helper.yml` fire on
`issues`, `issue_comment` and `pull_request` events and delegate
their job bodies to `kubestellar/infra` reusables at a pinned SHA -
no startup-failure detector this repository ran could see them fail
at startup (the alert's `workflow_run` watch list arms for completed
runs of watched names, and GitHub never starts the downstream run
for a `startup_failure` source; the patrol's burst projection
filters to `pull_request_target`; the staleness table keys on
`schedule:`-bearing files only). The confirmed instance:
`feedback.yml` sat in continuous `startup_failure` 3.4 days in Aug
2026 before a chance agent audit found it (#3068/#3069/#3071).
**Both halves have landed**: the
`event-caller-failure-count` mode of
`scripts/startup-failure-patrol.mjs` (pure helpers in
`scripts/lib/startup-failure-patrol.mjs`, pinned by
`scripts/__tests__/startup-failure-patrol.test.mjs` and the
in-process `scripts/__tests__/startup-failure-patrol-main.test.mjs`)
counts the window's `startup_failure` runs whose workflow name is in
`EVENT_CALLER_WATCH_TABLE` - a page-walk of the repository-wide runs
query over `EVENT_CALLER_WINDOW_HOURS` (default 26h) with BOTH
window bounds server-side (`created=<since>..<until>`, the upper
bound the walk's own clock, floored to the second: an open-ended
`..*` page serves the repository's newest matching runs, so the
founding Aug window re-read by hand counted zero watched names for a
window that held 29) with the name filter riding in the `--jq`
projection (`buildEventCallerPageJq`), pagination keyed on each
page's RAW run count (a full mixed page is the incident shape), a
stop on the first partial page, and a fatal page-cap exhaustion -
printing `run_count=<N>` plus
`clean`/`detected`/`query_error`, exit 0 whether the count is zero
or non-zero (a non-zero count is the detected state, the alarm
branch belongs to the caller) and exit 1 on a failed or unparsable
query, a malformed window, or a page-cap-exhausted walk (a truncated
window must never read as a clean one). The workflow half is the patrol's
`Check for event-caller startup failures` step (Prevention spec 18),
invoking the mode on every patrol run whose list step succeeded and
deduplicating onto the stable tracker title `Workflow failure:
event-triggered workflow failing at startup`. The watch table is
pinned in both directions by
`scripts/__tests__/event-caller-watch-table-drift.test.mjs`, so a
sixth event-triggered infra-delegating caller that no other detector
covers cannot land un-enumerated, and an entry whose workflow file
was deleted cannot linger. The `patrol-summary` outcome record
carries the window's verdict in its `event_caller_status`/
`event_caller_run_count` legs and the arm's filing in its
`event_caller_action` leg (the stuck-legs shape one window later:
`unknown` defaults never read as clean, a bound status is validated
and cross-checked against its count, a `query_error` exits 1 after
emitting). The by-hand backstop works from any checkout between
patrol runs: `REPOSITORY=kubestellar/console-kb node
scripts/startup-failure-patrol.mjs event-caller-failure-count`.

Separately, the section 2 "known exception" above (`cncf-mission-gen.yml`'s
`--admin` auto-merge bypassing `Mission Safety Scan` and `Validate Mission Schema`)
is now resolved: PR [#3418](https://github.com/kubestellar/console-kb/pull/3418)
added a `requiredChecksPassed()` gate to `scripts/score-and-merge-mission-prs.mjs`
that queries both checks before the `--admin` merge and leaves the PR open with
an explanatory comment otherwise, closing
[#3157](https://github.com/kubestellar/console-kb/issues/3157).

Separately, the section 2 "fourth known exception" above
(`kb-quality-enforcement.yml` never scoring `runbooks/**/*.json`-only PRs) is
now resolved: PR
[#3633](https://github.com/kubestellar/console-kb/pull/3633) (merged
2026-10-02) extended that workflow's diff pathspec to include
`runbooks/**/*.json` alongside `fixes/**/*.json`, closing
[#3631](https://github.com/kubestellar/console-kb/issues/3631).

The section 2 "second known exception" above (`mission-safety-scan.yml`'s
scan-step file selection omitting `runbooks/**` despite the workflow's own
trigger watching it) is now resolved: PR
[#3444](https://github.com/kubestellar/console-kb/pull/3444) (merged
2026-09-17) rewired the "Scan for dangerous commands" step to call
`scripts/mission-safety-scan.mjs`, whose `git diff` pathspec already covers
both `fixes/**` and `runbooks/**`. Verified on current `master`:
`.github/workflows/mission-safety-scan.yml`'s file-selection command
includes `'runbooks/**/*.json' 'runbooks/**/*.yaml' 'runbooks/**/*.yml'`
alongside the `fixes/**` globs.

The section 2 "third known exception" above (`validate-schema.yml` never
validating `runbooks/**`) is now fully resolved:
`scripts/validate-schema.mjs`'s `--all` branch discovers files under
`runbooks/` (weekly/push sweep covers all 10 `runbooks/*.json` files), and
the remaining PR-mode gap was closed in PR
[#3410](https://github.com/kubestellar/console-kb/pull/3410), which extended
`validate-schema.yml`'s "Find changed files (PR only)" `git diff` pathspec
with the `runbooks/**/*.json`/`*.yaml`/`*.yml` globs so a `runbooks/**`-only
PR is no longer skipped, closing
[#3255](https://github.com/kubestellar/console-kb/issues/3255).

Separately, `fuzz.yml` (daily, `0 6 * * *`, plus every PR/push to `master`)'s
structured-CI-observability gap tracked as
[#3316](https://github.com/kubestellar/console-kb/issues/3316) is now fixed:
PR [#3431](https://github.com/kubestellar/console-kb/pull/3431) (merged
2026-09-17) replaced the inline `node --input-type=module` heredocs with
calls to the standalone `scripts/fuzz-json-fixtures.mjs` and
`scripts/fuzz-mission-scanner.mjs` scripts, added step `id`s, and added an
`if: always()` "Post fuzz summary" step that writes a per-step results table
to `$GITHUB_STEP_SUMMARY` via `scripts/render-ci-step-summary.mjs`. Verified
on current `master`: `.github/workflows/fuzz.yml`'s final step is exactly
this summary. The diff preserved in
[`runbooks/fuzz-yml-ci-summary-gap.md`](../runbooks/fuzz-yml-ci-summary-gap.md)
was never applied as such — #3431 solved the same gap with a different,
already-merged implementation — so that runbook is now historical context
only, not a pending action.

`render-ci-step-summary.mjs`'s `KNOWN_EVENTS` registry is the single
choke point for every structured step summary those workflows post, and
an event the registry does not know is silently dropped (placeholder,
not error) — the gap class that hit `mission-content-validation-summary`
after #3658 landed without registering it (issue
[#3978](https://github.com/kubestellar/console-kb/issues/3978), fixed by
PR [#3979](https://github.com/kubestellar/console-kb/pull/3979)). Two
more emitters had the same drop — `mission-freshness-audit-summary`
(#3977) and `cncf-mission-generation-summary`, whose per-batch record is
otherwise unreachable once the generate job ends — registered and
guarded
by issue [#3998](https://github.com/kubestellar/console-kb/issues/3998)'s
registry-drift test, which diffs `KNOWN_EVENTS` against every
`summary()` emitter in `scripts/` on every `Scripts Tests` run, so the
next emitter without a registry entry (or a self-surfacing exemption)
fails CI instead of posting a placeholder. Piping a script's log through
`node scripts/render-ci-step-summary.mjs --event <event> --title <title>`
now works for both new events; wiring either into a workflow step
remains a `.github/workflows/**` change (see the freshness audit's
script header for the ready-to-run invocation). The generator's run
itself now also mirrors the record into `$GITHUB_STEP_SUMMARY` as the
standard two-column table (issue
[#4450](https://github.com/kubestellar/console-kb/issues/4450)): its
workflow reconstructs counts by grepping `**Mission PRs created:**`
markdown out of the free-text report, losing `batchIndex` and
`durationMs` entirely, so the table `generate-cncf-missions.mjs`
appends after its `summary()` emission — from the same
`CNCF_MISSION_GENERATION_SUMMARY_ROWS` the renderer's registry entry
reads, on the empty-batch early return as well as the completion path —
is the run's only bounded Summary-tab surface. The freshness audit's
wiring has since landed: `.github/workflows/mission-freshness-audit.yml`
runs the script weekly (Monday 07:30 UTC), exports `GITHUB_TOKEN` to it
so its GitHub `releases/latest` fallback runs inside the authenticated
5,000/hour budget instead of the 60/hour anonymous one (the
misclassification PR
[#4020](https://github.com/kubestellar/console-kb/pull/4020) closed in
the script), uploads the JSON report as an artifact, and posts the
`mission-freshness-audit-summary` tier counts to the step summary.
The audit's directory scope covers the whole install catalog since
issue [#4388](https://github.com/kubestellar/console-kb/issues/4388)
(2026-12-22): before it, the workflow step hardcoded `--fixes-dir
fixes/cncf-install` and the script's default matched, so the second
install-mission directory, `fixes/platform-install` (65 missions), sat
outside every freshness detector - six of its missions were broken
(pinned chart versions no longer present in their indexes) and five
more stale, all invisible until someone noticed the drift by hand. The
widening landed as both halves in one change: the script accepts
`--fixes-dir` repeated and/or comma-separated with both directories as
its default, and the workflow's audit step names both; every tier row
in the report and the tracker body carries the directory it came from
(the two directories share file names today - `README.md` and
`install-openeverest.json` - so a bare file name does not identify a
mission), pinned by
`scripts/__tests__/mission-freshness-audit-scope-drift.test.mjs`.

The audit's finding-delivery half is wired. Issue
[#3975](https://github.com/kubestellar/console-kb/issues/3975)'s
proposed action step 3 asked for "a weekly workflow running the audit
**and filing one issue per tier when the counts grow**"; the workflow
that landed first ran the audit and stopped at the step summary and the
report artifact - places no one is paged on - and the filing half was
left as "a future enhancement" with no open tracker when #3975 closed.
A catalog that rots between two Mondays therefore produced no automated
signal of any kind: the audit always exits 0 by design (it reports, it
does not gate), and the alert workflow watching it covers the audit
*dying*, not the audit *finding something*. **The tested script half has landed**:
`scripts/mission-freshness-audit.mjs` gained a
`tier-body` mode that renders the per-tier tracking issue/comment body
from the JSON report the workflow already writes (`tier-body
--report <path>`, with `REPOSITORY` required and `NOW` /
`AUDIT_RUN_URL` optional; exit 1 on a missing env var, an unreadable
report, or JSON that is not an audit report, so a broken render fails
the calling step instead of filing an empty body), covered by
`scripts/__tests__/mission-freshness-audit-tier-body.test.mjs`. The
workflow half - a step filing or commenting on one deduplicated
open issue titled with the `Catalog freshness:` prefix, labeled
`kind/bug,lifecycle/frozen` so `stale.yml` cannot auto-close an
unresolved rot tracker - landed 2026-12-16 (issue
[#4290](https://github.com/kubestellar/console-kb/issues/4290)): the
"File or comment the tier-growth issue" step in
`.github/workflows/mission-freshness-audit.yml` runs the `tier-body`
render on the report the audit step wrote and comments on the open
`Catalog freshness:` tracker or creates one, so a growing tier now
posts a comment a human is notified on instead of dying in the step
summary. The applied YAML is recorded in the incident-response
runbook's "Prevention (specs tracked, not implemented by this runbook)"
section, spec 6 (the durable in-repo spec home the #4065
closing-keyword drift demanded; before it, the spec was readable only
inside closed #4063, and a closed issue is not a durable home for a
spec). The `unknown` tier the body renders is split into its two
populations since issue
[#4458](https://github.com/kubestellar/console-kb/issues/4458): the
unpinned missions (the `UNPINNED_REASON` rows - no version pin
anywhere in the mission JSON, a catalog verdict: 36 of the 65
`fixes/platform-install` missions on 2026-12-25, the population the
#4388 widened scope made the majority of the tier, 38 of 89 unknown
rows) render under their own `Unpinned missions` sub-heading with an
explanatory sentence, and the audit-side unknowns (rate-limited or
dead lookups, unreachable indexes, symbolic pins) under `Audit-side
unknowns`, each sub-section carrying its count; the remediation
paragraph names both with their opposite responses, where before the
#4388 widening it told the responder every unknown row was an
audit-side limitation (true of the pre-widening catalog's 36/36, false
of the widened catalog's majority - the first widened-scope tracker
would have deprioritized 38 unpinned missions as rate-limit noise).
Every unknown row also carries a reason since the same issue: a pin
that exists but does not parse as a version (`latest`, `redirect`,
`server`, `main`) gets its own `not version-shaped` reason instead of
arriving reason-blank, held by the same suite.

The startup-failure patrol has the same half-wired shape for its own
two silent modes. The patrol (`.github/workflows/startup-failure-patrol.yml`,
landed 2026-12-07) gates every post-list step on
`run_count != '0'`, which leaves two gaps on the paths that matter
most: on a **clean window** the patrol goes green and silent, so the
burst-tracking issue's close condition ("the burst clears **and** a
patrol window reports a clean pass") has no detector for its second
half and the tracker waits forever for an all-clear the patrol never
delivers; and on **every** path the run leaves no structured outcome
record, so a clean window, a detected burst and a dead query are
indistinguishable in the job log. **The tested script half has
landed**: `scripts/startup-failure-patrol.mjs` gained a
`clean-window-body` mode (renders the resolution comment a clean
window owes the still-open tracker; does not close the issue, so
ending an incident stays a human act) and a `patrol-summary` mode
(emits the `startup-failure-patrol-summary` structured line via
`lib/logger.mjs`'s `summary()` helper plus the `$GITHUB_STEP_SUMMARY`
table; `PATROL_STATUS` keys on the list step's *outcome*, and
`query_error` carries `run_count` as the literal `unknown` and exits
1, so a dead query can never read as a clean window), covered by
`scripts/__tests__/startup-failure-patrol.test.mjs` and registered in
`render-ci-step-summary.mjs`'s KNOWN_EVENTS. The workflow half has
landed: `.github/workflows/startup-failure-patrol.yml` now carries
the clean-window comment step (gated on `run_count == '0'`, with the
dedup check widened to run on a clean window too) and the final
`if: always()` outcome-record step, the exact step YAML the
incident-response runbook's Prevention section spec 8 carried; the
spec home stays as the record of what landed.

The section 2 "fifth known exception" above (`mission-content-validation.yml`
never validating `runbooks/**` on PRs, despite triggering on it) is
**now closed**: the workflow's `git diff` pathspec was extended to
include `runbooks/**/*.json`/`*.yaml`/`*.yml` (PR [#3658](https://github.com/kubestellar/console-kb/pull/3658)
had consolidated the workflow's two validation steps into one but did
not touch the pathspec, so the gap survived it; tracked as #3292,
closed not-planned on the same `workflows`-permission constraint as the
other exceptions above, then as #4210). The drift suite
`scripts/__tests__/mission-content-validation-pathspec-drift.test.mjs`
(landed via #4211) enforces the fixed state in both directions: if the
pathspec ever narrows back to `fixes/**`-only, the suite reds until
this wording returns.

Separately, the section 5 gap above (`scripts-tests.yml`'s `Run tests` step
carrying `continue-on-error: true`) is now resolved: PR
[#3417](https://github.com/kubestellar/console-kb/pull/3417) removed the
flag and added coverage measurement, closing
[#3199](https://github.com/kubestellar/console-kb/issues/3199).

A new identity-gate gap surfaced in `ai-fix.yml`, the same class the
"second known exception" patched in `copilot-automation.yml`: that
workflow's `copilot-automation` job has carried an `if:` gate (PR
[#3724](https://github.com/kubestellar/console-kb/pull/3724), closing
[#3723](https://github.com/kubestellar/console-kb/issues/3723)) restricting
its `pull_request_target` trigger to the exact `Copilot` PR author since
2026-09, but `ai-fix.yml`'s `ai-fix` job — which also triggers on
`pull_request_target: { types: [opened] }` and calls a reusable workflow
with `contents: write`, `issues: write`, `pull-requests: write` — was never
given the equivalent gate. Verified on current `master`:
`.github/workflows/ai-fix.yml`'s `ai-fix` job has no `if:` key at all, so
any externally-opened pull request unconditionally triggers the privileged
job. Filed as `[operations]` issue
[#3778](https://github.com/kubestellar/console-kb/issues/3778) with the
exact one-line diff — editing `.github/workflows/*.yml` needs `workflows`
permission this contribution's credentials do not have, the same
constraint as the section 2/5 exceptions above.

A deeper gap in the same job surfaced on inspection of `cncf-mission-gen.yml`'s
`collect` job: the "Commit search state" step's 3-attempt retry loop for
`git push origin master` has no check after the loop for whether any attempt
actually succeeded. If every rebase/push attempt in the loop fails, the `for`
loop still ends with exit 0 — no command outside an `if`/`||` guard returns
non-zero — so the step, the `collect` job, and the whole scheduled run all
report **success** even though `search-state.json` was never pushed. Because
`scheduled-workflow-failure-issue.yml`'s alert only fires on
`conclusion == 'failure'`, this exhaustion path produces no alert at all —
a stronger gap than either of the two `runbooks/incident-response-search-state-corruption.md`
"Prevention (tracked, not implemented)" items (a PR-time JSON check and an
`if: failure()` alert), neither of which would catch a job that never
fails. Filed as `[telemetry]` issue
[#3785](https://github.com/kubestellar/console-kb/issues/3785) (closed
by its docs-only companion, so the spec's durable home is the
scheduled-workflow-failure runbook's ["Prevention (specs tracked, not
implemented)"](../runbooks/incident-response-scheduled-workflow-failure/prevention-specs.md#prevention-specs-tracked-not-implemented-by-this-runbook)
section, spec 3) with the exact replacement diff (a `PUSHED` flag plus a
final `exit 1` with an `::error::` annotation and step-summary warning if
the loop exhausts), same `workflows`-permission constraint as the
exceptions above.

An eighth gap of the same family exists on the one repo-local check the
structured-record convention never reached: `actionlint.yml` ("Lint
Workflows") is a PR-gated check (`docs/BRANCH_PROTECTION.md`'s
required-status-checks row deliberately excludes it because its path
filter means it does not report on every PR) whose green runs leave nothing
machine-readable behind - no `*_SUMMARY:` line in the step log, no
`$GITHUB_STEP_SUMMARY` entry, no scanned-file count. A green run's
downloaded log carries only the runner's docker-build noise around the
`rhysd/actionlint` container invocation (verified live on run
[49391372236](https://github.com/kubestellar/console-kb/actions/runs/49391372236):
exactly one line between the docker-run command and the post-job
cleanup). Every other repo-local check workflow already emits a
structured record (`scripts-test-summary`, `jscpd-ratchet-summary`,
`exec-sites-ledger-summary`, `schema-validation-summary`,
`kb-quality-ci-summary`, `mission-safety-scan-summary`,
`mission-content-validation-summary`, `mission-freshness-audit-summary`,
`startup-failure-patrol-summary`, `alert-canary-summary`,
`burst-tracker-close-audit-summary`, `build-index-summary`,
`mission-scan-summary`, `mission-auto-merge-summary`; `mission-scan-summary`
is additionally emitted before its report and in bounded 16 KiB stdout
chunks, because the Actions runner stores only the first 64 KiB of a
single oversized stdout write and the pre-fix single ~452 KB report write
silently dropped the record on every `--all` run - the issue #4338 loss
class, live on every push/schedule/dispatch run of `Scan Mission Files`
from PR #3324's landing until that fix), and because the
job is `pull_request`-triggered (not `schedule`), the
`workflow_run`-watched alert never fires for it either: a red run's
only observable is the red check icon on the PR itself. The tested
script half has landed: `scripts/lint-summary.mjs` with its pure
helpers in `scripts/lib/lint-summary.mjs` emit the bounded
`actionlint-summary` record (status, job, file_count, repository),
keyed on the job's own outcome through `LINT_JOB_STATUS` - never on
the job's log, because the log is exactly what the gap leaves empty -
with `file_count` derived from the scanned `.github/workflows/`
directory at run time (the homebrew-tap sibling's landed
`actionlint_summary.sh` shape, its #712/#810 family: the tap's
`file_count: 0` instance is what a pasted count produces), the event
registered in `render-ci-step-summary.mjs`'s `KNOWN_EVENTS`, and
coverage in `scripts/__tests__/lint-summary.test.mjs` (in-process,
per the CLI entry coverage floor). The wiring half - one
`if: always()` step in `.github/workflows/actionlint.yml` - landed
too (runbook Prevention spec 15, applied by a workflows-capable
lane): the lint job now emits the `actionlint-summary` record on
every exit path, keyed on the job's own outcome through
`LINT_JOB_STATUS`, so a green or red lint run leaves a grep-able
record and a derived scanned-file count behind. The by-hand form
still works from any checkout between runs:
`LINT_JOB_STATUS=success REPOSITORY=kubestellar/console-kb node
scripts/lint-summary.mjs`.

A ninth blind spot of the same family exists on the alert itself:
the alert workflow's own job-level `failure` mode has no detector.
The canary's first step (`Check alert workflow ran in last 24h`)
answers liveness - "did the alert run at all" - and must count
conclusions-free to answer it (the alert's runs are overwhelmingly
`skipped`, so a conclusion filter cannot distinguish ran from dead).
But that same property makes it blind to health: an alert fleet stuck
at 100% `failure` reads `run_count=100` and the canary's own outcome
record prints `status: "pass"` while every job-level failure alert it
owes the watched workflows is offline. The `patrol_liveness` and
`scheduled_staleness` legs measure other workflows; the
`startup_failure` mode is uncovered by physics (a `workflow_run` arm
never fires for a source run that failed at startup, and the alert
cannot watch itself - the self-listing boundary spec 5 records); the
patrol scopes to `pull_request_target` `startup_failure` bursts; and
the scheduled-set staleness watch reads only run age, which a failing
run keeps fresh forever. Verified on master @ `b621d3d4`: the alert
holds zero failures ever (55 `success`, ~2500 `skipped`), which is
when the detector should land, before the first instance - the same
reasoning the sixth blind spot's stuck-queued detector used. The
alert's own job steps are not immune to the classes this repository
has already recorded on sibling workflows (a failed `npm ci`, the
dedup query's dead-query exit 1 - by design - and the
`gh issue create` filing call; the `pr-verifier.yml` postmortem
records five silent-failure incidents of exactly this family before
#3441 broke the cycle). **The tested script half has landed**: the
`alert-canary-failure-count` and `alert-canary-failure-body` modes of
`scripts/workflow-failure-notify.mjs`, with the pure helpers
(`healthJq`, `buildHealthArgv`, `alertHealthStatus`,
`renderAlertHealthBody`) in `scripts/lib/alert-canary.mjs`, covered
by `scripts/__tests__/alert-canary.test.mjs` and the in-process
`scripts/__tests__/workflow-failure-notify-alert-health-main.test.mjs`.
The wiring half - one `Check the alert workflow's recent runs
succeeded` step in `alert-canary.yml`, beside the liveness step -
landed too (runbook Prevention spec 16, applied by a
workflows-capable lane): of the runs the liveness step counted, the
step asks how many concluded `failure`/`startup_failure` through the
tested `alert-canary-failure-count` mode, dedups onto the alert's
own `Workflow failure:` tracker shape, and reds the canary job on a
detected window, so an alert fleet stuck failing can no longer read
as a healthy canary. The by-hand form still works from any checkout
between canary runs:
`REPOSITORY=kubestellar/console-kb node
scripts/workflow-failure-notify.mjs alert-canary-failure-count`.

A tenth gap of the same family exists on the three Scope-table workflows
that run no repo script: `codeql.yml` ("CodeQL Security Analysis"),
`scorecard.yml` ("OpenSSF Scorecard") and `stale.yml` ("Stale Issues")
are in the scheduled-workflow-failure runbook's Scope table and watched
by the `scheduled-workflow-failure-issue.yml` alert, but the alert only
fires on `conclusion == 'failure'` - nothing records that a run RAN or
what its job-level outcome was. A green run's downloaded log carries
only runner noise (verified live 2026-12-16 on runs 49741680316,
49734549778 and 49683484606: zero `SUMMARY` record matches in any of
the three, while the newest Fuzzing run carries fourteen distinct
structured records; the homebrew-tap and console-marketplace siblings
closed the same three-workflow class for themselves, #1059/#1060 and
#1391/#1392). Both halves have landed. The tested script half:
`scripts/scan-summary.mjs` with its pure helpers in
`scripts/lib/scan-summary.mjs` emit the bounded `scan-summary` record
(status, workflow, job, matrix, repository), keyed on the job's own
outcome through `SCAN_JOB_STATUS` - never on the job's log, because the
log is exactly what the gap leaves empty - with the per-workflow legs
derived from the `SCAN_WORKFLOW_JOBS` table rather than pasted, the
event registered in `render-ci-step-summary.mjs`'s `KNOWN_EVENTS`, and
coverage in `scripts/__tests__/scan-summary.test.mjs` (in-process, per
the CLI entry coverage floor). The workflow half has landed too: an
`if: always()` summary step inside `codeql.yml`'s `analyze-javascript`
job reading `job.status`, and a `needs`-reading `if: always()` summary
job beside each reusable-caller workflow in `scorecard.yml` and
`stale.yml`, each invoking `node scripts/scan-summary.mjs` with the
job's own outcome expression - every scheduled, push and dispatch run
of the three workflows now emits the record, and the drift suite
(`scripts/__tests__/scan-summary-wiring-doc-drift.test.mjs`) holds the
wired state in both directions: a workflow that drops its step goes
red there while this entry says the record is wired. The by-hand form
still works from any checkout between runs:
`SCAN_JOB_STATUS=success SCAN_WORKFLOW=stale
REPOSITORY=kubestellar/console-kb node scripts/scan-summary.mjs`.

An eleventh gap of the same family exists on the alert layer's
dispatch workflow itself: `scheduled-workflow-failure-issue.yml`
("Open Issue on Scheduled Workflow Failure") files every
`Workflow failure:` tracker the records above justify, but its own
runs leave no bounded, machine-readable record - no `*_SUMMARY:` line
in any step log, no `$GITHUB_STEP_SUMMARY` entry. Verified live
2026-12-18 on firing run 49734672045 (concluded `success` after
commenting on tracker #4278): zero `SUMMARY` record matches in the
whole log, the only evidence of what the run did being the echoed
`gh issue comment` block and the resulting issue-URL line. The
skipped majority is worse: 5499 lifetime runs with the newest 100 all
`skipped` (the `if:` gate correctly rejecting green watched
completions), and a skipped run produces zero log lines at all, so
"the alert saw a green run and correctly did nothing" and "the
alert's gate drifted so far it never admits anything" read
identically from the Actions tab - the canary's liveness leg covers
the never-triggers direction and its health leg the failing one, but
neither says what a single run DID. This is the class both siblings
closed for the same workflow this week (homebrew-tap #1113, closed by
PR #1115; console-marketplace #1428, closed by PR #1430). The tested
script half has landed: `scripts/alert-issue-summary.mjs` with its
pure helpers in `scripts/lib/alert-issue-summary.mjs` emit the
bounded `alert-issue-summary` record (status, job, action,
watched_count, repository), keyed on the job's own outcome through
`ALERT_ISSUE_JOB_STATUS` - never on the job's log, because the log is
exactly what the gap leaves empty - with the `action` leg naming what
the filing arms did (`comment`/`issue`, `none` for a measured
did-nothing, the literal `unknown` when unmeasured - never `none`, so
a gated-out run and a measured did-nothing stay distinguishable), a
status/action coherence guard that refuses the pairs a wired run can
never produce, and `watched_count` derived at run time from the
workflow's own `on.workflow_run.workflows:` watch list (never a
pasted constant, the homebrew-tap #810 lesson). `skipped` maps to
`skip` at info level and exit 0 - the job's correct, by-design state
for a green source run (the polarity the tap sibling's landed script
established) - so a wired `if: always()` summary job never reddens
every by-design skip. The event is registered in
`render-ci-step-summary.mjs`'s `KNOWN_EVENTS`, and coverage is in
`scripts/__tests__/alert-issue-summary.test.mjs` (in-process, per the
CLI entry coverage floor). The wiring half - the two filing steps'
write-ahead `alert_issue_action=` output re-publications, the
job-level output lift, and one `if: always()` summary JOB that
`needs` the gated `open-issue` job and reads
`needs.open-issue.result` (never a step inside the gated job: a
step-level `if: always()` cannot override a job-level gate, so the
record would never land on the skipped majority - issue #4336, the
homebrew-tap #1124 class) - landed too (runbook Prevention spec 19,
applied by a workflows-capable lane): every dispatch run, firing or
gate-skipped, now leaves its `alert-issue-summary` record naming the
job's outcome and the filing action it took. The by-hand form still
works from any checkout between runs: `ALERT_ISSUE_JOB_STATUS=success
ALERT_ISSUE_ACTION=comment REPOSITORY=kubestellar/console-kb node
scripts/alert-issue-summary.mjs`.

A twelfth gap of the same family existed on the dedup ledger's own
merge step: `scripts/merge-search-state.mjs` - the CLI the
`collect` job's "Merge search state files" step of
`cncf-mission-gen.yml` has invoked since #3197 - was the one
remaining workflow-invoked script whose runs left no bounded,
machine-readable record. Verified live on run 51261580870
(2026-12-23, all jobs green): the step's whole output was one
free-text line (`Merged search state: 264 projects`), while every
sibling a workflow invokes already emitted one
(`schema-validation-summary`, `mission-scan-summary`, the three
generation records, `startup-failure-patrol-summary`,
`burst-tracker-close-audit-summary`, `alert-canary-summary` and the
rest). This is the step that owns the ledger #4176's ~weekly wipe
incident lived on, and the two corrupt-base paths did post
`$GITHUB_STEP_SUMMARY` warnings - but the healthy path and the
self-heal path left the one free-text line, and the per-batch parse
failures died as individual `log.warn` lines with no aggregate: a
week where every batch artifact arrived torn read, in the record
universe, identically to a clean one. The record has landed, and it
needed no workflow edit at all - the step already ran the script
(the difference from the eighth/tenth/eleventh gaps, whose workflow
halves needed a workflows-capable lane): `buildMergeSummaryRecord`
in `scripts/lib/search-state-merge.mjs` (beside the merge algorithm
and the #4176 `corruptBaseDecision` it reports on) builds the
bounded `search-state-merge-summary` record - `status`
(`pass`/`self_heal`/`guard_tripped`), `base_projects` (the salvaged
count on a corrupt base, the number the guard decided on),
`batch_files`, `batch_parse_failures`, `merged_projects` - which the
CLI emits through the shared `summary()` helper on every path,
emit-before-exit on the guard-tripped one (the #4176 exit-1 run is
the one whose counts a triage reads first), and mirrors into
`$GITHUB_STEP_SUMMARY` as a table through
`SEARCH_STATE_MERGE_ROWS`. A `self_heal` reads at info level (the
#3568 wedge fix firing is detection, not failure); only
`guard_tripped` reads error, matching the record's own level rule.
The event is registered in `render-ci-step-summary.mjs`'s
`KNOWN_EVENTS`, coverage is in-process in
`scripts/__tests__/merge-search-state-cli.test.mjs` and
`scripts/__tests__/search-state-merge.test.mjs`, and the
`scripts/__tests__/search-state-merge-summary-wiring-doc-drift.test.mjs`
suite holds the wiring in both directions: a workflow that drops its
`node scripts/merge-search-state.mjs` line goes red there while this
entry says the record is wired. The by-hand form works from any
checkout between runs: `cd <tmpdir with the state files> && node
scripts/merge-search-state.mjs`.

A thirteenth gap of the same family exists on the
`scripts-tests.yml` gate job the record convention never reached: the
`workflow-inline-drift` job (the copy-identity gate for inline
workflow logic, landed 2026-12-17 with the #4156 rewiring) is the one
job in that workflow - and the last repo-local gate job of any kind -
whose runs leave no bounded, machine-readable record: no
`*_SUMMARY:` line in the step log, no `$GITHUB_STEP_SUMMARY` entry,
no scanned counts. Verified live 2026-12-24 on run
[51490387124](https://github.com/kubestellar/console-kb/actions/runs/51490387124)
(the newest `Scripts Tests` run on master): zero
`{"event":"...-summary"}` matches in the downloaded job log, while
the same run's three sibling jobs - the test job, the duplication
ratchet, the exec-site ledger - each emit theirs. It is also the one
gate in the file whose exit contract is a one-release warning-only
ratchet (`WARNING_ONLY` in `scripts/check_workflow_inline_drift.py`,
pinned by its own python suite), so a drifted-copy tree, a clean
tree and a silently no-op tree all read identically green from the
Summary tab, with the drifted-pair count living only in
`::warning::` annotations the Actions UI collapses by default.
This is the #4023 gate-summaries class's fourth instance: the job
landed one week after that finding closed the class for its two
sibling ratchet jobs. **The tested script half has landed**:
`scripts/inline-drift-summary.mjs` with its pure helpers in
`scripts/lib/inline-drift-summary.mjs` emit the bounded
`inline-drift-summary` record (status
(`pass`/`warn`/`fail`/`unknown`), job, workflow_count,
run_block_count, pair_count, warning_only, repository), keyed on the
gate job's own outcome through `GATE_JOB_STATUS` - never on the
job's log, because the log is exactly what the gap leaves empty -
with the two counts derived at run time from the same
`.github/workflows/` directory the gate scans (never a pasted
constant, the homebrew-tap #810 lesson: the live tree measures 28
workflows / 86 run blocks, and the derivation follows the tree), and
`pair_count` reading the gate's own published count with the
literal-`unknown` absent-measurement default. `warn` is the gate
DETECTING drifted copies its warning-only ceiling held green - info
level, exit 0, the same polarity `stale` carries in the canary
record and `burst` in the patrol's; `fail` covers
failure/cancelled/skipped job outcomes alike (a skipped check is no
window at all); `unknown` must never read as a pass. The event is
registered in `render-ci-step-summary.mjs`'s `KNOWN_EVENTS` (its
rows in `INLINE_DRIFT_SUMMARY_ROWS`), coverage is in-process in
`scripts/__tests__/inline-drift-summary.test.mjs` (per the CLI entry
coverage floor, whose table carries the script's entry), and the
`scripts/__tests__/inline-drift-summary-wiring-doc-drift.test.mjs`
suite holds the wiring state in both directions. **Both halves have
landed**: the script half by PR #4442, and the workflow half (the
`Write inline-drift outcome record` step - `if: always()`, reading
`job.status` and the gate's `id: gate` step's published `pair_count`
output - added after the gate's two python lines in the
`workflow-inline-drift` job of `scripts-tests.yml`, with the gate
publishing its measured count to `$GITHUB_OUTPUT` before its exit
paths) is Prevention spec 21 in the scheduled-workflow-failure
runbook's prevention-specs section, applied 2026-12-24 by a
workflows-capable lane. The by-hand form works
from any checkout between runs:
`GATE_JOB_STATUS=success DRIFTED_PAIRS=0
REPOSITORY=kubestellar/console-kb node
scripts/inline-drift-summary.mjs`.

A fourteenth gap of the same family exists on the event-triggered
caller family's last watch-listed member: `pr-verifier.yml` ("PR
Verifier") is on the alert's `workflow_run` watch list (its
`startup_failure` arm) and in the scheduled-workflow-failure
runbook's event-triggered caller section, but on a healthy run its
own green conclusion leaves nothing machine-readable behind - no
`{"event":"...-summary"}` record line, no `$GITHUB_STEP_SUMMARY`
entry beyond one free-text sentence, no counts. Verified live on run
[51784591630](https://github.com/kubestellar/console-kb/actions/runs/51784591630)
(the newest `PR Verifier` run on master, 2026-12-25): zero
structured record matches in the downloaded job log, the only
step-summary write being `echo "PR title and body are present." >>
"$GITHUB_STEP_SUMMARY"`. Every repo-local check that runs a repo
script already emits one; this workflow runs none, so the record has
to come from a caller-side job keyed on the verify job's own outcome
expression. The skipped minority is the worst case: a `skipped` run
(the job-level `if:` gate rejecting a fork PR, 3 of the newest 100
runs, each producing a job with zero steps) reads identically to a
gate that drifted so far it never admits anything. This is the class
the homebrew-tap sibling closed for the same check
(`scripts/verify_pr_title.sh`, its `VERIFY_PR_TITLE_SUMMARY` record)
and this repository's alert-issue-summary record (the eleventh gap)
closed for the alert dispatch layer. **Both halves have landed**: the
script half is `scripts/pr-verifier-summary.mjs` with its pure helpers in
`scripts/lib/pr-verifier-summary.mjs`, emitting the bounded
`pr-verifier-summary` record (status
(`pass`/`skip`/`fail`/`unknown`), job, checked
(`both`/`fail`/`none`/`unknown`), repository), keyed on the verify
job's own outcome through `PR_VERIFIER_JOB_STATUS` - never on the
job's log, because the log is exactly what the gap leaves empty -
with the `checked` leg reading the check step's write-ahead output
with the literal-`unknown` absent-measurement default (never a
coerced `none`, so a gated-out run and a measured no-check stay
distinguishable), and a status/checked coherence guard that refuses
the pairs a wired run can never produce (a `skip` never reached its
check step; a `pass` never measured a failing check). `skip` is the
fork-PR gate working as designed - info level, exit 0, the same
polarity the alert-issue-summary record carries for its gate-skipped
majority; `fail` covers failure/cancelled job outcomes alike (both
leave the PR's verify duty unperformed); `unknown` must never read as
a pass. The event is registered in `render-ci-step-summary.mjs`'s
`KNOWN_EVENTS` (its rows in `PR_VERIFIER_SUMMARY_ROWS`), coverage is
in-process in `scripts/__tests__/pr-verifier-summary.test.mjs` (per
the CLI entry coverage floor, whose table carries the script's
entry), and the
`scripts/__tests__/pr-verifier-summary-wiring-doc-drift.test.mjs`
suite holds the wiring state in both
directions. The workflow half is wired:
`.github/workflows/pr-verifier.yml`'s `summary` job (the
Prevention spec 22 shape, applied) is one `if: always()` summary JOB
that `needs` the gated `verify` job and reads
`needs.verify.result` (never a step inside the gated job: a
step-level `if: always()` cannot override the job-level `if:` gate,
so the record would never land on the fork-PR skip - issue #4336,
the homebrew-tap #1124 class), and the verify job's check step
carries the write-ahead `checked=` output publication lifted through
the job's `pr_checked` output. The by-hand form works from any checkout between runs:
`PR_VERIFIER_JOB_STATUS=success PR_VERIFIER_CHECKED=both
REPOSITORY=kubestellar/console-kb node
scripts/pr-verifier-summary.mjs`.

A fifteenth gap of the same family exists on the run side, the
finished-jobs residue class (the sibling of the sixth blind spot's
run-that-never-starts class): a run whose jobs ran and completed
while the run-level record never closed sits `status=in_progress`,
`conclusion=null`, forever - and every detector this repository runs
is blind to it from both directions at once. No conclusion means no
conclusion-reading arm can see it (the alert's `workflow_run` arms
fire on `completed` events, `list-runs` queries runs that concluded
`startup_failure`, `merged-fork-unvalidated-count` filters runs that
concluded `failure`, `event-caller-failure-count` filters the same
`startup_failure` conclusions); a live-looking age means every
age-based read treats it as activity (the canary's liveness steps
and the staleness table read newest-run age, and a stuck run keeps
updating `created_at`/`updated_at`, so a workflow whose every run
sticks reads as perfectly alive); and the stuck-queued detector
queries `status=queued`, which a run stuck `in_progress` is outside
by definition. The worst case is strictly worse than the queued twin
to triage: a PR-gating workflow stuck this way holds a pending check
with green jobs behind it - the run's own log page looks healthy -
silently blocking the merge with no failure to alert on. The class
is org-proven, not hypothetical: kubestellar/console's Label Helper
run [30165202220](https://github.com/kubestellar/console/actions/runs/30165202220)
sat `status=in_progress`, `conclusion=null` since 2026-07-25 while
its one and only job completed `success` seven seconds after the run
was created - five months invisible to every layer, found only
because console issue #26612 replayed the runs query WITH the status
filter the endpoint provides (console's own hourly stuck-detection
patrol had been printing "No stuck workflow runs found" the whole
time: it queries the runs endpoint without the status filter, so it
only ever inspects the newest 30 runs and a run that stops producing
newer entries sinks below the default page within hours). The
sibling fix has already landed in console-marketplace (issue
[#1544](https://github.com/kubestellar/console-marketplace/issues/1544),
delivered as PR
[#1545](https://github.com/kubestellar/console-marketplace/pull/1545),
merged 2026-12-28), and the homebrew-tap sibling carries the same
finding open as
[#1251](https://github.com/kubestellar/homebrew-tap/issues/1251)
with its script half delivered. This repository reads
`total_count: 0` for `status=in_progress` today (verified live at
filing), which is when the detector should land - before the class's
next org-wide event, the same preventive reasoning the sixth blind
spot's stuck-queued detector used. **The tested script half has
landed**: the `stuck-inprogress-count` mode of
`scripts/startup-failure-patrol.mjs` counts the repository's runs
still `in_progress` older than `STUCK_INPROGRESS_THRESHOLD_HOURS`
(default 6h, deliberately a separate constant from the queued
twin's `STUCK_THRESHOLD_HOURS` - a queued run legitimately waits
minutes while an in_progress run legitimately runs for the job's
duration, and the two thresholds must be tunable apart) over the
server-side `created=*..<before>` window, reading the Actions API's
server-computed `total_count` (per_page=1, the exact-total
mechanism) so a fetched-page cap can never undercount it, printing
`run_count=<N>` plus the status vocabulary line
`clean`/`stuck`/`query_error` (the shared `runCountStatus` rule: a
dead or unparsable query is `query_error`, never a clean zero),
exiting 0 whether the count is zero or non-zero (a non-zero count is
the detected state, the alarm branch belongs to the caller) and 1 on
a failed or unparsable query or a malformed threshold, so a dead
query can never read as a clean window - with the pure helpers
(`buildStuckInprogressUrl`, `stuckInprogressStatus`,
`DEFAULT_STUCK_INPROGRESS_THRESHOLD_HOURS`) in
`scripts/lib/startup-failure-patrol.mjs` and coverage in
`scripts/__tests__/startup-failure-patrol.test.mjs` (spawn,
stubbed-gh) and the in-process
`scripts/__tests__/startup-failure-patrol-main.test.mjs`. **The
workflow half is landed** (issue
[#4528](https://github.com/kubestellar/console-kb/issues/4528)):
the `Check for stuck in-progress runs` step in
`startup-failure-patrol.yml`, the stuck-queued step's twin (the
`id: stuck-inprogress` outputs capture, dedup onto a stable tracker
title through the tested `select-tracker` mode; a detected window
files and concludes `success`, its `exit 1` dropped with the queued
twin's in issue #4360), runs beside the queued twin on every patrol.
Whether the
`patrol-summary` record grows `stuck_inprogress_*` legs is
**landed** (issue
[#4532](https://github.com/kubestellar/console-kb/issues/4532)):
the record now carries
`stuck_inprogress_status`/`stuck_inprogress_run_count`/
`stuck_inprogress_action` legs beside the stuck-queued ones, the
`Write patrol outcome record` step binds the step's
`status`/`count`/`stuck_inprogress_action` outputs, and the
leg-set derivation gate
(`scripts/__tests__/patrol-leg-set-derivation.test.mjs`) held every
lockstep site (the builder parameter and key, the
`PATROL_SUMMARY_ROWS` row, the `log.summary` emission key, the
usage-header enumeration, the env-contract entry and the workflow
env binding) to the same change.
The by-hand backstop works from any checkout between patrol runs:
`REPOSITORY=kubestellar/console-kb node
scripts/startup-failure-patrol.mjs stuck-inprogress-count`.

A sixteenth gap of the same family exists on the PR-mode skip arm of
three of the five PR-mode mission gates: `scan-missions.yml` ("Scan
missions (PR — changed files only)"), `validate-schema.yml`
("Validate schema (PR — changed files only)") and
`kb-quality-enforcement.yml` ("Run Quality Scorer") each gate their
scan step on the changed-files count
(`steps.changed.outputs.count != '0'` / `files_changed == 'true'`),
so a PR whose diff resolves the gate's pathspec to empty - the
runbooks/docs `.md` majority class of PRs to this repository - skips
the scan step and the run leaves zero `{"event":"...-summary"}`
lines anywhere. Every gate's script already implements its own
zero-scan record on the empty-input path (verified on master:
`scan-pr.mjs` with zero argv emits `mission-scan-summary total:0`,
`validate-schema.mjs` emits `schema-validation-summary total:0`,
`test-kb-quality-ci.mjs` emits `kb-quality-ci-summary total:0`, all
exit 0); the workflow's step-level count gate is what keeps that arm
from ever executing. Live on the newest runs (verified 2027-01-02):
scan-missions PR runs 53251761189 (PR #4567), 53208042371 (PR #4562)
and 52894991653 (PR #4545) - all runbooks/docs `.md` PRs - each show
the PR-mode scan step `skipped` and zero structured records in the
whole job log; validate-schema run 53253976192 shows the same shape.
The other two PR-mode gates are not in scope: their scan steps are
ungated, so an empty FILES still runs the script and emits its
zero-scan record (`mission-safety-scan-summary filesScanned:0`,
`mission-content-validation-summary filesValidated:0`). The polarity
at stake is the #4508 window's: during the direct-child pathspec
window the skip arm was the MAJORITY arm - runbooks-direct-child-only
PRs resolved count=0, the gates certified content no gate read, and
the run left zero records anywhere - so a future pathspec regression
of the same class reads green-with-zero-evidence again,
indistinguishable from "the gate ran and measured a clean empty
window". The pushed/scheduled arms are unaffected (the `--all` arm
always runs and always emits). **The tested script half has landed**:
`scripts/pr-gate-skip-summary.mjs` with its pure helpers in
`scripts/lib/pr-gate-skip-summary.mjs`, emitting the bounded
`pr-gate-skip-summary` record (status `pass`/`skip`/`fail`/`unknown`,
gate, job, scan_status `scan`/`skip`/`unknown`, changed_count,
repository), keyed on the gate JOB's own outcome through
`GATE_JOB_STATUS` plus the count the gate's detect step already
publishes through `GATE_CHANGED_COUNT` - never on the job's log,
because the log is exactly what the gap leaves empty - with the count
parsed to the literal `unknown` when unbound (never a coerced zero,
so a gated-out run and a measured zero-scan window stay
distinguishable), the scan-status leg DERIVED from the count (so the
crossed pairs a wired run can never produce cannot enter through the
env), and a `skip` over a measured zero recorded at info level and
exit 0 - the count gate working as designed, the same polarity the
pr-verifier-summary record carries for the fork-PR gate skip.
Registered in `render-ci-step-summary.mjs`'s `KNOWN_EVENTS` (its rows
in `PR_GATE_SKIP_SUMMARY_ROWS`), coverage in-process in
`scripts/__tests__/pr-gate-skip-summary.test.mjs` (per the CLI entry
coverage floor, whose table carries the script's entry), and the
`scripts/__tests__/pr-gate-skip-summary-wiring-doc-drift.test.mjs`
suite holds the wiring state in both directions. No workflow step
invokes `scripts/pr-gate-skip-summary.mjs` yet (the recorded-broken-
state convention: the wiring suite's `SUMMARY_STEP_INVOKE` constant
says `false` while no workflow carries the step, and the same PR that
lands it flips the constant and drops this wording): the workflow
half -
per gate, either dropping the count gate on the scan step (the
scripts already exit 0 with a zero-scan record on empty input, so the
script's own record rides the existing step) or keeping it and adding
an `if: always()` summary step keyed on the count output (the
Prevention spec 22 shape) - is Prevention spec 24 in
[`runbooks/incident-response-scheduled-workflow-failure/prevention-specs.md`](../runbooks/incident-response-scheduled-workflow-failure/prevention-specs.md),
which needs a workflows-capable lane. The by-hand form works from any
checkout between runs: `GATE=scan-missions GATE_JOB_STATUS=success
GATE_CHANGED_COUNT=0 REPOSITORY=kubestellar/console-kb node
scripts/pr-gate-skip-summary.mjs`.

## References


- [`runbooks/incident-response-index-publish-failure.md`](../runbooks/incident-response-index-publish-failure.md)
- [`runbooks/incident-response-search-state-corruption.md`](../runbooks/incident-response-search-state-corruption.md) — covers the `CNCF Mission Generation` workflow's separate direct-to-`master` push of `search-state.json`, which (unlike `fixes/index.json`) has no content-validation gate at all
- [`runbooks/incident-response-unsafe-mission-merge.md`](../runbooks/incident-response-unsafe-mission-merge.md) — covers the `CNCF Mission Generation` workflow's `--admin` auto-merge bypassing `Mission Safety Scan` and `Validate Mission Schema`, and separately, `Mission Safety Scan`'s own false-green on `runbooks/**`-only PRs
- [`runbooks/incident-response-scheduled-workflow-failure/`](../runbooks/incident-response-scheduled-workflow-failure/) — manual detection for a silent job failure (or missing run) in any of the scheduled/publish/security-scan workflows now covered by `scheduled-workflow-failure-issue.yml` (see "Follow-up not covered by this document" above), kept for the one remaining uncovered workflow (`mission-safety-scan.yml`) and for a passing-but-corrupt publish that the alert's job-failure check cannot see; also now covers event-triggered reusable-workflow callers, since the same silent-failure risk applies there too (worked example: `pr-verifier.yml`'s #3336 incident, fixed by #3441)
- [`runbooks/POSTMORTEM_TEMPLATE.md`](../runbooks/POSTMORTEM_TEMPLATE.md)
- [`docs/BRANCH_PROTECTION.md`](./BRANCH_PROTECTION.md)
