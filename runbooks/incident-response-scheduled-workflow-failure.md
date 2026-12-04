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
| `CNCF Mission Generation` (`.github/workflows/cncf-mission-gen.yml`) | daily, 06:00 UTC | Generates and auto-merges new missions |
| `CNCF Install Mission Generation` (`.github/workflows/cncf-install-gen.yml`) | weekly, Wednesday 06:00 UTC | Generates install/configure missions |
| `Scan Mission Files` (`.github/workflows/scan-missions.yml`) | weekly, Monday 06:00 UTC | Re-scans all mission files for safety issues |
| `Platform Install Mission Generation` (`.github/workflows/platform-install-gen.yml`) | 4x daily, 00:00/06:00/12:00/18:00 UTC | Generates install missions, writes `fixes/platform-install/**` and `fixes/index.json` directly to `master` |
| `Fuzzing` (`.github/workflows/fuzz.yml`) | daily, 06:00 UTC | Fuzzes the JSON parsers/schema/scanner that gate mission content safety |
| `CodeQL Security Analysis` (`.github/workflows/codeql.yml`) | nightly, 05:30 UTC | Recurring JavaScript/TypeScript security scan of `master` |
| `OpenSSF Scorecard` (`.github/workflows/scorecard.yml`) | weekly, Monday 06:00 UTC | Recurring supply-chain security posture scan of `master` |
| `Stale Issues` (`.github/workflows/stale.yml`) | daily, midnight UTC | Sweeps and labels/closes stale issues repo-wide |

The same silent-failure gap applies to the two security-scan workflows above,
even though they don't publish or gate mission content — a broken CodeQL or
Scorecard run has no automated time-to-detect signal either. The same gap also
applies to `stale.yml`, which has already had a confirmed real-world silent
failure in this repo (`startup_failure` due to an invalid `secrets:` token
passed to `reusable-stale.yml`, see #3057/#3071) — a repeat of that failure
mode today would again go unnoticed beyond the Actions tab.

**Fixed**: all ten workflows in the table above now page a maintainer
automatically. `.github/workflows/scheduled-workflow-failure-issue.yml`
("Open Issue on Scheduled Workflow Failure", added in
[#3719](https://github.com/kubestellar/console-kb/pull/3719) and extended
to full coverage in [#3728](https://github.com/kubestellar/console-kb/pull/3728)
and [#3754](https://github.com/kubestellar/console-kb/pull/3754)/[#3762](https://github.com/kubestellar/console-kb/pull/3762))
listens for `workflow_run` completion on every workflow name in this table
and files (or comments on) a `kind/bug` + `lifecycle/frozen` tracking issue
whenever `conclusion == 'failure'` — confirmed on current `master`: its
`on.workflow_run.workflows` list contains all ten workflow names above.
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

**Why this is not the #3336 pin-drift class:**

- `pr-verifier.yml` has been fully self-contained since #3441 (no
  `uses:` call to any external workflow), yet it fails in these bursts
  too. A caller/callee interface mismatch cannot explain a workflow
  with no callee.
- The failing workflows' file blobs are byte-identical between the last
  known-good run (2026-12-01 12:32 UTC, hive-opened PR #3951: Greetings
  and PR Verifier both `success` with real jobs) and the failing heads
  of 2026-12-04 (verified per-file blob SHA via the contents API). No
  repository change is implicated.
- The same four workflows succeed on `pull_request_target` runs
  triggered by other actors outside the burst windows (e.g. the
  2026-12-02 `cncf-mission/argo-14947-*` PR), and `Greetings` succeeds
  on the `issues` event to this day. The failure tracks the burst
  window, not the workflow definition.
- Every failed run has `triggering_actor` set, a completed status, zero
  jobs and zero check runs, and no downloadable logs - the workflow was
  rejected before any job was queued, with no error surface other than
  the run's `conclusion`.

**What the bursts have in common** is that each was a short window in
which multiple PRs were opened or synchronized nearly simultaneously by
automation (the 2026-12-04 window spans six adoption PRs opened within
40 seconds; the 2026-11-09 windows each follow a rapid branch push plus
PR open or sync). GitHub Actions rejected the `pull_request_target`
runs at parse/startup time while accepting the plain `pull_request` runs
for the same events. The `pull_request`/`pull_request_target` pair
differs in which token and ref the run uses, so a transient
control-plane rejection on the privileged side is consistent with all
observations; nothing in this repository's own files reproduces or
explains it. Treat the root cause as an external transient until
evidence narrows it.

**Detection** (the `scheduled-workflow-failure-issue.yml` alert's
`startup_failure` arm cannot see these runs - GitHub does not start a
`workflow_run`-triggered run for a source run that never started jobs,
so no payload can ever reach that arm; verified 2026-12-04, see
Prevention below. The manual check below is the only working detection
today):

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
  PRs show no `verify` check for that head SHA. Tolerable for the burst
  duration, but if the window persists, PR hygiene enforcement is
  silently off.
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
   run of any of the four workflows after the window ends; in both
   recorded incidents, runs immediately after the window (and re-runs
   on unaffected branches during the window) succeeded with no change.
3. If a PR's `verify` check is missing on its current head SHA and the
   PR needs it, push any trivial update (or re-run the failed run via
   `gh run rerun <id>`) once the window has closed.
4. If bursts recur at a frequency that materially disrupts PR hygiene,
   record the window in this table and escalate to GitHub support with
   the run IDs - the evidence needed (zero jobs, zero check runs,
   404-on-logs, actor and timestamps) is exactly what this section
   documents how to collect.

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
`mission-safety-scan.yml` (not covered by the automated alert), or in the
unlikely case the alerting workflow itself failed silently:

Manually check each workflow's recent run history (requires repo read
access, run from a checkout or via `gh`):

```bash
for wf in build-index.yml validate-schema.yml cncf-mission-gen.yml \
          cncf-install-gen.yml scan-missions.yml platform-install-gen.yml fuzz.yml \
          codeql.yml scorecard.yml stale.yml; do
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
~8 days), which indicates the schedule trigger itself stopped firing. A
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
`conclusion == 'failure'`) now exists for all ten scheduled/publish
workflows in the table above — see "Fixed" in the Scope section. The one
workflow in this repo that still has no automated alert, `mission-safety-scan.yml`,
is not in that table at all — it runs `on: pull_request` only, with no
schedule or push trigger, and gating it on plain `conclusion == 'failure'`
would incorrectly alert on every routine content rejection. That gap is
tracked as `[operations]`/`[telemetry]` issue
[#3774](https://github.com/kubestellar/console-kb/issues/3774) (closed
by its docs-only companion, so the spec's durable home is "Prevention
(specs tracked, not implemented)" below, spec 4) with the exact
`startup_failure`-gated diff, still blocked on `workflows`
permission these contribution credentials don't have.

One further class sits outside that alert's reach:

- The `pull_request_target` burst class documented in the section above
  ("Incident class: correlated `startup_failure` bursts across all four
  `pull_request_target` workflows") **remains uncovered despite the
  `startup_failure` arm merged in #3972**. That change added the four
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
  explained by a same-moment green completion). A working detector
  needs a scheduled patrol that queries the Actions API (`gh run list`
  reports `startup_failure` conclusions reliably); tracked as
  [#3980](https://github.com/kubestellar/console-kb/issues/3980) with
  the exact workflow text for the workflows lane; that text now also
  lives in this runbook, in "Prevention (specs tracked, not
  implemented)" below, so it survives the issue's closure.
- The alerting workflow's own silent failure. It is itself a workflow
  with no meta-alert; if it ever stops running, every protection above
  disappears quietly. The fallback is the manual history check in this
  runbook's Detection section.

## Prevention (specs tracked, not implemented by this runbook)

Several detection gaps above have fully specified fixes that live under
`.github/workflows/**`. Each was originally filed in an issue whose
docs-only companion PR closed it, which orphaned the spec inside a
closed issue; this section is the durable in-repo home for those
specs, so a workflows-capable lane (label `hive/workflows-lane`) or a
maintainer can apply them mechanically without archaeology. Each spec
names its origin issue for the full rationale and evidence.

### Spec 1: hourly Actions-API `startup_failure` patrol (from #3980)

The only reliable detection surface for `startup_failure` is querying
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

### Spec 2: `Scripts Tests` push-failure watch (from #3980)

`Scripts Tests` failures on `master` raise no `workflow-failure` issue:
the alert's watch list omits the name and its gate fires only on
`event == 'schedule'` or the name-based `Build Mission Index` case.
Two edits in `.github/workflows/scheduled-workflow-failure-issue.yml`:

Edit 1 - add `Scripts Tests` to the watch list (after `"Fuzzing"`):

```yaml
      - "Fuzzing"
      - "Scripts Tests"
      - "Build Mission Index"
```

Edit 2 - extend the job gate so name-based push failures of the
test-suite workflow also fire (keeping `Fuzzing` covered on its
schedule arm as today):

```yaml
    if: >-
      (github.event.workflow_run.conclusion == 'failure' &&
       (github.event.workflow_run.event == 'schedule' ||
        github.event.workflow_run.name == 'Build Mission Index' ||
        github.event.workflow_run.name == 'Scripts Tests')) ||
      github.event.workflow_run.conclusion == 'startup_failure'
```

Applier's consideration (from the origin finding): unlike
`Build Mission Index`, `Scripts Tests` also runs on `pull_request`, and
PR-triggered test failures are routine content/gate rejections, not
incidents. If that noise is a concern, tighten the new arm to
`github.event.workflow_run.event != 'pull_request'` instead. Either
shape closes the master-red blind spot.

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

`mission-safety-scan.yml` runs `on: pull_request` only, so neither the
`event == 'schedule'` arm nor the `build-index.yml`-style name special
case covers it, and gating it on plain `conclusion == 'failure'` would
wrongly alert on every routine content rejection. The correct signal
is GitHub's distinct `conclusion == 'startup_failure'` value. Two
edits in `.github/workflows/scheduled-workflow-failure-issue.yml`:

1. Add `"Mission Safety Scan"` to the `on.workflow_run.workflows` list
   (after `"Build Mission Index"`):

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
      - "Build Mission Index"
      - "Mission Safety Scan"
```

2. Replace the job's `if:` condition:

```yaml
    if: >-
      github.event.workflow_run.conclusion == 'failure' &&
      (github.event.workflow_run.event == 'schedule' ||
       github.event.workflow_run.name == 'Build Mission Index')
```

with:

```yaml
    if: >-
      (github.event.workflow_run.conclusion == 'failure' &&
       (github.event.workflow_run.event == 'schedule' ||
        github.event.workflow_run.name == 'Build Mission Index')) ||
      (github.event.workflow_run.name == 'Mission Safety Scan' &&
       github.event.workflow_run.conclusion == 'startup_failure')
```

No other changes needed: the existing `workflow-failure-notify.mjs`
comment/issue rendering, dedup-by-open-issue check, and
`workflow-failure,kind/bug,lifecycle/frozen` labeling all work
unchanged for this case.

**Caveat for the applier:** spec 1 supersedes the `startup_failure`
arms in specs 2 and 4 in the sense that GitHub never dispatches a
`workflow_run` run for a `startup_failure` source (verified 2026-12-04,
#3980), so those arms are dead logic the same way #3972's was. Apply
the patrol (spec 1) as the primary detector; treat the arm additions
in specs 2 and 4 as harmless but inert unless GitHub's behavior
changes, and prefer their name/watch-list additions (which do work for
`failure` conclusions) over their arm text. When the patrol lands,
remove or comment the dead arms in the same change.
