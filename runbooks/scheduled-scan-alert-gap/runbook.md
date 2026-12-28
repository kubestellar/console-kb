# Scheduled Scan Alert Gap Runbook — runbook core

> Split from the former single-file `runbooks/scheduled-scan-alert-gap.md` (issue #1286).
> Sections live where [the index](./README.md) maps them; this page carries the core
> runbook sections. Every heading anchor is preserved verbatim.

## Scope Note

This runbook covers **`schedule:`-triggered** workflows that have no failure alert of
any kind today: the three weekly scans (SLI/SLO 5) plus the daily `stale.yml` run
(SLI/SLO 6). It is distinct from
[`auto-qa-pipeline-failure.md`](../auto-qa-pipeline-failure.md), which covers the
*nightly* `marketplace-auto-qa.yml` scan, and from
[`registry-incident-response.md`](../registry-incident-response.md), which covers
content incidents. See [`SLO.md`](../SLO.md#slis-and-slos) for SLI/SLO 5 and 6.

Two further daily workflows with the same gap are covered in
[their own section](incident-class.md#daily-cross-repo-checks-console-render-smoke-and-console-registry-drift)
below: `console-render-smoke.yml` and `console-registry-drift.yml` (SLI/SLO 13 and
14). Their gap differs in one way from the others in this runbook: they were never
on the alert's watch list at all, rather than being added to it by a later PR.

## Current Status

> **Mechanism fix has landed.** [PR #758](https://github.com/kubestellar/console-marketplace/pull/758)
> (merged 2026-09-17, closing [#607](https://github.com/kubestellar/console-marketplace/issues/607))
> applied the ready-to-apply diff previously posted on
> [issue #573](https://github.com/kubestellar/console-marketplace/issues/573#issuecomment-5578394201)
> and resolved both gaps this runbook originally documented:
>
> 1. `fuzz.yml`'s "Run fuzzing tests" step no longer swallows Atheris's exit code with
>    `|| true`. It now captures the exit code explicitly and only treats `124`
>    (the expected `timeout` deadline) as non-failing; any other non-zero exit calls
>    `exit "$FUZZ_EXIT"` so the step — and the workflow run — actually fails on a real
>    crash.
> 2. `.github/workflows/workflow-failure-issue.yml` now exists: it subscribes to
>    `workflow_run` `completed` events for `JSON Fuzzing`, `CodeQL Analysis`,
>    `OpenSSF Scorecard`, **and** `Stale Issues` (plus the later additions named in
>    the SLO table), and on a `schedule`/`workflow_dispatch` failure either opens a
>    new issue (labeled `workflow-failure`, linking back to this runbook) or
>    comments on the existing open one for that workflow. `Startup Failure Patrol`
>    joined the watch list when the patrol landed: a `workflow_run` arm can observe
>    the patrol's own ordinary failures (unlike the `startup_failure` runs it
>    patrols), so a patrol that *runs and fails* is not silent. That arm is blind to
>    the never-started class - a patrol that *stops running entirely* produces no
>    `workflow_run` event at all - which is what the
>    [liveness leg](detector-classes.md#scheduled-workflow-liveness-never-started-class) covers. This
>    covers `codeql.yml`/`scorecard.yml` (tracked by #573) and `stale.yml` (tracked
>    by #607) in the same change.
>
> [Issue #573](https://github.com/kubestellar/console-marketplace/issues/573) has been
> closed as fixed by this change. **The mechanism has now been observed firing** (the
> "until an automated alert has been observed firing at least once" condition this
> paragraph originally set is satisfied, issue
> [#1172](https://github.com/kubestellar/console-marketplace/issues/1172)):
>
> - the monitor auto-filed [issue #1148](https://github.com/kubestellar/console-marketplace/issues/1148)
>   (2026-12-06T19:00:47Z, monitor run
>   [47688728302](https://github.com/kubestellar/console-marketplace/actions/runs/47688728302))
>   on a red `push`-to-`main` Python Unit Tests run, then
>   [#1163](https://github.com/kubestellar/console-marketplace/issues/1163) (01:42Z) and
>   [#1165](https://github.com/kubestellar/console-marketplace/issues/1165) (03:06Z) on
>   the Dec-7 recurrence of the same push failure;
> - the patrol's first scheduled run
>   ([47780244436](https://github.com/kubestellar/console-marketplace/actions/runs/47780244436),
>   2026-12-07T08:25:40Z, `success`) auto-filed
>   [issue #1171](https://github.com/kubestellar/console-marketplace/issues/1171) with
>   75 in-window `startup_failure` runs — see the incident-class section below,
>   whose running count record continues on the re-filed tracker
>   [#1192](https://github.com/kubestellar/console-marketplace/issues/1192)
>   (the burst ran six consecutive 100% days, Dec-4 through Dec-9, **362
>   in-class `startup_failure` runs in total, and ended 2026-12-09T15:38Z by
>   owner action** - repository Actions policy 28093 re-allowing
>   `pull_request_target` - with the tracker closed legitimately by the
>   owner at 15:40:07Z, the first close in the chain that was not
>   collateral; see
>   [the 2026-12-09 end section](incident-class.md#the-2026-12-09-end-the-owners-policy-fix-the-bursts-recovery-and-the-trackers-first-legitimate-close);
>   the tracker had spent the Dec-8 afternoon and evening in
>   a close/reopen flap that reached 28 closes against 27 reopens - the
>   fifth collateral-close vector and the flap are recorded in the Dec-8
>   continuation section, and the rotation deliverable is
>   [issue #1233](https://github.com/kubestellar/console-marketplace/issues/1233)).
>
> **Update 2026-12-09: the burst is over.** The owner applied repository Actions
> policy 28093 (narrowly scoped to this repo's `pull_request_target` workflow
> files) at 15:38Z, the last in-class `startup_failure` run had landed at
> 11:29:16Z, every `pull_request_target` run since the fix is green or
> condition-skipped, and the burst tracker was closed by the owner - the first
> legitimate close in the chain. Six consecutive 100% days, 362 in-class runs,
> zero privileged-trigger conveniences for every PR opened in the window. The
> patrol's next slot (2026-12-10 08:13 UTC) files a fresh tracker because its
> lookback still holds the Dec-9 pre-fix runs; that fresh tracker receives the
> clean-window all-clear the following day. Full record:
> [the 2026-12-09 end section](incident-class.md#the-2026-12-09-end-the-owners-policy-fix-the-bursts-recovery-and-the-trackers-first-legitimate-close).
>
> The "Detecting a Failure Today" table below is retained anyway: it remains the
> fallback for exactly the window the alerting layer cannot cover — while the monitor
> or the patrol is itself down, delayed past a period, or its filing step fails (the
> self-monitoring and liveness gaps those rows document), the Actions tab is the
> ground truth.
>
> **`scorecard.yml`'s pre-existing outage is a separate, still-open problem.** As of
> 2026-09-15, `OpenSSF Scorecard` had failed on every run (both `push` and the weekly
> `schedule` trigger) since 2026-08-31T18:13:01Z (last success) — 79 consecutive red
> runs across ~14.3 days, most recently
> [run 34920414145](https://github.com/kubestellar/console-marketplace/actions/runs/34920414145)
> (2026-09-15T02:14:29Z). Root cause per the job log (e.g.
> [run 34089835030](https://github.com/kubestellar/console-marketplace/actions/runs/34089835030)):
> `docker pull gcr.io/openssf/scorecard-action:v2.4.0` is rejected with
> `denied: This API method requires billing to be enabled` — an upstream GCR billing
> gate on the public `ossf/scorecard-action` image used by
> `kubestellar/infra/.github/workflows/reusable-scorecard.yml`. This is **not** a bug in
> this repo's workflow YAML or something the new alert mechanism can fix by itself — it
> only ensures the *next* occurrence of this (or any other) scheduled failure gets a
> filed issue instead of going unnoticed. See
> [Detecting a Failure Today](#detecting-a-failure-today) and
> [Triage](#triage) below before assuming a local cause.
>
> **Update 2026-09-18:** `scorecard.yml`'s `push`-triggered runs have been green
> since 2026-09-17T07:15:27Z (9 consecutive successes as of this writing) — the
> upstream GCR billing gate appears to have cleared. The weekly `schedule`-triggered
> run (next due 2026-09-21, per the `cron: '0 6 * * 1'` trigger) has not yet
> reconfirmed this independently — the last `schedule` run (2026-09-14) was still a
> failure — so do not mark this fully resolved until that scheduled run is also
> green.
>
> **Update 2026-09-26: fully resolved.** The 2026-09-21T06:13:34Z weekly
> `schedule`-triggered run (run
> [35567533814](https://github.com/kubestellar/console-marketplace/actions/runs/35567533814))
> completed with `conclusion: success` — the GCR billing gate outage is confirmed
> cleared on both trigger types. No `workflow-failure`-labeled issue is open for
> `scorecard.yml`, `fuzz.yml`, `codeql.yml`, or `stale.yml` as of this writing, and
> `workflow-failure-issue.yml`'s own runs all show `conclusion: skipped` (its
> guard correctly finding nothing to report), consistent with every monitored
> scheduled workflow currently passing.

## When to Use This Runbook

- You want to confirm this week's `fuzz.yml`, `codeql.yml`, or `scorecard.yml` run
  actually completed and (for `fuzz.yml`) actually found no crash, rather than trusting
  a green check mark.
- You are investigating an unrelated incident and want to rule out a silent scan
  failure as a contributing factor.
- You found `startup_failure` runs in the Actions tab and need to tell the transient
  correlated-burst class (see
  [the incident-class section](incident-class.md#incident-class-correlated-startup_failure-bursts-across-all-pull_request_target-workflows))
  from the repo-local, permanent classes (#703, #971).

## Detecting a Failure Today

| Workflow | Schedule (UTC) | Signal | Where to look |
|---|---|---|---|
| `fuzz.yml` | Mon 03:00 | A real Atheris crash now fails the step and the run (the `\|\| true` swallow is fixed); `workflow-failure-issue.yml` files/updates a `workflow-failure`-labeled issue on a `schedule`/`workflow_dispatch` failure | Issues search: `label:workflow-failure "JSON Fuzzing" in:title`, or Actions → `JSON Fuzzing` → latest run |
| `codeql.yml` | Mon 04:00 | `workflow-failure-issue.yml` files/updates a `workflow-failure`-labeled issue on a `schedule`/`workflow_dispatch` failure | Issues search: `label:workflow-failure "CodeQL Analysis" in:title`, or Actions → `CodeQL Analysis` → latest run |
| `scorecard.yml` | Mon 06:00 | `workflow-failure-issue.yml` files/updates a `workflow-failure`-labeled issue on a `schedule`/`workflow_dispatch` failure | Issues search: `label:workflow-failure "OpenSSF Scorecard" in:title`, or Actions → `OpenSSF Scorecard` → latest run |
| `startup-failure-patrol.yml` | Daily 08:13 UTC | The patrol queries the Actions API for `pull_request_target` runs concluded `startup_failure` over a 26-hour lookback and files/comments a deduplicated `workflow-failure`-labeled issue (the only viable detector: a `workflow_run` arm can never observe a `startup_failure` source run). Its own ordinary failures alert via `workflow-failure-issue.yml`, which watches `Startup Failure Patrol`; since the issue [#1471](https://github.com/kubestellar/console-marketplace/issues/1471) fix landed (retiring the alarm steps' exit-1-by-design contract), a red patrol run means only "the patrol is broken", and a detected window is a green run whose `STARTUP_FAILURE_PATROL_SUMMARY` record carries the detected `stuck_status`/`unvalidated_status`/`event_caller_status`/`stuck_inprogress_status` leg while the class tracker the same run filed is the real incident. (Before that fix, every detected window ALSO reddened the job - the three detector alarm steps exited 1 by design after filing their tracker - so each detection raised the monitor's false alarm: a fresh `Workflow failure: Startup Failure Patrol` twin when none was open (the monitor dedups by exact title before filing, so a back-to-back detected window instead commented `Still failing` on the still-open twin), closed by the close-on-recovery arm as a false all-clear on the next green run; the 2026-12-19 first firing filed [#1470](https://github.com/kubestellar/console-marketplace/issues/1470) 28 seconds after [#1469](https://github.com/kubestellar/console-marketplace/issues/1469).) A patrol that stops running entirely is the never-started class, covered by the workflow's `liveness` job, which runs the patrol script's `check-liveness` mode on the same cron and files a `workflow-failure`-labeled liveness issue (see [the liveness section](detector-classes.md#scheduled-workflow-liveness-never-started-class)); the workflow's `funnel` job (issue #1287's workflow half) runs the patrol script's `check-issue-urls` mode on the same cron for the Contribute-funnel stale-tracker class (see [the Contribute-funnel section](detector-classes.md#marketplace-contribute-funnel-stale-tracker-links-help-wanted-class)). The title dedup in both this workflow and `workflow-failure-issue.yml` reduces a multi-match to the oldest open issue and logs a `::warning::` on the pair (the 2026-12-08 #1192/#1238 coexistence window: a re-filing during a tracker flap must never break the comment step's single-issue assumption); the dedup selection lives once, in the patrol script's regression-tested `select-tracker` mode (issue #1245: the four inline copies of the block drifted between the two commits of #1244; the rewiring replaced every copy with a mode invocation, and the `check_workflow_inline_drift.py` gate plus the `tests/issue-dedup-single-select.test.mjs` copy-identity suite now block their return). The patrol also carries its own resolution and observability legs (the port of console-kb's specs 8/9, from the #1238 folded finding): a clean window posts the `clean-window-body` all-clear on the open tracker (see [Closing the loop](incident-class.md#closing-the-loop-the-trackers-close-condition)), every run leaves a `STARTUP_FAILURE_PATROL_SUMMARY` record, and the `audit-tracker-closes` mode re-derives the tracker's close contract post-hoc (a closed burst tracker with no clean-window all-clear on its timeline is a reported violation) | Issues search: `label:workflow-failure "pull_request_target startup_failure burst" in:title`, or Actions → `Startup Failure Patrol` → latest run |

`workflow-failure-issue.yml` only fires on `schedule`/`workflow_dispatch` runs (not on
`push`/`pull_request` runs of `codeql.yml`/`scorecard.yml`), and only files/comments once
per still-open issue — it does not re-notify beyond that comment. The Actions tab
remains the ground-truth signal; use the table above as the primary alert path and the
Actions tab as a fallback if you suspect the alert workflow itself failed to run.

## Triage

1. Open the specific failed (or, for `fuzz.yml`, suspiciously terse) run in the
   Actions tab and read the full step log.
2. For `fuzz.yml`: search the "Run fuzzing tests" log for Atheris crash output (a
   Python traceback plus a reproducer input) printed *before* the unconditional
   "Fuzzing completed successfully" line — that combination means a real crash was
   masked.
3. For `codeql.yml`/`scorecard.yml`: a red run usually indicates an infra flake, an
   Actions runner image change, or a pinned-action version bump; re-run via
   `workflow_dispatch` (`scorecard.yml`) or push a trivial `main` commit
   (`codeql.yml`, which also triggers on `push`) to confirm whether it reproduces.
4. For `scorecard.yml` specifically: check the "Pull down action image" step log first.
   A `docker pull gcr.io/openssf/scorecard-action:...` failure with
   `denied: This API method requires billing to be enabled` (the confirmed cause of the
   ongoing failures since 2026-09-02, see [Current Status](#current-status)) is an
   upstream GCR/vendor billing issue, not something this repo or
   `kubestellar/infra`'s `reusable-scorecard.yml` can fix directly — do not spend time
   re-pinning the action version. Confirm by checking whether other
   `kubestellar/*` repos using the same reusable workflow show the identical pull
   error at the same time; if so, escalate upstream (ossf/scorecard-action) rather than
   treating it as repo-local.

## Recovery

- **`fuzz.yml` crash:** file (or update) an issue with the reproducer input from the
  log, then fix the underlying parsing code the fuzz target exercises
  (`test_json_parsing` in the generated `fuzz/fuzz_json_parser.py`).
- **`codeql.yml`/`scorecard.yml` failure:** apply the fix implied by the log (action
  version bump, permission change, etc.) and confirm the next scheduled or manually
  dispatched run is green.
- The `workflows`-permission-gated fix landed in
  [PR #758](https://github.com/kubestellar/console-marketplace/pull/758), closing
  [#607](https://github.com/kubestellar/console-marketplace/issues/607) and
  [#573](https://github.com/kubestellar/console-marketplace/issues/573) via the
  `workflow-failure-issue.yml` addition — see [Current Status](#current-status) above
  and SLO 5/SLO 6 in [`SLO.md`](../SLO.md#slis-and-slos), both now updated to reflect the
  mechanism is live.

## Verifying Recovery

- Confirm the next scheduled run of the affected workflow completes green and, for
  `fuzz.yml`, that the log shows no Atheris crash output above the completion message.
- The `workflow-failure`-labeled issue the monitor auto-filed closes itself once
  the workflow recovers: `workflow-failure-issue.yml`'s `close-on-recovery` job
  (landed per issue
  [#1222](https://github.com/kubestellar/console-marketplace/issues/1222), the
  workflow-file remainder of the #1210 lifecycle-gap finding) closes the matching
  open issue within one `workflow_run` event of the green run, with a comment
  naming that run - and if no matching open tracker exists, it prints
  "No open issue titled: ... - nothing to close" and succeeds anyway (its
  majority class: fifteen `close`-branch successes on 2026-12-27, one real
  close among them; see
  [`monitor-ci-summary-gap.md`](../monitor-ci-summary-gap.md)'s action-leg
  conflation record before counting `action: close` lines). If the issue is
  still open one `workflow_run` event after the
  run above went green, close it by hand with a comment naming the green run —
  [`main-push-ci-failure-gap.md`](../main-push-ci-failure-gap.md)'s "Closing the
  Auto-Filed Issue After Recovery" section has the full procedure and the measured
  cost of leaving these open.
- A PR that fixes the failed run must NOT cite the auto-filed issue with a
  closing keyword (`Closes #N`/`Fixes #N`/`Resolves #N`): that bypasses the
  `close-on-recovery` job and closes the issue at merge time, before any green
  run exists to verify the fix (the #1396 instance: the fix PR's closing
  keyword closed the issue two seconds after merge while the patrol's next
  scheduled run was 21 hours away). Cite the issue as `Refs #N` and let the
  recovery-close job verify the green run — the fix-PR citation rule in
  [`main-push-ci-failure-gap.md`](../main-push-ci-failure-gap.md)'s "Closing
  the Auto-Filed Issue After Recovery" section is the full write-up.
- The closed set is audited, not just the open set:
  `tests/workflow-failure-tracker-close-state.test.mjs` reads every standing
  closed auto-filed `Workflow failure:` tracker and requires the watched
  workflow's newest `main` run that existed at close time to have been green:
  the same run-state contract the citation rule enforces on merged PR bodies,
  extended to closes no PR produced (the 2026-12-26 #1516 second close by
  completion machinery). If the suite reddens with a breach, reopen the named
  tracker and let `close-on-recovery` close it on the green run; do not raise
  the settled-debt constant without recording why in the same PR.

## Stale Issues Workflow

`.github/workflows/stale.yml` had the same gap as the three workflows above. It is now
covered by the same `workflow-failure-issue.yml` mechanism (merged in
[PR #758](https://github.com/kubestellar/console-marketplace/pull/758), closing
[#607](https://github.com/kubestellar/console-marketplace/issues/607)): a `schedule`/
`workflow_dispatch` failure of `Stale Issues` files or updates a `workflow-failure`-
labeled issue the same way as `fuzz.yml`/`codeql.yml`/`scorecard.yml` above.

| Workflow | Schedule (UTC) | Signal | Where to look |
|---|---|---|---|
| `stale.yml` | Daily 00:00 | `workflow-failure-issue.yml` files/updates a `workflow-failure`-labeled issue on a `schedule`/`workflow_dispatch` failure | Issues search: `label:workflow-failure "Stale Issues" in:title`, or Actions → `Stale Issues` → latest run |

A silent daily failure here means stale issues/PRs stop being triaged. Triage and
recovery follow the same pattern as `codeql.yml`/`scorecard.yml` above: open the failed
run's log, identify the cause (usually a reusable-workflow break or a permissions
change), fix it, and confirm the next scheduled or `workflow_dispatch`-triggered run is
green.

