# Incident Response: Scheduled/Publish Workflow Job Failure

<!-- Part 1 of the split runbook (#4145): Scope; Event-triggered reusable-workflow callers; the correlated startup_failure burst incident class. Index: ./README.md -->

## Scope

This runbook covers the case where the *job itself* fails outright (not a
bad-but-green publish) in one of the workflows that generate or gate the
published mission catalog, plus (see the dedicated section below) the same
failure mode in event-triggered reusable-workflow callers like
`pr-verifier.yml`:

| Workflow | Schedule | Role |
|----------|----------|------|
| `Build Mission Index` (`.github/workflows/build-index.yml`) | on push to `master` touching `fixes/**`/`runbooks/**` | Rebuilds and publishes `fixes/index.json` |
| `Validate Mission Schema` (`.github/workflows/validate-schema.yml`) | weekly, Monday 05:30 UTC | Re-validates all mission files on a cadence |
| `Generate CNCF Missions` (`.github/workflows/cncf-mission-gen.yml`) | daily, 06:00 UTC | Generates and auto-merges new missions |
| `Generate CNCF Install Missions` (`.github/workflows/cncf-install-gen.yml`) | weekly, Wednesday 06:00 UTC | Generates install/configure missions |
| `Scan Mission Files` (`.github/workflows/scan-missions.yml`) | weekly, Monday 06:00 UTC | Re-scans all mission files for safety issues |
| `Generate Platform Install Missions` (`.github/workflows/platform-install-gen.yml`) | 4x daily, 00:00/06:00/12:00/18:00 UTC | Generates install missions, writes `fixes/platform-install/**` and `fixes/index.json`, and lands them through a PR (a dated branch plus `gh pr create`, the same delivery shape `cncf-install-gen.yml` carries - nothing reaches `master` until the PR merges; this row falsely claimed a direct `master` write from #3180 to #4398) |
| `Fuzzing` (`.github/workflows/fuzz.yml`) | daily, 06:00 UTC | Fuzzes the JSON parsers/schema/scanner that gate mission content safety |
| `CodeQL Security Analysis` (`.github/workflows/codeql.yml`) | nightly, 05:30 UTC | Recurring JavaScript/TypeScript security scan of `master` |
| `OpenSSF Scorecard` (`.github/workflows/scorecard.yml`) | weekly, Monday 06:00 UTC | Recurring supply-chain security posture scan of `master` |
| `Stale Issues` (`.github/workflows/stale.yml`) | daily, midnight UTC | Sweeps and labels/closes stale issues repo-wide |
| `Mission Freshness Audit` (`.github/workflows/mission-freshness-audit.yml`) | weekly, Monday 07:30 UTC | Compares every install mission's pinned install version — both `fixes/cncf-install` and `fixes/platform-install` (the #4388 scope widening; the second directory sat uncovered before it) — against its upstream chart index or latest GitHub release and reports per-tier drift counts (#3975, #4021); always exits 0 — it reports, it does not gate, and since the spec 6 filing step landed (2026-12-16, issue #4290) it files or comments on one deduplicated `Catalog freshness:` tracker issue per run |
| `Startup Failure Patrol` (`.github/workflows/startup-failure-patrol.yml`) | daily, 08:13 UTC | The only detector for correlated `pull_request_target` `startup_failure` bursts (spec 1, from #3980): queries the Actions API on a 26-hour lookback via `scripts/startup-failure-patrol.mjs` and files/comments on one deduplicated burst-tracking issue; the script's two formerly-silent modes are wired (spec 8 landed): `clean-window-body` (the all-clear the tracker's close condition waits for, posted by the clean-window step) and `patrol-summary` (the run's structured outcome record, written by the final if-always step) |
| `Alert Workflow Canary` (`.github/workflows/alert-canary.yml`) | daily, 06:30 UTC | Liveness canary for this alert workflow itself (spec 5): alarms when the alert workflow has not run in 24 hours — the never-runs mode no other layer can see |

The same silent-failure gap applies to the two security-scan workflows above,
even though they don't publish or gate mission content — a broken CodeQL or
Scorecard run has no automated time-to-detect signal either. The same gap also
applies to `stale.yml`, which has already had a confirmed real-world silent
failure in this repo (`startup_failure` due to an invalid `secrets:` token
passed to `reusable-stale.yml`, see #3057/#3071) — a repeat of that failure
mode today would again go unnoticed beyond the Actions tab.

**Fixed**: every workflow in the table above now pages a maintainer
automatically. `.github/workflows/scheduled-workflow-failure-issue.yml`
("Open Issue on Scheduled Workflow Failure", added in
[#3719](https://github.com/kubestellar/console-kb/pull/3719) and extended
to full coverage in [#3728](https://github.com/kubestellar/console-kb/pull/3728)
and [#3754](https://github.com/kubestellar/console-kb/pull/3754)/[#3762](https://github.com/kubestellar/console-kb/pull/3762))
listens for `workflow_run` completion on every workflow name in this table
and files (or comments on) a `kind/bug` + `lifecycle/frozen` tracking issue
whenever `conclusion == 'failure'` — confirmed on current `master`: its
`on.workflow_run.workflows` list contains every workflow name in this
table plus five entries no table row carries, each reached through one
specific arm: `Scripts Tests` (added by
[#4031](https://github.com/kubestellar/console-kb/pull/4031), spec 2 -
covered on master push failures, the push-triggered incident class
below), and `PR Verifier`, `Greetings`, `AI Fix with Copilot` and
`Copilot PR Automation` (added by
[#3972](https://github.com/kubestellar/console-kb/pull/3972) - covered
for `startup_failure` conclusions only; see the burst incident class
below). The enumeration is pinned to the live list in both directions
by `scripts/__tests__/scheduled-fleet-inventory-drift.test.mjs` (issue
[#4379](https://github.com/kubestellar/console-kb/issues/4379)).
A red run is therefore no longer visible only via the Actions tab; it
produces a tracked GitHub issue within minutes. The patrol's own
detection path used to be the one exception - its detector alarm
steps (`Check for stuck queued runs`,
`Check for stuck in-progress runs`,
`Check for merged-without-validation runs`,
`Check for event-caller startup failures`) filed their class tracker
and then `exit 1` by design, so every real detection also filed a
false `Workflow failure: Startup Failure Patrol` twin seconds later
beside the real tracker (first live firing 2026-12-19:
[#4349](https://github.com/kubestellar/console-kb/issues/4349) and
[#4350](https://github.com/kubestellar/console-kb/issues/4350), born
29 seconds apart of the same patrol run). That contract is closed:
[#4360](https://github.com/kubestellar/console-kb/issues/4360) (the
[#4355](https://github.com/kubestellar/console-kb/issues/4355)
workflow half) dropped the alarm steps' by-design `exit 1`, so a
detected window now concludes `success` while the run's
`startup-failure-patrol-summary` outcome record carries the verdict
in its `stuck_status`/`stuck_inprogress_status`/`unvalidated_status`/
`event_caller_status` legs and the class tracker the same run filed
remains the incident. A red `Startup Failure Patrol` run now means
only that the patrol itself is broken. This
runbook's manual
detection steps below remain useful as a fallback (e.g. to corroborate an
auto-filed issue, or if the alerting workflow itself silently fails — it
has the same `startup_failure` blind spot as everything else here), and as
the only detection method for `mission-safety-scan.yml`, which this
alerting workflow cannot safely cover (see `docs/slo.md`'s "Follow-up not
covered by this document" section for why that one workflow is different).

## Event-triggered reusable-workflow callers (same gap, different trigger)

The silent-failure gap above is not limited to cron-triggered workflows.
`PR Verifier` (`.github/workflows/pr-verifier.yml`, `on: pull_request_target`)
called a reusable workflow via a pinned `uses:` SHA
(`kubestellar/infra/.github/workflows/reusable-pr-verifier.yml@1a04a3fd...`)
and had a **100% `startup_failure`/`failure` rate on every run from at least
2026-08-30 through 2026-09-17** (100+ consecutive runs, `0` jobs ever created
on any of them) — tracked in
[#3336](https://github.com/kubestellar/console-kb/issues/3336). Every PR
opened, edited, synced, or reopened in that window received zero verifier
feedback, with nothing distinguishing that from a healthy "no issues found"
result.

**Fixed**: the target `reusable-pr-verifier.yml` did not exist in
`kubestellar/infra` at *any* pin (confirmed org-wide across several
KubeStellar repos calling the same reusable workflow), so no SHA repin could
have worked. PR [#3441](https://github.com/kubestellar/console-kb/pull/3441)
(merged 2026-09-17) replaced the call with a minimal self-contained
title/body check instead, closing #3336. Runs have created real jobs and
returned `success`/`failure` based on actual PR content since
2026-09-17T14:20 UTC. This history is kept here as a worked example of the
detection technique below, and because the underlying gap it demonstrates —
no alert distinguishing a `startup_failure` from a healthy run — is still
open for event-triggered reusable-workflow callers generally.

Detection for this class of failure differs from the scheduled table above
because there is no fixed cadence to check against — instead, check the
*failure rate* across the workflow's own run history:

```bash
gh api repos/kubestellar/console-kb/actions/workflows/pr-verifier.yml/runs \
  --jq '.workflow_runs[:10] | .[] | {id,created_at,conclusion}'
```

A `conclusion` of `failure` or `startup_failure` with `0` jobs created
(check via `gh api repos/kubestellar/console-kb/actions/runs/<id>/jobs
--jq '.total_count'`) on **every recent run regardless of PR/commit** is the
same parse-time-rejection signature as the scheduled-workflow case above —
treat it as a confirmed incident the same way. Any other `pull_request`/
`pull_request_target`-triggered reusable-workflow caller in this repo should
be spot-checked the same way after any change to its pinned `uses:` SHA,
since a green check elsewhere in the repo does not imply this one still
works.

## Incident class: correlated `startup_failure` bursts across all four `pull_request_target` workflows

A distinct sub-class of the event-triggered gap above appeared twice, on
2026-11-09 and again on 2026-12-04: every workflow in this repo that
triggers on `pull_request_target` failed with `startup_failure` at the
same instant, while every workflow that triggers on plain `pull_request`
succeeded on the same commits in the same minute. The two events differ
in which workflows failed, which is what separates this class from a
caller/callee pin problem like the #3336 history above.

**Confirmed windows** (all times UTC; job counts verified via
`/actions/runs/<id>/jobs` returning `total_count: 0` on every failed run,
and run logs returning 404 because no job ever started):

| Window | Branches / PRs | Workflows that `startup_failure` | Workflows that succeeded in the same minute |
|--------|----------------|-----------------------------------|---------------------------------------------|
| 2026-11-09 16:02:11-16:02:12 | `hive/adopt-3910` | PR Verifier, Copilot PR Automation | every `pull_request`-triggered workflow on the same head |
| 2026-11-09 16:46:54-16:47:25 | `fix/build-index-regen-on-race-3914` | PR Verifier, Greetings, Copilot PR Automation, AI Fix with Copilot | CodeQL, Fuzzing, Lint Workflows, Scripts Tests (`pull_request`) |
| 2026-11-09 17:42:57-17:43:00 | `quality/fix-mission-index-falco-3733` (PR #3917) | same four | every `pull_request`-triggered workflow on the same head |
| 2026-12-04 02:55:46-02:56:24 | `hive/adopt-3936`/`3941`/`3942`/`3943`/`3944`/`3947` (PRs #3954-#3959) | same four, on all six PRs, 24 runs total | every `pull_request`-triggered workflow on all six heads |
| 2026-12-04 02:55-10:49 (sustained, not a short burst) | every `pull_request_target`-triggered branch pushed in the window: `hive/adopt-3936`-`3947`, `quality/test-llm-env-isolation`, `ops/pr-target-startup-failure-alert`, `scanner/fix-3963`, `scanner/fix-3967-startup-failure-alert`, `outreach/*`, `telemetry/*` | all four, at a sustained elevated rate all morning: 31 PR Verifier, 18 Greetings, 18 AI Fix with Copilot, 28 Copilot PR Automation runs | every `pull_request`-triggered workflow on the same heads, throughout |
| 2026-12-04 02:55:46 - **closed 2026-12-09** (the window ended when the org owner applied repository Actions policies re-allowing `pull_request_target` at 15:41Z after a GitHub-side default-policy change had rejected the event since 2026-12-02; last in-class failure PR Verifier 48314746508 at 13:39:36Z, first healthy start PR Verifier 48352779016 at 16:44:06Z; window 130.7h at the last failure, 133.8h at the first healthy start, and 175.6h since the last `pull_request_target` success on any of the four at that moment - two different clocks, do not conflate them: the 72.8h this row first recorded was the second, not the first) | the window closed by owner policy, not by any repository change: every `pull_request_target`-triggered branch pushed in it failed, including `quality/freshness-audit-runcli-seam`, `ci/4023-gate-summaries`, `architect/scheduled-fleet-inventory-4024`, `chore/4001-remove-dead-solutions-catalog`, `scanner/audit-workflow`, `ops/push-coverage-threshold-gap`, `telemetry/coverage-record-cause-b`, `telemetry/generator-run-summaries`, `cncf-mission/cilium-39843-*`, `cncf-mission/karmada-4969-*`, `guide/docs-contributing-generation-report-4003`, `sec/*`, `quality/cover-reexport-shims`, `outreach/readme-fix-format`, `strategy/*`, `dependabot/*`, the Dec-8 `telemetry/*`/`scanner/*`/`architect/*` branches the patrol's first tracker lists | all four, at a 100% failure rate for every `pull_request_target` run of any of them: **607 `startup_failure` runs total** (PR Verifier 205, Copilot PR Automation 176, AI Fix with Copilot 114, Greetings 112; 250 at the 06:50 UTC verification this row first recorded, 282 at the 17:20 UTC one, 299 at the 01:48 UTC one, 313 at the 05:31 UTC one, 327 at the 06:53 UTC one, 446 at the 2026-12-07 18:40 UTC one, 450 at the 2026-12-07 19:55 UTC one, 512 at the 2026-12-08 19:25 UTC one, 607 final: 203 Dec 4, 94 Dec 5, 93 Dec 6, 59 Dec 7, 100 Dec 8, 58 Dec 9 through 13:39:36Z); the last `pull_request_target` **success** before the policy was 2026-12-02 06:02:28 (PR Verifier 46821558284, Greetings 46821558811) and the first after it was 2026-12-09 16:44:06 (PR Verifier 48352779016); **104 PRs merged** in the window with zero verify feedback | every `pull_request`-triggered workflow on the same heads, throughout; `Greetings` also still succeeded on the `issues` event (54 successes in the window, e.g. 2026-12-07 18:47:12, an hour after the window's then-newest `pull_request_target` failure on that workflow at 17:15:48; final newest failure: PR Verifier 48314746508 at 2026-12-09 13:39:36 on `scanner/fix-4095-org-scope-escalation`, same zero-jobs/404-logs signature, re-verified: /jobs total_count: 0); after the policy, every `pull_request_target` start in the repository ran normally (11 healthy starts 16:44:06Z-18:30:22Z, zero `startup_failure`) |
**Why this is not the #3336 pin-drift class:**

- `pr-verifier.yml` has been fully self-contained since #3441 (no
  `uses:` call to any external workflow), yet it fails in these bursts
  too. A caller/callee interface mismatch cannot explain a workflow
  with no callee.
- The failing workflows' file blobs are byte-identical between the last
  known-good run (2026-12-01 12:32 UTC, hive-opened PR #3951: Greetings
  and PR Verifier both `success` with real jobs) and the failing heads
  of 2026-12-04 (verified per-file blob SHA via the contents API). No
  repository change is implicated. **Stronger evidence from the open
  window**: master's `pr-verifier.yml` itself changed mid-outage
  (commit `46c4ddfc`, 2026-12-04 04:02:54 UTC, adding
  `timeout-minutes: 5` to the verify job) and the failures continued
  identically on both sides of that change (02:55:48-03:59:55 before
  it, 04:09:24 onward after it). A workflow-file change landing inside
  the window and changing nothing is direct evidence that the cause is
  not in this repository's files - it supersedes the Dec-1 blob
  identity anchor for the current window.
- During the short 2026-11-09/2026-12-04 burst windows the same four
  workflows succeeded on `pull_request_target` runs triggered outside
  those windows (e.g. the 2026-12-02 `cncf-mission/argo-14947-*` PR).
  **That no longer holds for the open window**: there have been zero
  `pull_request_target` successes on any of the four since 2026-12-02
  06:02:28 UTC, while `Greetings` succeeds on the `issues` event to
  this day (47 successes since the window opened). The failure tracks
  the event, not the workflow definition - and in the open window it
  tracks the event totally, not intermittently.
- Every failed run has `triggering_actor` set, a completed status, zero
  jobs and zero check runs, and no downloadable logs - the workflow was
  rejected before any job was queued, with no error surface other than
  the run's `conclusion`.

**What the bursts have in common** is that each began as a short window
in which multiple PRs were opened or synchronized nearly simultaneously by
automation (the 2026-12-04 window spans six adoption PRs opened within
40 seconds; the 2026-11-09 windows each follow a rapid branch push plus
PR open or sync). GitHub Actions rejected the `pull_request_target`
runs at parse/startup time while accepting the plain `pull_request` runs
for the same events. The `pull_request`/`pull_request_target` pair
differs in which token and ref the run uses, so a transient
control-plane rejection on the privileged side is consistent with all
observations; nothing in this repository's own files reproduces or
explains it. Treat the root cause as an external transient until
evidence narrows it. **But the window does not have to be short**: the
2026-12-04 window did not close after minutes or hours - at its last
verification (2026-12-08 19:25 UTC) it had been open 112.5 hours with
512 `startup_failure` runs, zero `pull_request_target` successes since
2026-12-02, and 86 PRs merged with no verify check, which this class's
original "short window" framing did not anticipate. A window this long
stops being a transient to wait out and becomes an outage to escalate
(see the mitigation bound below).

**Org-wide scope and flip-window bound (verified 2026-12-09 13:20 UTC,
Actions API, the same per-repo `event=pull_request_target` pagination
the sibling-correlation checks use).** The open 2026-12-04 window is
not six sibling repositories failing in correlated fashion; it is
every `pull_request_target` workflow in the whole `kubestellar` org.
Beyond the five hive-managed siblings this runbook's sibling
correlation checks already name (console, console-marketplace, docs,
homebrew-tap, kubestellar-mcp), the same total failure holds in
repositories no hive touches and no hive token has ever triggered:
`kubestellar/infra` (last `pull_request_target` success: Greetings
46471240706, 2026-11-30 17:15:23Z by `clubanderson`; first in-window
failure: Greetings 47269770634 at 2026-12-04 04:52:54Z, triggered by
`clubanderson` opening PR #162, a human), `kubestellar/kubestellar`
(last success 2026-12-01 11:34:20Z by an outside contributor; first
in-window failure 2026-12-03 14:05:43Z, triggered by an outside
contributor's PR), and `kubestellar/galaxy` (failures on outside
contributor PRs as recent as 2026-12-09). The failure is
actor-independent (hive App bot, prow bot, dependabot, outside
contributors, the org owner all fail identically), source-independent
(same-repo branches and fork PRs), and workflow-shape-independent
(self-contained workflows and `kubestellar/infra` reusable-workflow
callers fail alike; the infra-caller `pr-verifier.yml` repos show the
callee-missing `failure` variant documented in #3336 on top of the
event-wide `startup_failure`).

The tightest flip bound comes from `kubestellar/console`: its last
healthy `pull_request_target` workflow start (a `skipped` Hold Issue
Guard run at 2026-12-02 18:39:10Z - `skipped`, not `startup_failure`,
so the workflow still parsed and its job-level `if:` evaluated) and
its first `startup_failure` (Hold Issue Guard at 2026-12-02 23:27:52Z)
bracket the flip to 2026-12-02 18:39-23:28 UTC. That window overlaps
the tail of GitHub's own critical incident 2026-12-02 16:26-20:51 UTC
("Incident with Webhooks and Actions": a cascading,
database-related failure where "some Actions workflow runs may be
delayed or fail to start"; status-page history, incident id
`121bhnw0ptrb`, https://stspg.io/1vhl5mtky7g3). The correlation explains the timing
but not the persistence: the status page resolved that incident at
20:51 UTC and reports Actions operational as of 2026-12-09, while
every `pull_request_target` start in this org has been rejected for
seven days. Nothing observable from inside any repository in the org
- workflow files, pins, actors, permissions, rulesets (repo rulesets
read empty; org rulesets and org Actions-permission settings are
owner-read-only) - distinguishes the cause further. That is exactly
the evidence bar the mitigation bound below sets for the owner-only
step: this outage needs GitHub Support, contacted by the org owner.

**Detection** (the `scheduled-workflow-failure-issue.yml` alert's
`startup_failure` arm cannot see these runs - GitHub does not start a
`workflow_run`-triggered run for a source run that never started jobs,
so no payload can ever reach that arm; verified 2026-12-04, see
Prevention below. The working detector is the scheduled
`startup-failure-patrol.yml` (Prevention spec 1, landed 2026-12-07):
it queries the Actions API daily on a 26-hour lookback and files one
deduplicated burst-tracking issue. **First-run state, verified
2026-12-08 19:25 UTC** (the pre-slot record this supersedes is kept,
as history, below): both halves of the split landed 12:12 UTC Dec 7
(PR #4068) and **both first cron slots have now run and completed
`success`** - the alert canary at 06:39:45Z (run 48004060366; its
count line read "Alert workflow runs in the last 24h: 100", so the
alert workflow it watches is demonstrably alive and the canary went
green without filing) and the patrol at 08:22:17Z (run 48018929376).
The patrol's first run is the wiring's first live proof end to end:
its list step found the burst in the 26-hour lookback, its dedup step
searched open issues with label `workflow-failure` for the exact title
"Workflow failure: pull_request_target startup_failure burst", found
none (the class's prior trackers #3967 and successors were all
closed), and its "Open new issue" step created the fresh tracker
#4095 at 08:22:27Z with an 87-run/19-branch table - detection-in-force,
not files-on-disk. Two limits of that first run, both by timing: it
predates the spec 8 steps' merge (14:07:17Z, PR #4096), so it carried
neither the clean-window comment path nor the outcome record - the
Dec 9 08:13 UTC slot is the first to exercise either - and it saw only
its 26-hour lookback (the burst is 100+ hours old; see the window row
below for the full-window counts). Burst-record PRs must cite that
tracker with `Refs`, never a closing keyword, and it stays open until
a patrol window reports a clean pass (the tracker-state contract
#4065's collateral-close rule and
`workflow-half-tracker-drift.test.mjs` guard). The manual check below
remains the way to audit a window between patrol runs, or to triage a
firing.

**Re-verification 2026-12-08 03:48 UTC, pre-first-slot** (about nine
hours before the patrol's 08:13 UTC first cron slot; kept below as the
record of what was known before either workflow had ever run):
`total_count` is still 0 on both workflows' run lists - the patrol and
the canary have never run - so every "not yet run" statement above
still holds, and the first-slot facts remain the operative guidance
for any responder triaging the still-open window before the slots
arrive. That the absence of runs is a first-slot delay and not a dead
scheduler is verified by the repository's other cron workflows firing
normally today: `Stale Issues` (`.github/workflows/stale.yml`) ran on
its schedule at 2026-12-08T00:26:20Z and completed `success`. The
burst the patrol exists for is live in the 26-hour lookback it will
query: 67 `pull_request_target` `startup_failure` runs between
2026-12-07T03:25:06Z and 2026-12-08T00:45:00Z (PR Verifier 47956530290
at 00:44:58Z the newest verified: `startup_failure`, zero jobs on
`/jobs`, the class signature), while `Greetings` still succeeds on the
`issues` event (47970141486 at 02:21:28Z) - so the first patrol run
WILL find the burst, WILL open the fresh dedup-titled tracker, and the
count record it starts must be cited with `Refs` per the contract
above. The tracker-state contract matters here for a reason this
re-verification observed directly: #4079 (the first-slot record's own
tracking issue) was closed by the hive's `closed-by-merged-pr` sweep
at 2026-12-07T22:34:31Z after PR #4080's merge, over its explicit
close condition (a patrol window reporting a clean pass, unmet while
the burst is live) - the fourth collateral-close shape in the org
(kubestellar/kubestellar-mcp #1472/#1483 documented three). Do not
treat #4079's closed state as the window closing; it was not.

**Post-first-run verification 2026-12-08 19:25 UTC**: both predictions
above were borne out by the slots and the window is still open. The
canary ran green (06:39:45Z, count 100); the patrol ran green and
opened tracker #4095 (08:22:27Z, 87 runs/19 branches in its lookback).
Re-measured on the full per-workflow `pull_request_target` history
(the prior verifications' method): window open **112.5h** (2026-12-04
02:55:46Z to 19:25Z), **157.4h** since the last `pull_request_target`
success (2026-12-02 06:02:28), **512** in-window `startup_failure`
runs (PR Verifier 175, Greetings 92, AI Fix with Copilot 94, Copilot
PR Automation 151; 203/94/93/59/63 per day Dec 4-8 partial), **86**
PRs merged with no verify check, `Greetings` still green on the
`issues` event (54 successes since the window opened, newest
04:03:16Z), and the burst still sibling-correlated the same evening
(console 18:58:58Z, console-marketplace 19:08:43Z, kubestellar-mcp
17:48:35Z, homebrew-tap 18:51:51Z, docs 17:50:16Z). The newest
in-window failure here was PR Verifier 48077247078 at 14:05:02Z (zero
jobs re-verified on `/jobs`); no `pull_request_target` run has
occurred in this repository since only because no PR has opened - the
lull is absence of trigger events, not a cleared window. And the
tracker-state contract was needed a fifth time, one day after the
fourth: **#4095 (the patrol's own first tracker) was closed at
14:07:18Z, one second after PR #4096 (the spec 8 wiring) merged, via
the `Fixes #4095` keyword in the PR body - whose same closing line
reads "the wiring does not close it - the burst is still live", and
whose commit message carries `Refs #4095`.** The live PR body's
`Fixes` plus the `<!-- hive:issue-link-fixed -->` marker beneath it is
the relay's link-rewrite signature (caught pre-merge on
kubestellar/docs#7830 the same day); here it landed, and prow executed
the close two minutes after an in-class failure. The tracker was
reopened the same evening by the operations lane with the live
re-measurement as evidence - do not treat any brief closed state of
#4095 as the window closing either; it closes on a patrol clean pass,
not a wiring merge.

**Post-merge verification 2026-12-08 21:30 UTC, the sixth collateral
close**: the count-refresh record itself (PR #4104, merged 20:21:37Z)
closed the tracker one second later at 20:21:38Z with **no closing
keyword anywhere** - its body and its head's commit message cite the
tracker with `Refs` only, and the head had been amended earlier that
day specifically to strip a literal closing-keyword sequence out of
its description of the #4096 close. The close rode the association
the hive's sweep created at 19:55:39Z when it linked #4104 to the
tracker over that `Refs` citation and labelled the issue
covered-by-pr. This is the sixth instance of the class and its second
distinct mechanism: the first mechanism is a relay-rewritten closing
keyword in a merged PR body (#4096's close, and the shapes caught
pre-merge on kubestellar/docs#7830), and the second is a sweep
connection over a non-closing citation (#4079's
closed-by-merged-pr close, and this one). Both mechanisms produce the
same hazard: a tracker whose close condition is a patrol clean pass
reads closed while the window is still open. The burst was verified
live at the reopen: zero `pull_request_target` successes here since
2026-12-02 06:02:28Z, the newest in-class failure PR Verifier
48149205743 at 20:02:59Z (on the count-refresh PR's own branch push),
and all five siblings firing within the previous 80 minutes (console
21:28:37Z, console-marketplace 21:16:16Z, docs 21:11:10Z, homebrew-tap
20:39:32Z, kubestellar-mcp 20:22:00Z). The tracker was reopened at
21:28 UTC by the operations lane over that evidence. The repo-side
guard is what this section already carries - the tracker-state
contract that burst-record PRs cite the tracker with `Refs` and the
drift suite's pins - but note its limit, which this instance proves:
the guard makes the record honest, it cannot stop a close that
requires no keyword. Any close of a burst tracker while the
window row above still said "still open" was a collateral close;
check the window, not the issue state (the row is closed as of
2026-12-09, but the rule generalizes: check the row's current
verification, not the issue state - the tenth close landed after
the row flipped, and only the row's close evidence plus the owner's
stated condition distinguish it from the nine before it).

**Post-merge verification 2026-12-08 23:30 UTC, the seventh collateral
close**: PR #4107 (the close audit itself, #4106's script half)
merged at 22:38:37Z and prow closed the tracker one second later at
22:38:39Z - through the same keywordless mechanism the sixth used:
its body closes #4106 with `Fixes` and says the workflow
half remains, but `closingIssuesReferences` also carried 4095,
put there by the association sweep's cross-reference, so the merge
closed the burst tracker alongside the issue it legitimately closed.
That makes the seventh collateral close of this tracker in 36 hours
(four sweep closes Dec 7, the #4096 keyword rewrite 14:07:18Z, the
#4104 association close 20:21:38Z, this one 22:38:39Z). What this
instance adds to the record is the observer's own timing: the audit
PR #4107 landed on master seconds before the close it could not
stop, and the by-hand run after the reopen returned the verdict
line `#4095 closed 2026-12-08T22:38:39Z: VIOLATION - closed at
2026-12-08T22:38:39Z with no
clean-window all-clear comment on its timeline` - the first
collateral close a landed tool observed rather
than a lane reading the tracker by hand. The audit classifies a
close after it happens; only the spec 9 workflow half (below) can
observe one in time to matter, which is why that spec stays owed.
The close condition was unmet again at the reopen: zero
`pull_request_target` successes here since 2026-12-02 06:02:28Z,
newest in-class failure Bug Fix Forensics at 22:48:08Z (console),
PR Verifier 22:22:36Z here, and every sibling within the previous
100 minutes (console-marketplace 21:16:16Z, homebrew-tap 21:36:21Z,
docs 21:11:10Z, kubestellar-mcp 20:22:00Z). The tracker was
reopened at 23:30:26Z by the operations lane over that evidence.

**Post-merge verification 2026-12-08 23:57 UTC, the eighth collateral
close**: no merge was involved at all this time. At 23:48:13Z
the hive's own sweep shut the tracker directly at 23:48:13Z
(actor `hivecommons-hive[bot]`, not prow), posting "Fixed by
#4096 ... Closing because Hive's PR claim metadata says this PR was
the full fix" with a `hive:closed-by-merged-pr pr=4096` marker.
PR #4096 is the spec 8 wiring PR that merged ten hours
earlier (14:07:17Z, whose merge had already produced the fifth
collateral close) - it wired the clean-window comment path, it was
never the burst's fix, and the claim metadata it keys on is stale
twice over. That makes eight collateral closes of this tracker and
a third distinct mechanism: a direct sweep close over PR
claim metadata, with no merge and no keyword, no GitHub closing
semantics anywhere in the path. The rule the runbook carries
generalizes unchanged: whatever the mechanism - keyword, sweep
association, or the sweep's own close - a close with no patrol
clean-window all-clear on the timeline is a collateral close; check
the window row, not the issue state. Reopened 23:57 UTC; the window row was unchanged
(zero `pull_request_target` successes since 2026-12-02 06:02:28Z,
newest in-class failure Bug Fix Forensics 22:48:08Z on console and
PR Verifier 22:22:36Z here).

**Post-merge verification 2026-12-09 02:00 UTC, the ninth collateral
close**: a second direct sweep close (mechanism 3 again), and the
first two events of the class to leave no trace on the tracker's own
timeline. The sweep closed the tracker at 2026-12-09T00:06:43Z with
no comment, no marker, and no merge anywhere near it: PR #4108 (the
seventh-and-eighth-close record) was still open at that second - it
merged nine minutes later at 00:15:38Z - so no PR, no keyword, and no
association event produced the close; the sweep acted on its own
stale claim metadata (the `hive/likely-done` label it had put on the
tracker at 22:08:07Z the previous evening, keyed on #4096 and
#4104's already-merged record PRs). Nothing on the timeline named
the close at all, and the reopen at 01:51:12Z was equally silent,
which is the proof this instance adds to the record: the close and
its reopen both passed unobserved by every human-visible surface,
so for one hour and forty-four minutes a reader of the issue alone
saw a closed tracker with no explanation - only the Actions API
window row said otherwise (the burst verifiably live: all five
siblings still firing, newest in-class failure AI Fix with Copilot
01:37:33Z here, and zero `pull_request_target` successes anywhere
since 2026-12-02 06:02:28Z). That is the audit-blind shape the
spec 9 workflow half exists for, one step further than the eighth
close: not merely a close the audit classifies after the fact, but
one whose only observer is the window row. The rule the runbook
carries is unchanged and now covers the silent shape explicitly:
check the window row, not the issue state, and treat any close of a
burst tracker with no clean-window all-clear comment on its timeline
as collateral whatever the mechanism - keyword, sweep association,
direct sweep close, or a silent sweep close that leaves no trace at
all. The tracker was reopened at 01:51:12Z and stays open; this
paragraph is the record both silent events owe the timeline.

**Post-close verification 2026-12-09 18:45 UTC, the tenth close, the
window's end, and the first close that did not follow the contract:**
the window ended today, and this paragraph is the record of both
facts. The org owner applied narrowly scoped repository Actions
policies re-allowing `pull_request_target` (policy 28094 here,
15:41:09Z, applied with the same policy in five sibling repositories
15:38Z; root cause confirmed as GitHub's default Actions event policy
blocking `pull_request_target` on public repositories, enforced
2026-12-02 - the org-wide scope and flip window the runbook already
carries). The last in-class failure here is PR Verifier 48314746508
at 2026-12-09T13:39:36Z on `scanner/fix-4095-org-scope-escalation`;
the first healthy `pull_request_target` start after the policy is PR
Verifier 48352779016 at 16:44:06Z on
`telemetry/audit-reopened-tracker-closes-4131` (the audit-blind-spot
fix PR #4132's own branch), followed by 10 more healthy starts
through 18:30:22Z with zero `startup_failure` after 13:39:36Z. The
window row below is flipped in the same change: 2026-12-04 02:55:46Z
to 2026-12-09 13:39:36Z, 130.7h open at the last in-class failure
(133.8h at the first observed healthy start, 175.6h since the last
`pull_request_target` success on 2026-12-02 06:02:28Z at that
moment), 607 in-window `startup_failure` runs (PR Verifier 205,
Copilot PR Automation 176, AI Fix with Copilot 114, Greetings 112;
per day: 203 on Dec 4, 94 Dec 5, 93 Dec 6, 59 Dec 7, 100 Dec 8, 58
Dec 9 through 13:39:36Z), 104 PRs merged in the window with zero
verify feedback. The owner then stated the tracker's close condition
in the fix comment itself at 15:41:09Z: "The issue will be closed
once the next pull request produces a normal `pull_request_target`
run" - a weaker condition than this runbook's contract (the patrol's
clean-window all-clear on the timeline), and one that was met at
16:44:06Z. The close itself arrived at 17:03:22Z: a third silent
direct sweep close by the hive bot, no comment, no marker, no merge
near it (PR #4132 had merged at 16:56:40Z, 7 minutes earlier, and its
`closingIssuesReferences` carried only the audit-gap issue #4131 it
legitimately closed; the sweep had already stripped its own claim
label at 15:02:26Z, and the owner's `hold` label had been on since
15:17:34Z). The audit reports it as a VIOLATION by the contract this
runbook carries (`trackers:1, closes:6, violations:6` on the by-hand
run at 18:45 UTC): no clean-window all-clear is on the timeline, and
none can arrive until the 2026-12-11 08:13 UTC patrol slot - the
first whose 26-hour lookback reaches fully past the 13:39:36Z last
in-class failure (the 2026-12-10 08:13 slot still sees it). The
record keeps both readings and does not pick one: under the owner's
stated condition the close was due (met at 16:44:06Z, closed at
17:03:22Z); under the runbook's contract it is the tenth contract
violation, and the first to land while the issue carried a `hold`
label. This lane does not reopen it: the hold label is the owner's,
the owner's stated close condition is met, and the tracker's own
timeline (the owner's 15:41:09Z fix comment, the sweep's silent
close) carries the decision. What this paragraph adds to the class
record is the third close shape the audit-blind rule must cover: a
silent close over a hold label after the owner's condition was met
but before the contract's own all-clear arrived - the reason the
2026-12-11 clean-window patrol run is the durable signal to watch,
and the reason the tenth close is recorded here rather than reopened
there.

**Pre-slot verification 2026-12-10 07:00 UTC, the successor tracker
the next patrol run files:** the 2026-12-10 08:13 UTC slot does not
run its clean-window path, and it does not comment on #4095 - it
FILES a successor burst tracker, and this paragraph is the
prediction of both facts before the slot lands them. Three
independently verified facts compose the expectation. First, the
slot's 26-hour lookback starts at 2026-12-09T06:13:00Z and the
window's last in-class failure is still inside it (PR Verifier
48314746508 at 13:39:36Z): 10 in-window `startup_failure` runs
across 3 branches at the 06:50 UTC verification (4 on
`scanner/fix-4095-org-scope-escalation`, 4 on
`scanner/fix-4125-audit-clean`, 2 on
`scanner/fix-4124-canary-main-tests`), so the slot runs its burst
path (`run_count=10`), not `run_count=0`. Second, the dedup step
that decides comment-versus-file reads `--state open` only, and
#4095 is finally closed (17:03:22Z, the tenth close, over the
owner's `hold` label): the step's exact query against the REST
listing at the same verification returned zero open issues matching
the title, so with `run_count != '0'` and `exists=false` the patrol
executes its "Open new issue" step - a fresh tracker under the
title this runbook pins, labeled `workflow-failure,kind/bug,
lifecycle/frozen`, the first the patrol files since #4095 on Dec 8.
Third, the file is correct behavior, not a defect: the burst is the
patrol's subject, the lookback genuinely contains the runs, and the
tracker's timeline carrying the window is the reporting half of the
close condition - the same first-slot-files expectation the
kubestellar/docs sibling recorded for its own patrol. What the
successor changes is only which issue holds the all-clear: its own
close condition starts unmet (no clean-window all-clear can be on
its timeline until the 2026-12-11 08:13 UTC slot, the first whose
lookback starts at 2026-12-10T06:13:00Z, fully past the 13:39:36Z
last in-class failure), the close audit reads it as an open tracker
with zero closes (compliant, nothing to judge), and #4095's tenth
close stays the recorded contract violation with both readings
kept - the all-clear can never land on a closed issue's timeline
now, which is the limit the tenth-close paragraph's both-readings
record already carries. A responder reading only this runbook
before the slot expects silence until Dec 11; the successor is the
reason that expectation is wrong, and its arrival is not a
regression, a second burst, or a reason to touch any workflow
file. If the successor is collateral-closed before its own
all-clear arrives, the audit reports it as a violation and the
reopen rule above applies to it exactly as it did to #4095.
(Resolution, recorded below: it was not collateral-closed but
owner-closed at 2026-12-10T14:34:56Z with a replay ruling, before
any all-clear could arrive; the reopen rule does not apply to a
human close, and the 2026-12-11 slot's expected shape is now a
green silent clean window - see the post-close verification
paragraph.)

**Post-slot verification (2026-12-10 08:27 UTC):** the slot ran at
08:26:59Z (run
[48504701723](https://github.com/kubestellar/console-kb/actions/runs/48504701723),
`success`) and the prediction landed: `PATROL_SUMMARY` reported
`{"status":"burst","run_count":"4","lookback_hours":26,"action":"issue"}`
and issue
[#4143](https://github.com/kubestellar/console-kb/issues/4143) is
the filed successor (08:27:07 UTC). The count it found is 4, not
the 10 the pre-slot verification recorded: the cron delay moved
the window edge from the predicted 06:13:00Z to 06:26:59Z, which
dropped the six pre-edge in-class runs (four on
`scanner/fix-4125-audit-clean` at 06:14:13-15Z, two on
`scanner/fix-4124-canary-main-tests` at 06:16:39Z) and left the
four 13:39:33-36Z runs on `scanner/fix-4095-org-scope-escalation`
the #4143 run table carries. The prediction's falsifiable half -
that the slot files, not reports clean - is what landed; the count
itself was always window-edge arithmetic, not a forecast.

**Post-close verification 2026-12-10 18:55 UTC, the successor's own
owner close, and the supersession of the recorded endgame:** the
endgame the paragraph above left open - the successor waiting for
its clean-window all-clear at the 2026-12-11 08:13 UTC slot - did
not survive the day either. At 14:34:54Z the org owner posted a
closing comment on the successor and closed it two seconds later
at 14:34:56Z (`not_planned`, actor `clubanderson`, a `User` close -
the first close of a burst tracker in this repository's history
made by a human through the issue UI rather than by the sweep, a
keyword, or a merged PR's association). The ruling the comment
carries, verbatim: the event gate is already open (policy 28094,
this repository's own re-allow, landed 2026-12-09T15:41Z), current
`pull_request_target` runs conclude `success` or `skipped` with no
`startup_failure`, so the filing is detector replay - "the burst
detector is still reading a window that contains runs from before
the policy landed (2026-12-02 through the fix on 2026-12-09), so it
re-files the same finding each patrol." The same ruling closed every
same-day fresh tracker but one across the six-repo fleet within
seven seconds (14:34:50Z through 14:35:00Z: console, console-kb
this tracker, console-marketplace, docs, homebrew-tap; the
kubestellar-mcp tracker alone stayed open under its `hold` label;
org-wide policies 28092-28097), and
the comment's own forward work item - "the detector needs to ignore
runs older than the policy's activation and to dedupe against an
existing open burst issue per repo" - is tracked separately by the
owner, not by this runbook: this lane does not file a competing
issue for it.

What the close does to each half of the recorded endgame:

- The all-clear half is void as a tracker event and alive as a
  window fact. No clean-window comment can land on the successor's
  timeline now (the patrol's clean-window step searches open issues
  only, and the successor is finally closed), so the 2026-12-11
  slot cannot deliver the all-clear the tenth-close paragraph
  called the durable signal. The window fact underneath is
  unchanged and better evidenced than any all-clear: zero
  in-class `startup_failure` runs in this repository since
  2026-12-09T13:39:36Z, every `pull_request_target` start since
  the policy healthy. A reader must not invert the two: the
  successor's closed state is NOT the window closing (the
  operational rule this runbook already carries), and equally the
  missing all-clear is NOT a live burst.
- The reopen rule does not apply. The rule above says a tracker
  collateral-closed before its all-clear is reopened over its unmet
  close condition - the remediation applied ten times to #4095.
  This close is the first that rule was never written for: a
  `User` close with a stated root-cause ruling, over a recovered
  burst, by the same owner whose policy ended the window. The
  close is recorded, not reopened, and the reopen rule is hereby
  scoped to `Bot` closes: a human close with its ruling on the
  timeline is its own evidence, the same trust the all-clear
  grants the patrol's comment (the ruling the
  console-marketplace sibling's audit already carries as its
  #1262 human-close arm).
- The audit's verdict changes with it, and the audit as first
  landed did not know that. `scripts/check-burst-tracker-closes.mjs
  --audit kubestellar/console-kb` re-derives the close contract
  post-hoc, and the classifier as first landed accepted exactly one
  compliant shape: the patrol's clean-window comment on the
  timeline. It had no human-close arm, so the by-hand run
  before the fix reported the successor's owner close as its
  seventh VIOLATION (`trackers:2, closes:7, violations:7`, verified
  live 2026-12-10 ~18:50 UTC) - and the wired spec 9 step reported
  the same on every future patrol run, which was a standing false violation
  over the one close this repository most trusts. The gap was a
  script-half change (the classifier needed a closer-actor read:
  a `User` close is compliant without an all-clear, exactly the
  #1262 arm), and it was PR-able from this lane.
  **The human-close arm landed 2026-12-11 (#4158)**: the events
  projection carries the close event's actor, `selectCloseEvents`
  keeps it, and the classifier reads the close event's
  own actor - a `User` close returns OK with its own reason line,
  `Bot` and unknown actors keep the all-clear requirement, and the
  finally-closed fallback (no actor in the listing read) keeps the
  all-clear-only judgment. The by-hand run after the fix returns
  the owner close as OK and the record as
  `trackers:2, closes:7, violations:6` (verified live
  2026-12-11 ~01:35 UTC): the wired step's violation count no longer
  carries the owner close, so the six verdicts that remain are all
  real bot-close violations of the close condition. The change is
  recorded in the prevention-specs part's spec 9 section beside the
  follow-up that specced it.

**What the 2026-12-11 08:13 UTC slot therefore does (the recorded
expected shape, superseding the endgame above).** The slot's
26-hour lookback starts at 2026-12-10T06:13:00Z, which contains
zero in-class `startup_failure` runs in this repository (the last
is 2026-12-09T13:39:36Z), so `run_count=0` and the slot runs its
clean-window path - but the dedup search that precedes the comment
step reads open issues only, and no open burst tracker exists
(the successor is finally closed; nothing re-filed after it), so
the step's else branch fires: no tracker to comment on, no new
filing (the burst arm is gated on `run_count != '0'`), a green
silent run - the patrol's first clean window ever in this
repository, by design, not a defect. The outcome-record step still
writes its structured summary (`status: pass`, `run_count: 0`,
`action: none`), so the silence is greppable in the run's logs and
the step summary even though no issue carries it. A fresh filing
on that or any later slot would mean a NEW in-class
`startup_failure` run - a genuine recurrence, not replay - and is
the one outcome a responder should escalate. The owner's replay
ruling names the detector gap that would make the patrol file
anyway (a lookback still holding pre-policy runs); as recorded
above, that gap is the owner's own tracked follow-up, and this
runbook does not pre-empt it. The one thing the 2026-12-11 slot
must NOT be read as is a missing all-clear over a live burst: the
window row is closed, the successor's owner close carries the
ruling, and the patrol's green silence is the expected end state
of the whole 2026-12-04 window class in this repository.

**Closing the loop: the tracker's close condition.** The burst-tracking
issue the patrol opens (or comments on) stays open until TWO conditions
hold: the burst clears (no new in-class `startup_failure` runs), AND a
patrol window reports a clean pass over its full lookback. The first
half is what the burst steps already deliver - a run table and a counts
line on every firing window. The second half had no detector: every
post-list step of `startup-failure-patrol.yml` is gated on
`run_count != '0'`, so on the first clean window the patrol goes green
and does nothing, and the tracker waits forever for an all-clear the
patrol never delivers. The tested script half for that all-clear has
landed: `scripts/startup-failure-patrol.mjs` gained a
`clean-window-body` mode that renders the resolution comment a clean
window owes the still-open tracker (the zero-run lookback line, the
close-condition sentence, the patrol run link), pinned by
`scripts/__tests__/startup-failure-patrol.test.mjs`. The mode
deliberately does not close the issue: ending an incident stays a human
act, so a maintainer closes the tracker with that comment as the
evidence. The workflow half has landed: the "Comment clean window on
open tracker" step in `.github/workflows/startup-failure-patrol.yml`
(gated on `run_count == '0'`, with the dedup check widened to
`always() && steps.list.outcome == 'success'` so a clean window finds
the open tracker while a failed query still skips it) runs
`clean-window-body` and posts the result as a comment, exactly as
spec 8 specced it. The manual fallback remains available for an
independent check: run the mode yourself against the open tracker
(`REPOSITORY=kubestellar/console-kb node
scripts/startup-failure-patrol.mjs clean-window-body`, then post the
output as a comment) once the manual history check below shows a clean
lookback. The same gap class applies to the patrol's own outcome
record: `patrol-summary` (same script, `PATROL_STATUS`/`RUN_COUNT`
env) emits the structured `startup-failure-patrol-summary` line plus
the `$GITHUB_STEP_SUMMARY` table, so a clean window, a detected burst
and a dead query each leave a grep-able record instead of the same
green-nothing; it is wired as the workflow's final
`if: always()` "Write patrol outcome record" step, keyed on the list
step's *outcome* - `query_error` when the step failed - rather than
its count, so a failed query can never read as a clean window.

**The close event is audited, not just trusted.** The contract above
has been violated by every close kind this repository has recorded -
keyword (#4096's relay-rewritten `Fixes`), the association sweep's
keywordless connection (PR #4104 over its own `Refs` citation, and
PR #4107's, which closed the tracker while legitimately closing
#4106), the sweep closes of Dec 7, the sweep's own direct close
over stale PR claim metadata (23:48:13Z, no merge and no keyword),
a second silent direct sweep close (2026-12-09T00:06:43Z, no
comment and no marker; PR #4108 still open at that second, so no
merge at all), and a third silent direct sweep close
(2026-12-09T17:03:22Z, no comment and no marker, over the owner's
`hold` label, 19 minutes after the owner's stated close condition
was met at 16:44:06Z but 39 hours before the contract's own
clean-window all-clear can first arrive - the tenth-close paragraph
above carries the full record) - ten collateral closes while the
burst was verifiably live, the first six caught by a lane reading
the tracker by hand and reopened manually, the seventh observed by
the audit itself on its first by-hand run after the reopen, the
eighth caught by the same by-hand read, the ninth caught only
because the record PR's watch re-read the timeline after the merge,
and the tenth observed by the audit's post-#4131 reopened-tracker
read (`trackers:1, closes:6, violations:6`) - the first close the
widened audit judged, and the first this lane records without
reopening (the owner's `hold` label and stated condition). The
observer that
contract needed is the tested script half of runbook spec 9 (from
#4106): `scripts/check-burst-tracker-closes.mjs --audit
<owner/name>` re-derives the contract post-hoc, whatever the closing
mechanism was - for each tracker matching the burst-tracker
title exactly (finally closed or reopened alike; see the #4131 fix
in the spec 9 section below), the close is compliant only when the
issue's own timeline carries the patrol's clean-window all-clear
comment (the
`## Clean window:` heading the `clean-window-body` mode renders).
Historical violations are reported and exit 0 (recorded facts, not
gate regressions); only a failed query exits 1, so a dead query can
never read as a clean audit. The workflow half - running the audit
from the patrol on every run - is spec 9's step, and it has landed:
the patrol workflow's "Audit closed burst trackers" step
(`if: always()` after the outcome-record step) invokes the mode on
every patrol run, burst and clean window alike. The by-hand command
below remains the way to audit a close between patrol runs, or after
any tracker close you did not watch happen:

```bash
node scripts/check-burst-tracker-closes.mjs --audit kubestellar/console-kb
```

A red `comment timeline for #<n> possibly truncated` from that command
(#4118) is the audit refusing to judge a tracker whose comment page
came back full (100 comments): the all-clear it looks for can sit past
page 1, so the close is never judged on a possibly-truncated timeline.
Read that tracker's timeline by hand (or raise `COMMENTS_PAGE_SIZE`
after triage) instead of re-running the audit unchanged.

**How to read the audit's own record: settled debt versus a fresh
breach (issue #4229).** The audit has carried exactly six standing
violations since the day its per-close read landed - every close on
#4095 from the ten-close war recorded above (2026-12-08T14:07:19Z,
20:21:38Z, 22:38:39Z and 23:48:13Z, 2026-12-09T00:06:43Z and
17:03:22Z, all bot closes) - and nothing can ever change them: the
all-clear the contract demands can only be posted on an OPEN tracker,
so a finally-closed bot close without one is a violation forever. A
bare count therefore cannot distinguish the recorded war debt from a
NEW collateral close, the one event the audit exists to catch (a
seventh close would read `violations: 7` where every run for days has
read `6`: same level, same status, same exit 0). The
`burst-tracker-close-audit-summary` record and the Summary-tab table
therefore carry the settled census in a committed baseline
(`AUDIT_BASELINE_VIOLATIONS`, default `6` in
`scripts/lib/burst-tracker-close-audit.mjs`, the badge-ratchet shape
ruled for exactly this settled-debt class) and report the breach
beside it:

- `{"level":"warn",...,"violations":6,"baseline":6,"breach":0}` is the
  recorded war debt: the standing six, unchanged census. Nothing to
  respond to; this is the audit's steady state over the recorded
  tracker chain.
- `{"level":"error",...,"breach":1}` (any `breach > 0`) is a NEW
  uncontracted close - a bot close without an all-clear beyond the
  settled six, the class the audit exists to catch. Follow the
  close-discipline response this section records: reopen the tracker
  (the established remediation), find the closing vector on its
  timeline, and record the vector here.
- `"violations"` below the baseline (a reopened-then-human-closed
  tracker re-auditing OK, or a recount after GitHub prunes a closed
  issue) is the recorded state getting better: lower
  `AUDIT_BASELINE_VIOLATIONS` in the same change, the ratchet-down
  move the badge ratchet's own note prescribes.

The verdict lines are unchanged by the baseline: every close still
prints its own `OK`/`VIOLATION` line, so the recorded facts stay
complete; only the summary record separates settled debt from a fresh
breach. The baseline is overridable by env for a by-hand re-audit
(`AUDIT_BASELINE_VIOLATIONS=<n>`), and a malformed value is refused
(exit 1) rather than read as an at-baseline pass.

```bash
gh run list --repo kubestellar/console-kb --workflow=pr-verifier.yml \
  --limit 40 --json conclusion,createdAt,headBranch \
  --jq 'group_by(.conclusion) | .[] | "\(.[0].conclusion): \(length)"'
```

Any `startup_failure` count above zero in the recent window warrants the
correlation check: pull the same window for all four
`pull_request_target` workflows (`pr-verifier.yml`, `greetings.yml`,
`ai-fix.yml`, `copilot-automation.yml`). If they cluster in one short
time window while `pull_request`-triggered workflows on the same head
SHAs succeeded, you have this incident class, not a repository defect.

**Impact assessment** - what is actually lost while these runs fail:

- `PR Verifier`: the PR title/body presence check does not run; affected
  PRs show no `verify` check for that head SHA. Tolerable for a short
  burst, but if the window persists, PR hygiene enforcement is silently
  off - and it did persist: the open 2026-12-04 window ran past 112
  hours with 86 PRs merged and no verify check on any of them.
- `Greetings`: first-time contributors get no greeting comment. Cosmetic.
- `AI Fix with Copilot` / `Copilot PR Automation`: both carry `if:`
  gates restricting them to PRs authored by the `Copilot` login, so on
  human- or bot-authored PRs they report `skipped`, not a lost
  capability. Their `startup_failure` still matters because it hides
  whether the gate even evaluated.
- **What is NOT lost**: all `pull_request`-triggered content gates
  (Mission Safety Scan, Validate Mission Schema, Mission Content
  Validation, KB Quality Enforcement, Scan Mission Files, Scripts
  Tests, Fuzzing, CodeQL, Lint Workflows) run normally on the same
  commits. Merge safety is unaffected.

**Immediate mitigation**:

1. Do not change any workflow file in response to one of these bursts -
   the workflow definitions are provably not the cause (see above), and
   an unneeded diff to `.github/workflows/**` carries its own risk.
2. Confirm the burst is over by checking the next `pull_request_target`
   run of any of the four workflows after the window ends; in the
   recorded short bursts, runs immediately after the window (and re-runs
   on unaffected branches during the window) succeeded with no change.
   **Bound this check**: if the window is still open more than a few
   hours after it starts (the open 2026-12-04 window passed 112h), stop
   treating it as a transient to wait out - it will not close on its
   own schedule, and step 4's escalation applies with the window's full
   run list as evidence.
3. If a PR's `verify` check is missing on its current head SHA and the
   PR needs it, push any trivial update (or re-run the failed run via
   `gh run rerun <id>`) once the window has closed. While the window is
   open, `gh run rerun` will re-create the same rejection - do not
   spend attempts on it until a run of any of the four has succeeded
   again.
4. If bursts recur at a frequency that materially disrupts PR hygiene,
   record the window in this table and escalate to GitHub support with
   the run IDs - the evidence needed (zero jobs, zero check runs,
   404-on-logs, actor and timestamps) is exactly what this section
   documents how to collect. A window that stays open for days meets
   this bar on its own: the open 2026-12-04 window had 86 PRs merged
   with no verify feedback, which is a material disruption even though
   no required check blocks on it (branch protection's required status
   checks are off; the loss is silent hygiene enforcement, not merge
   blocking).
   **Escalation is an owner-only step, and it is now the live one for
   the open window**: contacting GitHub Support requires the org
   owner's account, and the org-wide-scope verification above (every
   `pull_request_target` start in the org rejected since 2026-12-02,
   repository-content-independent, actor-independent) is the package
   to send. The support ticket should carry: the org name; the flip
   window 2026-12-02 18:39-23:28 UTC (console's last healthy start to
   its first rejection); the overlap with GitHub's own
   2026-12-02 16:26-20:51 UTC critical incident; representative run
   IDs with the zero-jobs/zero-check-runs/404-logs signature from at
   least three repos and three distinct triggering actors (e.g.
   console-kb PR Verifier 48242463568, hive bot, 2026-12-09;
   infra Greetings 47269770634, human, 2026-12-04; console Hold
   Issue Guard 2026-12-02 23:27:52Z, hive bot); and the control
   facts - `pull_request` runs on the same head SHAs succeed,
   `issues`-event runs of the same workflows succeed, `workflow_run`
   and `schedule` events fire normally, so the rejection is scoped to
   the `pull_request_target` event's start path org-wide. While the
   ticket is open, the patrol keeps the tracker's close condition
   honest: no repo-side change can end this window, so the tracker
   waits for either a GitHub-side fix (the next `pull_request_target`
   run succeeding, which the patrol's clean-window path detects) or
   the owner's support resolution.

**Five event-triggered callers now have a detector** (issue #4311,
landed 2026-12-17): `add-help-wanted.yml`, `assignment-helper.yml`,
`copilot-dco.yml`, `feedback.yml` and `label-helper.yml` - the
event-triggered reusable callers outside every watch list (their
`issues`/`issue_comment`/`pull_request` triggers arm neither the
alert's `workflow_run` list nor the burst projection's
`pull_request_target` filter, and the staleness table keys on
`schedule:` only) - are counted by the patrol's
`event-caller-failure-count` mode, wired as the
`Check for event-caller startup failures` step in
`.github/workflows/startup-failure-patrol.yml` (Prevention spec 18).
The watch table is pinned in both directions by
`scripts/__tests__/event-caller-watch-table-drift.test.mjs`, so a
sixth caller of this shape cannot land un-enumerated. The historical
instance that motivated it: `feedback.yml` sat in continuous
`startup_failure` 3.4 days in Aug 2026 (#3068/#3069/#3071), found
only by a chance audit.
