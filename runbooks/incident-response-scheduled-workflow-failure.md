# Incident Response: Scheduled/Publish Workflow Job Failure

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
| `Generate Platform Install Missions` (`.github/workflows/platform-install-gen.yml`) | 4x daily, 00:00/06:00/12:00/18:00 UTC | Generates install missions, writes `fixes/platform-install/**` and `fixes/index.json` directly to `master` |
| `Fuzzing` (`.github/workflows/fuzz.yml`) | daily, 06:00 UTC | Fuzzes the JSON parsers/schema/scanner that gate mission content safety |
| `CodeQL Security Analysis` (`.github/workflows/codeql.yml`) | nightly, 05:30 UTC | Recurring JavaScript/TypeScript security scan of `master` |
| `OpenSSF Scorecard` (`.github/workflows/scorecard.yml`) | weekly, Monday 06:00 UTC | Recurring supply-chain security posture scan of `master` |
| `Stale Issues` (`.github/workflows/stale.yml`) | daily, midnight UTC | Sweeps and labels/closes stale issues repo-wide |
| `Mission Freshness Audit` (`.github/workflows/mission-freshness-audit.yml`) | weekly, Monday 07:30 UTC | Compares every `fixes/cncf-install` mission's pinned install version against its upstream chart index or latest GitHub release and reports per-tier drift counts (#3975, #4021); always exits 0 — it reports, it does not gate, and until the spec 6 filing step lands it files no issue on its own: the counts reach only the run's step summary and report artifact |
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
table plus `Mission Freshness Audit` (added by
[#4021](https://github.com/kubestellar/console-kb/pull/4021)),
`Startup Failure Patrol` and `Alert Workflow Canary` (added with the
workflows themselves, 2026-12-07).
A red run is therefore no longer visible only via the Actions tab; it
produces a tracked GitHub issue within minutes. This runbook's manual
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
2026-12-09 (issue #4123, measured baseline minus the stale-tolerance
slack). The PR's own checks never ran (see the detection note below), so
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
| 2026-12-05 04:22 | Fuzzing 47478282436 + Scripts Tests 47478282443 (merge 0d5e70fc, PR #4022) | coverage threshold: branches 83.97% vs 87% (cause B; no orphan, no index change; 84% was the floor at run time - re-baselined 2026-12-09 by #4123) | none | next merge 65f7b7a8 lifted branches to 84.07% (over the then-84% floor), next push runs green |
| 2026-12-05 04:23 | Fuzzing 47478371665 + Scripts Tests 47478371686 (merge 3b1b9543, PR #4028) | same coverage-threshold failure, same 83.97% (cause B) | none | same |
| 2026-12-05 00:42 | Fuzzing 47456284840 + Scripts Tests 47456284809 (merge f57bec50, PR #4016; `scripts/ exec-site ledger` job also failed) | exec-site ledger line drift: mission-content-validation.mjs 162/206 -> 200/244 (cause C; no orphan, no index change, coverage healthy, 2,466 of 2,469 tests passing) | none | PRs #4017/#4015 re-pinned the ledger lines; next green push 47461331044 on 821f07a at 01:26:16Z (44 minutes red) |

Every cause-A `Fuzzing` run above failed in its "Run scanner regression
test suite" step (`npm test`), the `runbook-catalog-invariants` orphan
assertion naming the just-merged mission file, and the corresponding
`Scripts Tests` push run on the same SHA failed identically where one
exists in the record. The two cause-B rows failed the same step at the
vitest global coverage gate instead (`ERROR: Coverage for branches
(83.97%) does not meet global threshold (87%)` - the floor since the
2026-12-09 re-baseline, issue #4123; 84% at the time of the run), with all 2,467 tests
passing and the full coverage table printed in the log - the suite is
healthy, the aggregate ratio is not. The cause-C row failed the two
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

## Symptoms

- `fixes/index.json` (or `search-state.json`) has not been updated in
  longer than its expected cadence (see schedule column above).
- A mission file merged via PR does not appear in `fixes/index.json` after
  the next expected `Build Mission Index` run.
- No new `cncf-mission-gen` or `install-missions` labeled PR has appeared
  in the last 24h/7d despite open upstream CNCF activity.
- `docs/slo.md` section 3 ("Time-to-detect a bad publish") cannot be
  evaluated because there is no signal that a run happened at all.
- No `stale.yml` run has appeared in the last ~30 hours (expected daily),
  or the workflow shows `startup_failure`/`failure` on its most recent
  scheduled run — issues stop receiving the `stale` label/auto-close
  treatment repo-wide with no automated signal.

## Detection

An auto-filed `kind/bug` issue titled `Workflow failure: <name>` (see
"Prevention" above) is the primary signal and normally arrives before any
manual check below is needed. Use the manual history check as a fallback —
to corroborate an auto-filed issue, to catch a failure in
`mission-safety-scan.yml` (not covered by the automated alert), or to
triage a firing of the `alert-canary.yml` liveness check (which now
watches the unlikely case of the alerting workflow itself failing
silently):

Manually check each workflow's recent run history (requires repo read
access, run from a checkout or via `gh`):

```bash
for wf in build-index.yml validate-schema.yml cncf-mission-gen.yml \
          cncf-install-gen.yml scan-missions.yml platform-install-gen.yml fuzz.yml \
          codeql.yml scorecard.yml stale.yml mission-freshness-audit.yml \
          startup-failure-patrol.yml alert-canary.yml mission-safety-scan.yml; do
  echo "== $wf =="
  gh run list --repo kubestellar/console-kb --workflow "$wf" --limit 3 \
    --json status,conclusion,createdAt,url
done
```

Treat any `conclusion` of `failure`, `cancelled`, or `timed_out` on the
most recent scheduled run as a confirmed incident — as is a *missing* run
past its expected cadence (e.g. no `cncf-mission-gen.yml` run in the last
~30 hours, no `platform-install-gen.yml` run in the last ~8 hours, no
`codeql.yml` run in the last ~30 hours, no `fuzz.yml` run in the last
~30 hours, no `stale.yml` run in the last ~30 hours, no
`cncf-install-gen.yml` run in the last ~8 days, or no
`validate-schema.yml`/`scan-missions.yml`/`scorecard.yml` run in the last
~8 days, or no `mission-freshness-audit.yml` run in the last ~8 days,
or no `startup-failure-patrol.yml`/`alert-canary.yml` run in the last
~30 hours),
which indicates the schedule trigger itself stopped firing. A
`startup_failure` conclusion (not just `failure`) is also a confirmed
incident — this is exactly how `stale.yml` failed previously (#3057).

## Immediate mitigation

1. Open the failed run's log (`url` field above) and identify the failing
   step (commonly `npm ci`, a script error, or a transient GitHub API
   rate-limit/auth failure).
2. Re-trigger the workflow manually once the underlying cause is understood
   or believed transient:
   ```bash
   gh workflow run <workflow-file> --repo kubestellar/console-kb
   ```
3. If the failure is `build-index.yml`, cross-check `fixes/index.json` is
   not left stale relative to `fixes/**`/`runbooks/**` using the detection
   steps in
   [`incident-response-index-publish-failure.md`](./incident-response-index-publish-failure.md).
4. If the failure is `cncf-mission-gen.yml`'s `collect` job specifically,
   also check `search-state.json` for corruption per
   [`incident-response-search-state-corruption.md`](./incident-response-search-state-corruption.md).

## Root-cause follow-up

1. Fix the underlying failure (dependency bump, script bug, expired
   credential, upstream API change) through a normal reviewed pull
   request.
2. Re-run the detection commands above to confirm the workflow now
   completes successfully on its normal schedule.
3. File a postmortem using
   [`runbooks/POSTMORTEM_TEMPLATE.md`](./POSTMORTEM_TEMPLATE.md) if the
   silent failure persisted long enough to cause user-facing staleness. See
   [`postmortem-2026-08-stale-workflow-startup-failure.md`](./postmortem-2026-08-stale-workflow-startup-failure.md)
   for a worked example — a `stale.yml`/`add-help-wanted.yml`
   `startup_failure` from an invalid `secrets:` block that went undetected
   for 3 consecutive nightly runs before being filed as #3057.

## Prevention (fixed for every workflow in the table above; one workflow outside it remains tracked separately)

An `if: failure()`-equivalent alert (`workflow_run` completion watching for
`conclusion == 'failure'`) now exists for all eleven scheduled/publish
workflows in the table above — see "Fixed" in the Scope section. The one
workflow in this repo that still has no automated alert, `mission-safety-scan.yml`,
is not in that table at all — it runs `on: pull_request` only, with no
schedule or push trigger, and gating it on plain `conclusion == 'failure'`
would incorrectly alert on every routine content rejection. That gap is
tracked as `[operations]`/`[telemetry]` issue
[#3774](https://github.com/kubestellar/console-kb/issues/3774) (closed
by its docs-only companion, so the spec's durable home is "Prevention
(specs tracked, not implemented)" below, spec 4; refreshed by
[#4070](https://github.com/kubestellar/console-kb/issues/4070) after the
2026-12-04 verification showed the arm it originally specified can
never fire — GitHub never dispatches a `workflow_run`-triggered run for
a source run that failed at startup, the same dead-arm evidence
`#3972`'s arm recorded — so the spec now marks that half superseded by
the patrol, spec 1, and keeps only the watch-list addition as live).
The startup failures of this one PR-only gate remain manually detected
via the Detection section below until the patrol's scope is widened or
an acceptance is recorded.

One further class sits outside that alert's reach:

- The `pull_request_target` burst class documented in the section above
  ("Incident class: correlated `startup_failure` bursts across all four
  `pull_request_target` workflows") **was uncovered despite the
  `startup_failure` arm merged in #3972, until the patrol landed
  2026-12-07**. That change added the four
  `pull_request_target` workflow names to the `workflow_run` watch list
  and a `conclusion == 'startup_failure'` arm to the job gate, but the
  arm is unreachable in practice: GitHub never starts a
  `workflow_run`-triggered run for a source run that failed at startup,
  so the watching workflow's `if:` gate is never evaluated against a
  `startup_failure` payload. Verified 2026-12-04: between the #3972
  merge (~07:40Z) and ~11:05Z, 22 `startup_failure` completions of the
  four watched workflows occurred, the alert workflow created 81 runs
  in that window (every one `skipped`, each traceable to a
  non-`startup_failure` completion 0-30s earlier), and zero
  `Workflow failure:` issues were filed. Green watched completions
  produced alert runs within 30s about 72% of the time;
  `startup_failure` completions effectively never did (1/26, that one
  explained by a same-moment green completion). The working detector is
  the scheduled patrol that queries the Actions API, specified as
  [#3980](https://github.com/kubestellar/console-kb/issues/3980) and
  landed as `.github/workflows/startup-failure-patrol.yml` (Prevention
  spec 1 below, applied 2026-12-07 by a workflows-capable lane): it
  calls the tested `list-runs`/`patrol-body` modes of
  `scripts/startup-failure-patrol.mjs` daily on a 26-hour lookback and
  files or comments on one deduplicated
  `Workflow failure: pull_request_target startup_failure burst` issue,
  so this class now has a detector the alert can never provide.
- The alerting workflow's own silent failure. It is itself a workflow
  with no meta-alert; if it ever stops running, every protection above
  disappears quietly. **Both halves of the liveness canary for this
  mode have landed**: `scripts/workflow-failure-notify.mjs` gained the
  `canary-run-count` and `canary-body` modes (pure helpers in
  `scripts/lib/alert-canary.mjs`, pinned by
  `scripts/__tests__/alert-canary.test.mjs` and
  `scripts/__tests__/workflow-failure-notify-canary-cli.test.mjs`), and
  `.github/workflows/alert-canary.yml` (Prevention spec 5 below,
  applied 2026-12-07 by a workflows-capable lane) runs them daily: zero
  runs of the alert workflow in its 24-hour window files (or comments
  on) a `Workflow failure: Open Issue on Scheduled Workflow Failure`
  issue and reds the canary job, so a never-runs alert now has a
  detector. The manual history check in this runbook's Detection
  section remains the fallback for triaging a firing.

## Prevention (specs tracked, not implemented by this runbook)

Several detection gaps above have fully specified fixes that live under
`.github/workflows/**`. Each was originally filed in an issue whose
docs-only companion PR closed it, which orphaned the spec inside a
closed issue; this section is the durable in-repo home for those
specs, so a workflows-capable lane (label `hive/workflows-lane`) or a
maintainer can apply them mechanically without archaeology. Each spec
names its origin issue for the full rationale and evidence.

### Spec 1: hourly Actions-API `startup_failure` patrol (from #3980)

**Landed 2026-12-07** (the workflow-file half of #4048's split, applied
by a workflows-capable lane): `.github/workflows/startup-failure-patrol.yml`
exists and wires the tested `list-runs`/`patrol-body` modes of
`scripts/startup-failure-patrol.mjs` exactly as the spec's shape
prescribes - the one deliberate deviation is the cadence: daily at
08:13 UTC on the script's 26-hour lookback rather than hourly, matching
the sibling repos' landed patrols (kubestellar/homebrew-tap,
kubestellar/console-marketplace, kubestellar/kubestellar-mcp) instead
of this spec's earlier hourly proposal; a 26-hour window on a daily
cadence still never misses a burst that straddles two patrol runs. The
prose and YAML that follow describe the pre-landing spec and are kept
as the record of what this spec closed and why the patrol is shaped
the way it is.

**Feedback loop into the alert, verified 2026-12-07**: the alert
workflow's watch list (`scheduled-workflow-failure-issue.yml`, added to
by #4068 in the same landing) now names "Startup Failure Patrol" and
"Alert Workflow Canary", but its job gate is
`(failure AND (schedule OR name == 'Build Mission Index' OR (push AND
Fuzzing/Scripts Tests))) OR startup_failure`. Patrol and canary runs
are `schedule`/`workflow_dispatch`-event runs whose conclusions are
`success` or `failure`, so a healthy patrol never trips the gate (the
gate skips `success`) and a `failure` of either pages through the
`failure AND schedule` arm - the wiring is correct. Recording this
here because a patrol that never trips the alert is not evidence of
non-coverage: the only signals the alert can carry for these two
workflows are their own `failure` conclusions, and a patrol that
finds nothing (clean window) or finds bursts (its job) both exit 0.
A dead patrol is caught by the alert canary's
`Check startup-failure patrol ran in last 24h` step (spec 10 below,
landed from #4135): the canary job now also counts the PATROL's own
runs through the tested `patrol-canary-run-count` mode and alarms on
a zero-run window, so a patrol that silently stops being scheduled
files the same `Workflow failure: Startup Failure Patrol` tracker a
failing patrol run already files (previously only the manual history
check below detected it - the same liveness hole the canary closed
for the alert itself, one workflow short).

Before the patrol landed, the only reliable detection surface for
`startup_failure` was querying
the Actions API on a schedule. Add `.github/workflows/startup-failure-patrol.yml`:

```yaml
name: Startup Failure Patrol

# The scheduled-workflow-failure-issue.yml alert cannot see startup_failure
# runs: GitHub does not start a workflow_run-triggered run for a source run
# that failed at startup, so its startup_failure arm (added in #3972,
# verified unreachable 2026-12-04) never fires. This patrol queries the
# Actions API directly, where startup_failure conclusions ARE visible.

on:
  schedule:
    - cron: '23 * * * *'  # hourly; bursts last minutes, an hour of lag is fine
  workflow_dispatch: {}

permissions: read-all

jobs:
  patrol:
    permissions:
      contents: read
      issues: write
    runs-on: ubuntu-latest
    timeout-minutes: 5
    steps:
      - name: Checkout
        uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
      - name: Setup Node.js
        uses: actions/setup-node@949feb2413d6458794dcd2491c4babbbce0c15c1 # v7.1.0
        with:
          node-version: '22'
      - name: Install scripts dependencies
        working-directory: scripts
        run: npm ci
      - name: Detect startup_failure runs in the last 2 hours
        id: detect
        env:
          GH_TOKEN: ${{ secrets.GITHUB_TOKEN }}
          REPOSITORY: ${{ github.repository }}
        run: |
          SINCE=$(date -u -d '2 hours ago' +%Y-%m-%dT%H:%M:%SZ)
          FOUND=$(gh run list --repo "$REPOSITORY" --limit 100 \
            --json conclusion,createdAt,workflowName,databaseId,headBranch \
            --jq --arg since "$SINCE" '
            [.[] | select(.conclusion == "startup_failure" and .createdAt >= $since)] | length')
          echo "count=${FOUND}" >> "$GITHUB_OUTPUT"
          gh run list --repo "$REPOSITORY" --limit 100 \
            --json conclusion,createdAt,workflowName,databaseId,headBranch \
            --jq --arg since "$SINCE" '
            [.[] | select(.conclusion == "startup_failure" and .createdAt >= $since)] | .[] |
            "\(.workflowName) run \(.databaseId) on \(.headBranch) at \(.createdAt)"' \
            > startup-failures.txt || true
          cat startup-failures.txt
      - name: Check for existing open tracking issue
        if: steps.detect.outputs.count != '0'
        id: check
        env:
          GH_TOKEN: ${{ secrets.GITHUB_TOKEN }}
          REPOSITORY: ${{ github.repository }}
        run: |
          EXISTING=$(gh issue list --repo "$REPOSITORY" --state open \
            --label workflow-failure \
            --search 'in:title "startup_failure burst detected"' \
            --json number --jq 'length')
          echo "exists=$([[ -n "$EXISTING" && "$EXISTING" != "0" ]] && echo true || echo false)" >> "$GITHUB_OUTPUT"
      - name: Open or comment on the tracking issue
        if: steps.detect.outputs.count != '0' && steps.check.outputs.exists == 'false'
        env:
          GH_TOKEN: ${{ secrets.GITHUB_TOKEN }}
          REPOSITORY: ${{ github.repository }}
        run: |
          gh label create "workflow-failure" --repo "$REPOSITORY" \
            --description "Automated: scheduled workflow failed" \
            --color "d93f0b" 2>/dev/null || true
          {
            echo "## startup_failure burst detected"
            echo
            echo "The hourly Startup Failure Patrol found \`startup_failure\` runs in the last 2 hours:"
            echo
            echo '```'
            cat startup-failures.txt
            echo '```'
            echo
            echo "Triage per the runbook's \"Incident class: correlated \`startup_failure\` bursts\" section:"
            echo "https://github.com/kubestellar/console-kb/blob/master/runbooks/incident-response-scheduled-workflow-failure.md"
            echo
            echo "Do not close until the affected workflows run clean. Auto-filed issues keep the"
            echo "\`lifecycle/frozen\` label convention; a human should add it if stale.yml is a concern."
          } > issue-body.md
          gh issue create --repo "$REPOSITORY" \
            --title "startup_failure burst detected (hourly patrol)" \
            --label workflow-failure --label kind/bug \
            --body-file issue-body.md
      - name: Comment on the existing tracking issue
        if: steps.detect.outputs.count != '0' && steps.check.outputs.exists == 'true'
        env:
          GH_TOKEN: ${{ secrets.GITHUB_TOKEN }}
          REPOSITORY: ${{ github.repository }}
        run: |
          NUMBER=$(gh issue list --repo "$REPOSITORY" --state open \
            --label workflow-failure \
            --search 'in:title "startup_failure burst detected"' \
            --json number --jq '.[0].number')
          {
            echo "**Still failing** - patrol found \`startup_failure\` runs in the last 2 hours:"
            echo
            echo '```'
            cat startup-failures.txt
            echo '```'
          } > comment-body.md
          gh issue comment "$NUMBER" --repo "$REPOSITORY" --body-file comment-body.md
```

Notes on the shape (from #3980's folded finding):

- The 2-hour lookback on an hourly cadence tolerates one missed patrol
  run (each burst is seen twice).
- Dedup is by issue title search, the same convention the existing
  alert uses.
- `lifecycle/frozen` should be applied to auto-filed issues so
  `stale.yml` cannot auto-close them mid-burst; add
  `--label lifecycle/frozen` to the create, after ensuring the label
  exists, if exact parity with the existing alert is preferred.
- After this lands, update this runbook's "not covered" claims and
  `scripts/__tests__/pr-target-startup-failure-doc-drift.test.mjs` in
  the same change (the test's header says exactly this).
- Optional cleanup in the same change: the now-proven-dead
  `startup_failure` arm and the four `pull_request_target` names on
  the watch list of `scheduled-workflow-failure-issue.yml` can be
  removed (nothing can fire them), or left with a comment pointing at
  this section.

### Spec 2: `Fuzzing`/`Scripts Tests` push-failure watch (from #3980, extended by #4001)

**Landed 2026-12-05** (the workflow-file half of #4030, applied by a
workflows-capable lane): `scheduled-workflow-failure-issue.yml` now names
`Scripts Tests` in its watch list and its failure arm carries the
event-scoped push arm below, verbatim. The prose that follows describes
the pre-landing gap and is kept as the record of what this spec closed
and why the arm is shaped the way it is; the applier notes remain the
triage guidance for a firing.

Before the arm landed, `Fuzzing` and `Scripts Tests` failures on
`master` push runs raised no
`workflow-failure` issue: `Scripts Tests` was missing from the alert's
watch list entirely, and the gate fired only on
`event == 'schedule'` or the name-based `Build Mission Index` case, while
both workflows run `on: push` to `master` with no `paths:` filter. The
original #3980 finding observed this for `Scripts Tests` during the
2026-12-04 morning red window; the 2026-12-04 19:38Z instance (Fuzzing
run 47410367160 and Scripts Tests run 47410367167 on merge `9005acb`,
both failing the orphan-index invariant, both silent) plus the
incident-class section above confirm it for `Fuzzing` too, with
seventeen verified silent push failures since 2026-11-08 across three
causes (eleven cause-A race runs through 2026-12-04, then the four
cause-B coverage-threshold runs of 2026-12-05, which are NOT
self-limited to the race class: the coverage-threshold cause recurs
whenever a merge lowers the aggregate ratio below the floor, and the
2026-12-05 instance reached `master` precisely because the alert could
not see it; plus the two cause-C ledger-drift runs at 2026-12-05T00:42Z,
which likewise recur whenever a merge moves a ledgered exec site that the
merging branch's checks predated). Two edits in
`.github/workflows/scheduled-workflow-failure-issue.yml`:

Edit 1 - add `Scripts Tests` to the watch list (after `"Fuzzing"`;
`Fuzzing` is already listed):

```yaml
      - "Fuzzing"
      - "Scripts Tests"
      - "Build Mission Index"
```

Edit 2 - extend the job gate so push-triggered failures of the two test
workflows on master also fire, without changing what fires on
`pull_request` (routine PR-rejection noise stays excluded; the original
#3980 text used a bare `name == 'Scripts Tests'` arm and flagged the
pull_request noise as an open consideration - the event-scoped shape
below resolves it, and adds `Fuzzing`'s push arm alongside):

```yaml
    if: >-
      (github.event.workflow_run.conclusion == 'failure' &&
       (github.event.workflow_run.event == 'schedule' ||
        github.event.workflow_run.name == 'Build Mission Index' ||
        (github.event.workflow_run.event == 'push' &&
         (github.event.workflow_run.name == 'Fuzzing' ||
          github.event.workflow_run.name == 'Scripts Tests')))) ||
      github.event.workflow_run.conclusion == 'startup_failure'
```

Considerations for the applier:

- The dominant historical noise source for this arm is the merge-race
  red flash documented in the incident-class section above (cause A), and
  that false-red is fixed by `runbook-catalog-invariants.test.mjs`'s race
  discriminator (see the incident section's "Fixed" paragraph). With
  that fix in, a push `Fuzzing`/`Scripts Tests` failure means a real
  suite regression, so alerting on it is the point. If this spec is
  applied BEFORE the invariants fix, expect one issue (or one commented
  issue, via the dedup-by-open-issue check) per mission merge.
- Cause B (the 2026-12-05 coverage-threshold instances) is not noise and
  is not fixed by the race discriminator: those failures are the gate
  correctly detecting a coverage regression that reached master only
  because nothing alerted. When this arm fires on a cause-B run, the
  follow-up is coverage restoration or threshold re-baselining, per the
  incident-class section's mitigation steps.
- `workflow-failure-notify.mjs`'s dedup keys on
  `Workflow failure: <name>`, so a persistent red state comments on one
  issue rather than filing one per run, same as the schedule arm today.

### Spec 3: `search-state.json` push-retry exhaustion guard (from #3785)

`cncf-mission-gen.yml`'s "Commit search state" step retries the push
up to 3 times but never checks whether any attempt succeeded: on
exhaustion the loop ends with exit 0 and the run reports success, so
the alert never fires and the next run re-scans against stale dedup
state. Replace the retry-loop body (inside the "Commit search state"
step) with:

```bash
            # Retry loop handles concurrent push conflicts from parallel batch runs
            PUSHED=false
            MAX_RETRIES=3
            for attempt in $(seq 1 $MAX_RETRIES); do
              git fetch origin master
              git rebase origin/master || {
                echo "Rebase failed on attempt $attempt, aborting and retrying..."
                git rebase --abort || true
                sleep 2
                continue
              }
              git stash pop || true
              git add search-state.json
              git diff --cached --quiet && { echo "No changes after rebase"; PUSHED=true; break; }
              git commit -s -m "🌱 Update CNCF mission search state ($(date +%Y-%m-%d))" || true
              if git push origin master; then
                echo "Search state pushed (attempt $attempt)"
                PUSHED=true
                break
              fi
              echo "Push failed (attempt $attempt/$MAX_RETRIES), retrying..."
              # Undo the commit so next iteration can retry after fetching
              git reset --soft HEAD~1 2>/dev/null || true
              git stash
              sleep 2
            done
            if [ "$PUSHED" != "true" ]; then
              echo "::error::search-state.json push exhausted $MAX_RETRIES retries without landing on master - failing the job so the existing scheduled-workflow failure alert fires instead of reporting a silent success"
              echo "⚠️ search-state.json push failed after $MAX_RETRIES retries; dedup state on master is now stale" >> "$GITHUB_STEP_SUMMARY"
              exit 1
            fi
          fi
```

The `PUSHED` flag is set `true` on the two success paths ("no changes
after rebase" and "push succeeded"); exhaustion fails the step with an
`::error::` annotation and a step-summary warning, letting the
existing alert do its job.

### Spec 4: `mission-safety-scan.yml` `startup_failure` arm (from #3774)

**The arm half of this spec is superseded by spec 1 (the patrol,
landed 2026-12-07) and must not be applied.** The spec was written
before the 2026-12-04 verification
(#3980's window, against #3972's identical arm) that GitHub never
dispatches a `workflow_run`-triggered run for a source run that failed
at startup: the arm's condition below is never evaluated against a
`startup_failure` payload, so adding it lands dead logic while reading
as coverage. #3972's arm — merged, verified 2026-12-04 producing 81
alert runs, all skipped, against 22 `startup_failure` completions and
zero issues — is still present in the live gate as inert text (its
removal is noted in the caveat below). The working `startup_failure`
detector is the patrol (spec 1, landed 2026-12-07), which queries the
Actions API where the conclusion is visible. The spec is kept as the
record of the gap and of why this gate cannot be covered the way the
scheduled fleet is.

The gap itself is unchanged and real: `mission-safety-scan.yml` runs
`on: pull_request` only, so neither the `event == 'schedule'` arm nor
the `build-index.yml`-style name special case covers it, and gating it
on plain `conclusion == 'failure'` would wrongly alert on every routine
content rejection (its three `failure` runs in the last 100 — 47266287714,
47266712621, 47267217533, all 2026-12-04 — are genuine scan rejections
of bad mission content, each "Install mission has no actual install
commands" or a curl-to-shell warning, the expected and frequent shape).
The correct discriminator for this gate is GitHub's distinct
`conclusion == 'startup_failure'` value — but no `workflow_run`-triggered
arm can see it (the verification above), and the landed patrol scopes to
`pull_request_target` runs only (`PATROL_EVENT` in
`scripts/lib/startup-failure-patrol.mjs` is `'pull_request_target'`;
widening it to include `pull_request` events would pull every
`startup_failure` of every PR gate into the burst tracker and needs its
own scope decision plus a workflows-capable lane for the workflow half).
`mission-safety-scan.yml` startup failures therefore remain
manually detected via this runbook's Detection section (the fallback
history-check loop includes it) until the owner either extends the
patrol's scope or records an acceptance of the manual detection for
this one PR-only gate.

What is still live from the original spec is its watch-list addition:
`"Mission Safety Scan"` on `scheduled-workflow-failure-issue.yml`'s
`on.workflow_run.workflows` list is harmless and forward-compatible
(it does not affect the `failure` arms' scoping; a plain `failure` of
this workflow stays excluded by the gate's event/name arms). The block
below is the **current** live list plus that entry — splicing it must
not drop the six entries added since the spec was written (`Scripts
Tests`, `Mission Freshness Audit`, `Startup Failure Patrol`, `Alert
Workflow Canary`, and the four `pull_request_target` names from #3972's
arm; `scheduled-fleet-inventory-drift.test.mjs` fails the build if any
scheduled workflow leaves the list):

```yaml
    workflows:
      - "CodeQL Security Analysis"
      - "OpenSSF Scorecard"
      - "Stale Issues"
      - "Generate CNCF Install Missions"
      - "Generate CNCF Missions"
      - "Generate Platform Install Missions"
      - "Scan Mission Files"
      - "Validate Mission Schema"
      - "Fuzzing"
      - "Scripts Tests"
      - "Build Mission Index"
      - "Mission Freshness Audit"
      - "Startup Failure Patrol"
      - "Alert Workflow Canary"
      - "PR Verifier"
      - "Greetings"
      - "AI Fix with Copilot"
      - "Copilot PR Automation"
      - "Mission Safety Scan"
```

The original edit-2 arm text, kept as the record of what was proposed
and why it is dead (do not apply; see the supersession note above):

```yaml
    if: >-
      (github.event.workflow_run.conclusion == 'failure' &&
       (github.event.workflow_run.event == 'schedule' ||
        github.event.workflow_run.name == 'Build Mission Index')) ||
      (github.event.workflow_run.name == 'Mission Safety Scan' &&
       github.event.workflow_run.conclusion == 'startup_failure')
```

No other changes needed for the watch-list addition: the existing
`workflow-failure-notify.mjs` comment/issue rendering, dedup-by-open-issue
check, and `workflow-failure,kind/bug,lifecycle/frozen` labeling all
work unchanged.

**Caveat for the applier:** spec 1 supersedes every `startup_failure`
arm in this section — GitHub never dispatches a `workflow_run` run for
a `startup_failure` source (verified 2026-12-04, #3980), so those arms
are dead logic the same way #3972's was. Apply the patrol (spec 1) as
the primary detector; treat any arm addition here as harmless but
inert unless GitHub's behavior changes, and prefer the name/watch-list
additions (which do work for `failure` conclusions) over arm text.
Spec 4 states its own supersession above; #3972's arm remains in the
live gate as inert text (removing it needs a workflows-capable lane;
when one next edits the gate, drop it in the same change).

### Spec 5: daily liveness canary for the alert workflow itself (from the "alerting workflow's own silent failure" bullet)

**Landed 2026-12-07** (the workflow-file half of the tested script half
#4048's siblings landed, applied by a workflows-capable lane):
`.github/workflows/alert-canary.yml` exists and follows the shape below
verbatim - daily 06:30 UTC, `canary-run-count` window guard, dedup by
the alert's own title shape, `canary-body` for the alarm text, exit 1
when the alert looks dead. The prose and YAML that follow describe the
pre-landing spec and are kept as the record of what this spec closed.

Before the canary landed, the alert workflow
(`scheduled-workflow-failure-issue.yml`, "Open Issue
on Scheduled Workflow Failure") was the only automated detector for a
job-level `failure` of every workflow in the Scope table above, with its
own never-runs mode invisible to every layer this repository had: a
`workflow_run`-triggered arm only fires when a source run completes, so
zero source runs means zero signal, forever. Both sibling repositories
already run this canary (kubestellar/homebrew-tap
`.github/workflows/alert-canary.yml`, kubestellar/kubestellar-mcp
`.github/workflows/alert-canary.yml`); the shape below is this
repository's port of it, on the tested modes that have already landed
in `scripts/workflow-failure-notify.mjs` (`canary-run-count`,
`canary-body`; pure helpers in `scripts/lib/alert-canary.mjs`).

Add `.github/workflows/alert-canary.yml`:

```yaml
# Canary for scheduled-workflow-failure-issue.yml. That workflow cannot
# safely watch itself (self-listing in workflow_run.workflows
# re-triggers on every completion, including its own skipped runs), so
# this independently scheduled workflow checks it has run at all
# recently. The alert triggers on every workflow_run completion, and
# its runs are overwhelmingly `skipped` (the if: gate rejects the vast
# majority of source completions), so ANY run in the window - whatever
# its conclusion - proves the trigger is alive; zero means it stopped
# firing (disabled, broken trigger list, watch-list/`name:` mismatch).
name: Alert Workflow Canary

on:
  schedule:
    - cron: '30 6 * * *'
  workflow_dispatch:

permissions: read-all  # default read; writes scoped to job below

jobs:
  canary:
    permissions:
      actions: read   # needed: list the alert workflow's runs
      issues: write   # needed: comment on / open the liveness issue
      contents: read  # needed: checkout for the notify script
    runs-on: ubuntu-latest
    timeout-minutes: 5
    steps:
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1

      - name: Check alert workflow ran in last 24h
        env:
          GH_TOKEN: ${{ secrets.GITHUB_TOKEN }}
          REPOSITORY: ${{ github.repository }}
        # Count query delegated to the regression-tested canary-run-count
        # mode of scripts/workflow-failure-notify.mjs
        # (scripts/__tests__/workflow-failure-notify-canary-cli.test.mjs):
        # queries `gh run list` scoped to scheduled-workflow-failure-issue.yml
        # with a server-side length projection, prints one run_count=<N>
        # line, and exits 1 on a failed query - so a dead query reds this
        # job instead of leaving COUNT empty for the `-gt 0` guard below
        # (the empty-string false-alarm path an inline query would take).
        run: |
          COUNT=$(node scripts/workflow-failure-notify.mjs canary-run-count)
          COUNT=${COUNT#run_count=}
          echo "Alert workflow runs in the last 24h: $COUNT"
          if [ "$COUNT" -gt 0 ]; then
            exit 0
          fi

          # Dedup + body rendering: the same check-existing-issue shape the
          # alert workflow itself uses (gh issue list --state open --label
          # workflow-failure --search in:title), then the tested canary-body
          # mode for the alarm text.
          WORKFLOW_NAME="Open Issue on Scheduled Workflow Failure"
          TITLE="Workflow failure: $WORKFLOW_NAME"
          export WORKFLOW_NAME
          EXISTING=$(gh issue list --repo "$REPOSITORY" --state open \
            --label workflow-failure \
            --search "in:title \"$TITLE\"" \
            --json number,title \
            --jq "[.[] | select(.title == \"$TITLE\")] | .[0].number // empty")
          BODY=$(node scripts/workflow-failure-notify.mjs canary-body)
          if [ -n "$EXISTING" ]; then
            gh issue comment "$EXISTING" --repo "$REPOSITORY" --body "$BODY"
          else
            gh label create workflow-failure --repo "$REPOSITORY" \
              --description "Automated: scheduled workflow failed" \
              --color d93f0b 2>/dev/null || true
            gh issue create --repo "$REPOSITORY" --title "$TITLE" \
              --label "workflow-failure,kind/bug,lifecycle/frozen" --body "$BODY"
          fi
          exit 1
```

Notes for the applier:

- The dedup title `Workflow failure: Open Issue on Scheduled Workflow
  Failure` reuses the alert's own `Workflow failure: <name>` shape so
  the liveness issue dedups against any existing tracker for the alert
  workflow by the same title search the alert uses.
- `GITHUB_SERVER_URL` and `GITHUB_RUN_ID` are default runner env vars;
  `canary-body` reads them for the canary run link, so the step needs
  only `REPOSITORY` set explicitly.
- The count step's `gh run list` runs authenticated as the workflow's
  own `GH_TOKEN`; the tested mode passes that binary through the `GH`
  env override in tests and defaults to `gh` here.
- The cron `30 6 * * *` is offset from the 06:00 UTC batch
  (cncf-mission-gen, platform-install-gen, fuzz, codeql 05:30) so the
  canary does not contend with the same-window runners; it also lands
  after `stale.yml`'s midnight sweep.
- **The patrol-liveness half this note deferred is now fully landed**
  ([#4135](https://github.com/kubestellar/console-kb/issues/4135),
  the port of kubestellar/homebrew-tap's #837 shape): the note below
  said "keep it out of this spec until the patrol exists here", the
  patrol landed 2026-12-07, and both the tested modes a
  patrol-liveness step calls and the step itself
  (alert-canary.yml's `Check startup-failure patrol ran in last 24h`,
  spec 10 below) are landed -
  `patrol-canary-run-count` / `patrol-canary-body` of
  `scripts/workflow-failure-notify.mjs`, pure helpers in
  `scripts/lib/patrol-canary.mjs`, pinned by
  `scripts/__tests__/patrol-canary.test.mjs` and
  `scripts/__tests__/workflow-failure-notify-patrol-canary-cli.test.mjs`.
  The count query scopes to the patrol's own runs endpoint
  (`repos/<repo>/actions/workflows/startup-failure-patrol.yml/runs`)
  with the window stated server-side and `.total_count` as the count,
  so a window holding more runs than any client page still counts
  exactly; a failed query exits 1 with no count line (a dead query
  must never read as a clean window); and `PATROL_FILE` - which must
  equal the lib-pinned watched workflow, not `ALERT_FILE` - is the
  required variable, so a step that sets the alert's variable or any
  renamed file fails loudly instead of silently counting the wrong
  workflow's runs (the exact one-workflow-short hole #4135 filed).
- After this lands, update the "alerting workflow's own silent failure"
  bullet above (the tested-half note) and the corresponding
  `docs/slo.md` paragraph in the same change: both must flip from
  "manual history check is the only detector" to naming the canary.

### Spec 6: `mission-freshness-audit.yml` tier-growth issue-filing step (from #3975 step 3, via #4063)

Not yet landed. The tested script half exists on `master`:
`scripts/mission-freshness-audit.mjs`'s `tier-body` mode
(`scripts/__tests__/mission-freshness-audit-tier-body.test.mjs`), which
renders the per-tier tracking issue/comment body from the JSON report
the audit workflow already writes (`--report-out /tmp/freshness.json`,
uploaded as the `mission-freshness-report` artifact). No executed line
of any workflow invokes the mode yet, so the audit's findings reach
only the run's step summary and that artifact - places nothing is
paged on. This spec is the durable in-repo home for the filing-step
YAML: it was first carried inside issue #4063, which was closed one
second after its script-half PR #4064 merged (the #4065
closing-keyword drift class), and a closed issue is not a durable home
for a spec. This section moves the spec beside the runbook's other
specs so a workflows-capable lane can apply it mechanically without
archaeology, the same recovery #4067 performed for specs 1 and 5 after
#4065 documented the drift.

Add one step to `.github/workflows/mission-freshness-audit.yml`, after
the `Write freshness audit summary` step, and grant the job the
permissions the step needs (`issues: write` alongside the job's
existing `contents: read`; the file-level `permissions:` stays
`contents: read`):

```yaml
      - name: File or comment the tier-growth issue
        if: always() && steps.audit.outcome == 'success'
        env:
          GH_TOKEN: ${{ secrets.GITHUB_TOKEN }}
          REPOSITORY: ${{ github.repository }}
          AUDIT_RUN_URL: ${{ github.server_url }}/${{ github.repository }}/actions/runs/${{ github.run_id }}
        run: |
          if [ ! -f /tmp/freshness.json ]; then
            echo "no report artifact; skipping"
            exit 0
          fi
          node scripts/mission-freshness-audit.mjs tier-body \
            --report /tmp/freshness.json > tier-body.md
          TITLE="Catalog freshness: broken=$(jq -r '.counts.broken' /tmp/freshness.json) stale-chart=$(jq -r '.counts["stale-chart"]' /tmp/freshness.json) unknown=$(jq -r '.counts.unknown' /tmp/freshness.json)"
          EXISTING=$(gh issue list --repo "$REPOSITORY" --state open \
            --search 'in:title "Catalog freshness:"' --json number,title \
            | jq -r '.[] | select(.title | startswith("Catalog freshness:")) | .number' | head -n1)
          if [ -n "$EXISTING" ]; then
            gh issue comment "$EXISTING" --repo "$REPOSITORY" --body-file tier-body.md
          else
            gh issue create --repo "$REPOSITORY" \
              --title "$TITLE" \
              --label "kind/bug,lifecycle/frozen" \
              --body-file tier-body.md
          fi
```

Notes for the applier:

- The step needs `steps.audit.outcome` to be readable, so the
  `Run freshness audit` step must carry `id: audit`; it has none today.
  The `if: always() &&` prefix keeps the step running even when a
  later step (artifact upload, summary render) is skipped or fails,
  while the `outcome == 'success'` guard prevents filing from a report
  the audit never finished writing.
- The `Run freshness audit` step sets `GITHUB_TOKEN` for the script's
  authenticated `releases/latest` fallback, but not `REPOSITORY` or
  `AUDIT_RUN_URL`; the filing step carries its own env block because
  `tier-body` requires `REPOSITORY` (exit 1 without it, by design).
- Dedup is by open-issue title prefix (`Catalog freshness:`), the same
  title-anchored dedup the alert workflow (spec 2's alert) and the
  patrol use, so weekly runs during growth comment one issue instead
  of filing one per week. Consider posting a clean-window body when a
  run reports all action tiers zero (the tap patrol's
  `clean-window-body` is the reference shape) so the tracker gets its
  all-clear instead of waiting forever.
- The `lifecycle/frozen` label keeps `stale.yml` from auto-closing an
  unresolved rot tracker (the tap learned this the hard way,
  homebrew-tap#838).
- `jq` is preinstalled on `ubuntu-latest`; the counts in the title
  come from the same report the body renders, so they cannot disagree.
- When this lands, the doc-drift suite added with the script half
  flips in the same change: its wiring assertions detect the
  `tier-body` invocation in any workflow file and require the
  not-yet-wired wording in `docs/slo.md` to be dropped in the same PR
  (`scripts/__tests__/mission-freshness-audit-tier-body-doc-drift.test.mjs`
  and the tier-body arm of
  `scripts/__tests__/workflow-half-tracker-drift.test.mjs` both carry
  the flip in tests).

### Spec 7: `scripts-tests.yml` pre-filled label-gate job (from #4055, via #4081)

Not yet landed. The tested script half exists on `master`:
`scripts/check-issue-labels.mjs` (PR #4056, issue #4055), the offline
pre-filled-label gate ported from kubestellar/console#25368, with its
allowlist (`.github/issue-labels-allowlist.txt`) and behavior suite
(`scripts/__tests__/check-issue-labels.test.mjs`, including the real-tree
arm that fails when any label site in the repository is unregistered).
No executed line of any workflow invokes the gate yet; the interim
enforcement is the real-tree arm running under `npm test` in the
`scripts-tests.yml` test job, the same interim the exec-sites ledger
used before its dedicated `exec-sites-ledger` job landed in that file.
This spec is the durable in-repo home for the job YAML: it was first
carried inside issue #4055, which was closed by its script-half PR
#4056 (the #4065 closing-keyword drift class - the gate was the fourth
split, landing one day before the convention that would have kept the
tracker open), and a closed issue is not a durable home for a spec.
This section is the recovery the convention demands, the same one
#4067 performed for specs 1 and 5 and the tier-body filing step's
spec 6. Tracked as #4081.

Add one job to `.github/workflows/scripts-tests.yml`, beside the
`exec-sites-ledger` job (the same file, the same trigger, the same
zero-permission shape). The gate is fully offline - a filesystem scan
plus a local `git remote get-url origin` read; no `GH_TOKEN`, no
network, no `npm ci` dependency (plain Node fs/exec) - so the job
needs nothing beyond the runtime pin:

```yaml
  issue-labels:
    name: scripts/ pre-filled label gate
    runs-on: ubuntu-latest
    timeout-minutes: 10
    steps:
      - name: Checkout repository
        uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
      - name: Setup Node.js
        uses: actions/setup-node@949feb2413d6458794dcd2491c4babbbce0c15c1 # v7.1.0
        with:
          node-version: '22'
      - name: Issue-label allowlist check (port of kubestellar/console#25368)
        working-directory: scripts
        run: node check-issue-labels.mjs --strict
```

Operational notes:

- The `Setup Node.js` step pins the runtime the way the
  `exec-sites-ledger` job does; the gate itself has no dependencies,
  so a future simplification that drops the step is safe as long as
  the invocation line stays byte-identical.
- `--strict` is load-bearing: it is the mode the exec-sites ledger's
  own job uses, and the one the behavior suite's failure classes
  assume (class L is hard only under `--strict`).
- When this lands, the spec-home drift suite added with this spec
  flips in the same change: its wiring assertion detects the
  `check-issue-labels.mjs` invocation in any workflow file and
  requires the not-yet-wired wording here to be replaced by the
  landed-note shape specs 1, 5, and 6 carry
  (`scripts/__tests__/issue-labels-spec-home-drift.test.mjs`).

### Spec 8: `startup-failure-patrol.yml` clean-window and patrol-summary steps (the patrol's two silent modes)

Not yet landed. The tested script half exists on `master`:
`scripts/startup-failure-patrol.mjs`'s `clean-window-body` and
`patrol-summary` modes (`scripts/lib/startup-failure-patrol.mjs`'s
`renderCleanWindowBody` / `patrolStatus` / `buildPatrolSummaryRecord`,
pinned by `scripts/__tests__/startup-failure-patrol.test.mjs` and the
doc-drift suite `scripts/__tests__/startup-failure-patrol-doc-drift.test.mjs`).
No executed line of any workflow invokes either mode yet, so the two
gaps the modes close remain live in the wired workflow:

1. **On a clean window the patrol goes silent.** Every post-list step
   of `startup-failure-patrol.yml` is gated on
   `steps.list.outputs.run_count != '0'`, so when the burst clears
   the run ends green having done nothing. The burst-tracking issue's
   close condition - "the burst clears **and** a patrol window
   reports a clean pass" - therefore has no detector for its second
   half: the tracker waits forever for an all-clear the patrol never
   delivers (see "Closing the loop" in the incident-class section
   above).
2. **The run's job log cannot say what the patrol found.** A clean
   window, a detected burst and a dead query all leave the same
   traces (a list step log line and the issue action, if any); no
   structured record names the patrol's outcome. The patrol is the
   only detector for its class, so its own outcome record is the one
   place a silently skipped or failing patrol would otherwise leave
   nothing grep-able behind.

This spec is the durable in-repo home for the two workflow steps
(#4065's convention: the exact YAML lives in the runbook, not only in
a PR body or a closed issue).

Two edits to `.github/workflows/startup-failure-patrol.yml`. First,
the clean-window resolution step, placed after the "Open new issue"
step (the last `run_count != '0'` step), reusing the same dedup search
the check step uses so a clean window finds the open tracker before
commenting:

```yaml
      - name: Comment clean window on open tracker
        if: steps.list.outputs.run_count == '0'
        env:
          GH_TOKEN: ${{ secrets.GITHUB_TOKEN }}
          REPOSITORY: ${{ github.repository }}
          PATROL_RUN_URL: ${{ github.server_url }}/${{ github.repository }}/actions/runs/${{ github.run_id }}
        run: |
          LABEL="workflow-failure"
          SEARCH_TITLE="Workflow failure: pull_request_target startup_failure burst"
          export SEARCH_TITLE
          EXISTING=$(gh issue list \
            --repo "$REPOSITORY" \
            --state open \
            --label "$LABEL" \
            --search "in:title \"${SEARCH_TITLE}\"" \
            --json number,title \
            --jq '.[] | select(.title == env.SEARCH_TITLE) | .number' \
          )
          if [ -n "$EXISTING" ]; then
            BODY_FILE="$GITHUB_WORKSPACE/clean-window-comment.md"
            node scripts/startup-failure-patrol.mjs clean-window-body > "$BODY_FILE"
            gh issue comment "$EXISTING" --repo "$REPOSITORY" --body-file "$BODY_FILE"
            rm -f "$BODY_FILE"
            echo "PATROL_ACTION=clean_window" >> "$GITHUB_ENV"
          else
            echo "No open burst tracker; nothing to resolve."
            echo "PATROL_ACTION=none" >> "$GITHUB_ENV"
          fi
```

Second, the outcome-record step, placed last in the job with
`if: always()` so it fires on every exit path. `PATROL_STATUS` keys
on the list step's *outcome*, not its count: the count output alone
cannot distinguish a clean window from a dead query, and keying on
the count is exactly how a failed query reads as clean.

```yaml
      - name: Write patrol outcome record
        if: always()
        env:
          REPOSITORY: ${{ github.repository }}
          PATROL_STATUS: ${{ steps.list.outcome == 'success' && (steps.list.outputs.run_count == '0' && 'pass' || 'burst') || 'query_error' }}
          RUN_COUNT: ${{ steps.list.outputs.run_count || 'unknown' }}
          PATROL_ACTION: ${{ env.PATROL_ACTION || 'unknown' }}
        run: node scripts/startup-failure-patrol.mjs patrol-summary
```

Notes for the applier:

- The `PATROL_STATUS` expression must not be simplified to read the
  count alone: `run_count` is empty (not `0`) when the list step
  failed, and the mode treats a missing count as `query_error` only
  because the step outcome says the query failed. The compound
  `steps.list.outcome == 'success' && (...) || 'query_error'` shape
  keeps both facts in one expression; `RUN_COUNT`'s `|| 'unknown'`
  fallback keeps the record honest when the output never landed.
- `PATROL_ACTION` is exported through `$GITHUB_ENV` by the earlier
  steps so the summary can name what the workflow actually did
  (`issue`, `comment`, `clean_window`, `none`); the existing burst
  steps that file or comment should add the same one-line export
  (`echo "PATROL_ACTION=issue" >> "$GITHUB_ENV"` in "Open new issue",
  `"PATROL_ACTION=comment"` in "Comment on existing issue") so the
  record carries the real action rather than the `unknown` default.
- The summary step exits 1 on `query_error` after emitting the
  record (the mode's own contract), so a dead query reds the job
  through this `if: always()` step even though the list step already
  red it - belt and braces, matching the canary's exit discipline.
- When this lands, the doc-drift suite added with the script half
  flips in the same change: its wiring assertions detect the
  `clean-window-body` and `patrol-summary` invocations in any
  workflow file and require the not-yet-wired wording in the
  "Closing the loop" paragraph above and in `docs/slo.md` to be
  dropped in the same PR
  (`scripts/__tests__/startup-failure-patrol-doc-drift.test.mjs`).

### Spec 9: `startup-failure-patrol.yml` close-audit step (from #4106)

**Landed**: the patrol workflow's "Audit closed burst trackers" step
runs the audit on every patrol run. The tested script half exists on
`master`: `scripts/check-burst-tracker-closes.mjs`'s live `--audit`
mode (pure helpers in `scripts/lib/burst-tracker-close-audit.mjs`,
pinned by `scripts/__tests__/burst-tracker-close-audit.test.mjs` and
`burst-tracker-close-audit-cli.test.mjs`). The step YAML below is the
wiring that landed, kept here as the record of what runs; the contract
it re-derives - a closed burst-tracking issue must carry the patrol's
clean-window all-clear comment - is now checked on every patrol run,
not only by hand.

Why the audit exists: the tracker-state contract this runbook carries
was violated ten times in this repository in under 58 hours while the
burst was verifiably live (#4106: four sweep closes on Dec 7, PR
#4096's relay-rewritten `Fixes` at 2026-12-08T14:07:18Z, PR
#4104's keywordless close at 20:21:38Z, and PR #4107's at 22:38:39Z -
both rode the `connected`
event the association sweep created over the PR's own `Refs`
citation; #4107 is the audit's own landing PR, and the by-hand run
after its reopen was the audit's first live violation verdict; the
sweep's own direct close at 23:48:13Z over stale PR claim
metadata, no merge involved; and a second silent direct sweep close
at 2026-12-09T00:06:43Z with no comment, no marker and no merge -
PR #4108 was still open then, and both the close and its 01:51:12Z
reopen left the timeline unexplained, the audit-blind shape that
only the window row could contradict; and a third silent direct
sweep close at 2026-12-09T17:03:22Z, over the owner's `hold` label,
after the owner's stated close condition was met but before the
patrol's clean-window all-clear could arrive - the one this audit's
own post-#4131 reopened-tracker read judged as its sixth violation
on the tracker, and the one the tenth-close paragraph above records
without a reopen). The
written Refs-not-Closes rule cannot observe a close
that arrives through no keyword at all; the audit classifies the
close, not the mechanism: whatever closed it, a close with no
all-clear on the timeline is reported as a contract violation with
the evidence.

One edit to `.github/workflows/startup-failure-patrol.yml`: a step
after the "Write patrol outcome record" step, so the audit observes
the tracker state on every patrol run (burst and clean window alike;
the close it audits may have landed hours before, between runs):

```yaml
      - name: Audit closed burst trackers
        # The close-event observer for the tracker-state contract
        # (#4106): whatever closed a burst-tracking issue - keyword,
        # association-sweep connection, or hand - the close is
        # compliant only when the issue's own timeline carries the
        # patrol's clean-window all-clear comment. Historical
        # violations are reported (exit 0, warn-level record); only a
        # failed query reds the job (a dead query must never read as
        # a clean audit).
        if: always() && steps.list.outcome == 'success'
        env:
          GH_TOKEN: ${{ secrets.GITHUB_TOKEN }}
          REPOSITORY: ${{ github.repository }}
        run: node scripts/check-burst-tracker-closes.mjs --audit "$REPOSITORY"
```

Notes for the applier:

- The `if: always() && steps.list.outcome == 'success'` gate keeps the
  audit running on every exit path the patrol itself can reach except
  a dead query (which already red the job through the summary step);
  the audit's own `query_error` exit 1 then reds the job through this
  step too, belt and braces.
- The step needs `actions: read` (already granted to the job for the
  list step) and nothing beyond it; the queries are the same read-only
  REST reads the patrol's dedup path uses (`gh issue list` there,
  `gh api repos/.../issues` here, paginated to the listing's end with
  a loud page cap), and every `gh api` call carries a server-side
  `--jq` projection (`map({number, title, closed_at, state})` on the
  listing, `map({body, created_at})` on the comments) - the #4049
  maxBuffer fix, load-bearing here: this repository's raw
  closed-issue page is 1,012,668 bytes for 100 items (measured
  2026-12-08), past `execFileSync`'s 1 MiB default, and the audit's
  first live run died with `spawnSync gh ENOBUFS` on page 1 until the
  projection landed. Verified live 2026-12-08: the audit walks this
  repository's 41-page listing to its short page in seconds and
  cross-validates against the tap's own closed trackers (#867, #890,
  #906 - three violations, the same verdicts the tap's Python audit
  returns).
- The audit's verdict lines and its
  `burst-tracker-close-audit-summary` structured record land in the
  job log and the step summary; the record is already registered in
  `render-ci-step-summary.mjs`'s KNOWN_EVENTS, so a tee'd log through
  that renderer posts the same table the CLI appends in-process.
- The landing carried the doc flip the spec's own note named: the
  `burst-tracker-close-audit-doc-drift` suite
  (`scripts/__tests__/burst-tracker-close-audit-doc-drift.test.mjs`)
  pins the wired state - the workflow step invoking the mode, the
  runbook no longer carrying the not-yet-wired wording - the same
  flip the spec 8 wiring made.

**2026-12-09 fix (#4131): the audit now judges reopened trackers
too.** The audit as landed walked only the closed-issue listing, so a
collateral-closed tracker that a lane reopens - the established
remediation for this class - returned to `state=open` and vanished
from the audit's read entirely, taking its past closes with it. The
live proof was the 2026-12-09 08:26Z patrol run: the wired audit step
reported `no closed ... issues found` with a `pass`/`trackers: 0`
record minutes after the same run's comment step posted run 130's
burst table on #4095 - the tracker whose five recorded collateral
closes (14:07:19Z, 20:21:38Z, 22:38:39Z, 23:48:13Z, 00:06:43Z) every
one ended in a reopen and zero carried a clean-window all-clear. A
green observer over the exact state it exists to judge is the worst
reading an audit can produce. The fix, all in the pushable script
half (the workflow step needs no change; it flows through on the
next patrol run): `buildIssuesPath` gained a state parameter so the
walk covers the open listing beside the closed one (deduped by
number); each tracker's close-event history is read from
`repos/{repo}/issues/{n}/events` (paged, with the same
loud-refusal-at-the-cap polarity the listing walk and the #4118
comment guard carry, because a missed close event is a missed
verdict); the new pure classifier `classifyTrackerCloses` returns
one verdict per close event judged by the same all-clear rule
`classifyClose` applies, notes the reopen in each violation reason,
and falls back to the listing's `closed_at` for a finally-closed
tracker whose events read returns nothing; and the
`burst-tracker-close-audit-summary` record gained a `closes` count
beside `trackers` and `violations` so "N closes judged on M
trackers" is distinguishable from "M trackers found". Verified live
after the fix: the by-hand run returns one VIOLATION line per
recorded close on #4095 (`trackers:1, closes:5, violations:5`) where
the pre-fix run returned `trackers:0`.

The live audit is also runnable by hand at any time, no workflow
change needed:

```bash
node scripts/check-burst-tracker-closes.mjs --audit kubestellar/console-kb
```

### Spec 10: `alert-canary.yml` patrol-liveness step (from #4135)

**Landed** (the workflow-file half of #4135, applied from this spec):
alert-canary.yml's `Check startup-failure patrol ran in last 24h`
step runs after the alert check. The tested script half it calls:
`patrol-canary-run-count` / `patrol-canary-body` modes of
`scripts/workflow-failure-notify.mjs` (pure helpers in
`scripts/lib/patrol-canary.mjs`, pinned by
`scripts/__tests__/patrol-canary.test.mjs` and
`scripts/__tests__/workflow-failure-notify-patrol-canary-cli.test.mjs`).
The step YAML below is the wiring that landed, kept here as the
record of what runs (the same record shape specs 6 and 9 keep for
the folded specs #4063 and #4106 carried).

Why the step exists (the pre-landing state this spec closed): the
spec 1 "Feedback loop into the alert" paragraph above recorded that
"a dead patrol is caught by nothing automated today: the canary
counts the ALERT's runs, not the patrol's, and no other workflow
watches the patrol's own run history" - the gap this step closed.
The alert's gate reaches the patrol only through
`failure AND schedule`, so a patrol run that merely fails is seen
(it reds the alert) while a patrol that NEVER runs produces zero
`workflow_run` events, zero gate evaluations and zero signal - and a
healthy patrol never trips the gate either, so silence cannot
distinguish alive-and-clean from dead. The never-runs modes are real:
GitHub's 60-day scheduled-workflow inactivity auto-disable, a
`schedule:` block dropped or renamed in a refactor, a cron-parsing
regression, or a manual disable in the Actions UI - each leaves the
burst class with no detector at all (the pre-#3980 state) while every
`pull_request` merge gate stays green. The patrol was verified alive
at filing (two daily slots green, 2026-12-08 08:22:17Z run 48018929376
and 2026-12-09 08:26:03Z run 48260786961) and the class it watches
was live again in the filing window (76 in-class `startup_failure`
runs in the 26 hours to 2026-12-09 23:38Z; last in-class
`startup_failure` 13:39:36Z run 48314746508, first post-policy
`pull_request_target` successes from 16:44Z). The port is
kubestellar/homebrew-tap's #837 shape (its script half PR #872),
adapted to this repository's Node layout.

The landed step, as applied to `.github/workflows/alert-canary.yml`
(a second step in the existing `canary` job, after the "Check alert
workflow ran in last 24h" step; the job's existing permissions
already cover it: `actions: read` for the runs query, `issues:
write` for the alarm, `contents: read` for the script checkout):

```yaml
      - name: Check startup-failure patrol ran in last 24h
        env:
          GH_TOKEN: ${{ secrets.GITHUB_TOKEN }}
          REPOSITORY: ${{ github.repository }}
          PATROL_FILE: startup-failure-patrol.yml
        # The patrol is the only detector for the pull_request_target
        # startup_failure burst class, and a patrol that never runs at
        # all is invisible to every existing layer: the alert's
        # workflow_run arm fires only when a patrol run completes, and
        # the step above checks only scheduled-workflow-failure-issue.yml
        # (#4135). The count query is delegated to the tested
        # patrol-canary-run-count mode of
        # scripts/workflow-failure-notify.mjs (pinned by
        # scripts/__tests__/workflow-failure-notify-patrol-canary-cli.test.mjs):
        # it queries the Actions API scoped to the patrol's own runs
        # endpoint with the window stated server-side and .total_count
        # as the count, prints one run_count=<N> line, and exits 1 on a
        # failed query - so a dead query reds this step instead of
        # leaving COUNT empty for the -gt 0 guard below (the
        # empty-string false-alarm path). Any conclusion counts: the
        # patrol's job is to run, whatever it finds.
        run: |
          COUNT=$(node scripts/workflow-failure-notify.mjs patrol-canary-run-count)
          COUNT=${COUNT#run_count=}
          echo "Patrol runs in the last 24h: $COUNT"
          if [ "$COUNT" -gt 0 ]; then
            exit 0
          fi

          # Dedup + body rendering: the same check-existing-issue shape
          # the step above uses, against the alert workflow's own
          # "Workflow failure: <name>" title shape with the PATROL's
          # workflow name - so a dead-patrol alarm dedups onto the same
          # tracker a FAILING patrol run already files through the
          # alert's failure arm, instead of opening a second one.
          WORKFLOW_NAME="Startup Failure Patrol"
          TITLE="Workflow failure: $WORKFLOW_NAME"
          export WORKFLOW_NAME
          EXISTING=$(gh issue list --repo "$REPOSITORY" --state open \
            --label workflow-failure \
            --search "in:title \"$TITLE\"" \
            --json number,title \
            --jq "[.[] | select(.title == \"$TITLE\")] | .[0].number // empty")
          BODY=$(node scripts/workflow-failure-notify.mjs patrol-canary-body)
          if [ -n "$EXISTING" ]; then
            gh issue comment "$EXISTING" --repo "$REPOSITORY" --body "$BODY"
          else
            gh issue create --repo "$REPOSITORY" --title "$TITLE" \
              --label "workflow-failure,kind/bug,lifecycle/frozen" --body "$BODY"
          fi
          exit 1
```

Notes for the applier:

- `PATROL_FILE` is the mode's required variable, and its value must
  equal the lib-pinned watched workflow
  (`PATROL_WORKFLOW_FILE` in `scripts/lib/patrol-canary.mjs`):
  setting `ALERT_FILE` instead fails the step loudly (the tested
  mode refuses the substitution), and so does any other value - the
  guard against the two misconfigurations that would defeat the
  step's purpose: silently counting the alert's runs, and silently
  counting the pinned constant's runs after a rename (the PR #4136
  review's rename-divergence finding; update the pin and the step
  together when the patrol file is renamed).
- The dedup title `Workflow failure: Startup Failure Patrol` reuses
  the alert's own `Workflow failure: <name>` shape with the patrol's
  workflow name, so the dead-patrol alarm and a failing-patrol alarm
  (the alert's `failure AND schedule` arm) share one tracker. The
  label set matches the alert's arm; `lifecycle/frozen` keeps
  `stale.yml` from auto-closing an unresolved dead-patrol alarm.
- The body comes from the tested `patrol-canary-body` mode, whose
  wording names the schedule-trigger failure modes a patrol dies of -
  not the alert's `workflow_run` wording, which would send an
  operator hunting for a trigger the patrol does not have.
- `WORKFLOW_NAME` must be exported for the
  `check-existing-issue`-shaped dedup (the same export the step above
  uses); if the dedup is delegated to a tested
  `check-existing-issue` mode later (the tap's shape), the step
  shrinks to the count guard, the body call and the create/comment.
- The docs flipped in the same change that landed the step: the
  spec 5 note's "patrol-liveness half" paragraph, the "Feedback loop
  into the alert" paragraph's "caught by nothing automated today"
  line, and the corresponding `docs/slo.md` paragraph all flipped
  from the not-yet-wired caveat to naming the landed step, exactly
  as the `patrol-canary-doc-drift` suite
  (`scripts/__tests__/patrol-canary-doc-drift.test.mjs`) pins in
  both directions - the same flip the alert canary's own
  `alert-canary-doc-drift.test.mjs` enforces.

The by-hand form, between canary runs:

```bash
node scripts/workflow-failure-notify.mjs patrol-canary-run-count
```

(with `REPOSITORY=kubestellar/console-kb` and
`PATROL_FILE=startup-failure-patrol.yml` in the environment), which
prints the patrol's own run count for the last 24 hours straight
from the Actions API - the exact query the step wires.
