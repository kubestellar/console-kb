# Scheduled Scan Alert Gap Runbook

**Repository:** `kubestellar/console-marketplace`
**Applies to:** `.github/workflows/fuzz.yml`, `.github/workflows/codeql.yml`,
`.github/workflows/scorecard.yml` (weekly), and `.github/workflows/stale.yml` (daily);
plus the unalerted `console-render-smoke.yml` and `console-registry-drift.yml`
(both daily — see
[Daily cross-repo checks](incident-class.md#daily-cross-repo-checks-console-render-smoke-and-console-registry-drift))
and the unalerted `pull_request_target` `startup_failure` burst class documented in
[its own section](incident-class.md#incident-class-correlated-startup_failure-bursts-across-all-pull_request_target-workflows).

This runbook was a single 1552-line file until issue #1286 split it by section
group into four pages plus this index. Every section heading and anchor is
preserved verbatim in the file that now carries it, so a deep link that resolved
before the split still resolves: only the file path component changed. The
former `runbooks/scheduled-scan-alert-gap.md` was removed in the same change.

## Where everything lives

| Page | Sections it carries |
|---|---|
| [`runbook.md`](./runbook.md) | The runbook core: Scope Note, Current Status, When to Use This Runbook, Detecting a Failure Today, Triage, Recovery, Verifying Recovery, Stale Issues Workflow |
| [`incident-class.md`](./incident-class.md) | Daily cross-repo checks (`console-render-smoke` and `console-registry-drift`), and the Incident class: correlated `startup_failure` bursts across all `pull_request_target` workflows — the full 2026-12-04 through 2026-12-10 burst record, response ladder, and the tracker's close condition |
| [`detector-classes.md`](./detector-classes.md) | The patrol-detected classes: Marketplace Contribute funnel (stale tracker links, help-wanted class), Scheduled workflow liveness (never-started class), a run that starts but never leaves `queued` (stuck-queued class), a run whose jobs finished but which never leaves `in_progress` (stuck-inprogress class), a merge no check ever ran for (merged-without-validation class), an event-triggered workflow failing at startup (event-caller class), and a green run whose first-attempt failure the retry erased (masked-flaky class) |
| [`maintenance.md`](./maintenance.md) | Keeping the three lists honest: the drift gate (issue #1200), Keeping the infra pin landscape derived: the pin-landscape gate (issue #1457), and Recording the Incident |

## Section index

Every heading anchor from the former single file, with its new home:

- [Scope Note](runbook.md#scope-note)
- [Current Status](runbook.md#current-status)
- [When to Use This Runbook](runbook.md#when-to-use-this-runbook)
- [Detecting a Failure Today](runbook.md#detecting-a-failure-today)
- [Triage](runbook.md#triage)
- [Recovery](runbook.md#recovery)
- [Verifying Recovery](runbook.md#verifying-recovery)
- [Stale Issues Workflow](runbook.md#stale-issues-workflow)
- [Daily cross-repo checks: `console-render-smoke` and `console-registry-drift`](incident-class.md#daily-cross-repo-checks-console-render-smoke-and-console-registry-drift)
- [Incident class: correlated `startup_failure` bursts across all `pull_request_target` workflows](incident-class.md#incident-class-correlated-startup_failure-bursts-across-all-pull_request_target-workflows)
- [Observed instance (2026-12-04)](incident-class.md#observed-instance-2026-12-04)
- [The 2026-12-05 recurrence (the second consecutive 100% day)](incident-class.md#the-2026-12-05-recurrence-the-second-consecutive-100-day)
- [The 2026-12-06 continuation (the third consecutive 100% day)](incident-class.md#the-2026-12-06-continuation-the-third-consecutive-100-day)
- [The 2026-12-07 continuation (the fourth consecutive 100% day, and the patrol's first firing)](incident-class.md#the-2026-12-07-continuation-the-fourth-consecutive-100-day-and-the-patrols-first-firing)
- [The 2026-12-08 continuation (the fifth consecutive 100% day)](incident-class.md#the-2026-12-08-continuation-the-fifth-consecutive-100-day)
- [The 2026-12-09 end (the owner's policy fix, the burst's recovery, and the tracker's first legitimate close)](incident-class.md#the-2026-12-09-end-the-owners-policy-fix-the-bursts-recovery-and-the-trackers-first-legitimate-close)
- [The 2026-12-10 fresh filing and the owner's replay close (the predicted endgame, superseded)](incident-class.md#the-2026-12-10-fresh-filing-and-the-owners-replay-close-the-predicted-endgame-superseded)
- [Why it is not a local defect](incident-class.md#why-it-is-not-a-local-defect)
- [Detecting it manually (the burst class)](incident-class.md#detecting-it-manually)
- [Impact assessment](incident-class.md#impact-assessment)
- [Response](incident-class.md#response)
- [Closing the loop: the tracker's close condition](incident-class.md#closing-the-loop-the-trackers-close-condition)
- [Marketplace Contribute funnel: stale tracker links (help-wanted class)](detector-classes.md#marketplace-contribute-funnel-stale-tracker-links-help-wanted-class)
- [Scheduled workflow liveness (never-started class)](detector-classes.md#scheduled-workflow-liveness-never-started-class)
- [A run that starts but never leaves `queued` (stuck-queued class)](detector-classes.md#a-run-that-starts-but-never-leaves-queued-stuck-queued-class)
- [A run whose jobs finished but which never leaves `in_progress` (stuck-inprogress class)](detector-classes.md#a-run-whose-jobs-finished-but-which-never-left-in_progress-stuck-inprogress-class)
- [A merge no check ever ran for (merged-without-validation class)](detector-classes.md#a-merge-no-check-ever-ran-for-merged-without-validation-class)
- [An event-triggered workflow failing at startup (event-caller class)](detector-classes.md#an-event-triggered-workflow-failing-at-startup-event-caller-class)
- [A green run whose first-attempt failure the retry erased (masked-flaky class)](detector-classes.md#a-green-run-whose-first-attempt-failure-the-retry-erased-masked-flaky-class)
- [The registry pin that names no branch commit (squash-merge orphan class)](detector-classes.md#the-registry-pin-that-names-no-branch-commit-squash-merge-orphan-class)
- [Keeping the three lists honest: the drift gate (issue #1200)](maintenance.md#keeping-the-three-lists-honest-the-drift-gate-issue-1200)
- [Keeping the infra pin landscape derived: the pin-landscape gate (issue #1457)](maintenance.md#keeping-the-infra-pin-landscape-derived-the-pin-landscape-gate-issue-1457)
- [Recording the Incident](maintenance.md#recording-the-incident)

## Historical anchor compatibility

Links across this repository (README.md, SLO.md, the drift-test suites, the
patrol script and its workflow files) still cite the old
`scheduled-scan-alert-gap.md#<anchor>` form. Those citations are pinned by
tests that read them as literals (for example
`tests/workflow-failure-issue.test.mjs`'s SLO/README anchor pins and
`tests/scheduled-workflow-liveness-doc-drift.test.mjs`'s README row pins), and
the test suites themselves read the runbook files by path. Both the external
citations and the test paths were updated to the split layout in the same
change, so no link in the repository points at the removed single file.
