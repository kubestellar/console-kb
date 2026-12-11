# Incident Response: Scheduled/Publish Workflow Job Failure — part 3

<!-- Part 3 of the split runbook (#4145): Symptoms; Detection; Immediate mitigation; Root-cause follow-up; Prevention (fixed). Index: ./README.md -->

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
   [`incident-response-index-publish-failure.md`](../incident-response-index-publish-failure.md).
4. If the failure is `cncf-mission-gen.yml`'s `collect` job specifically,
   also check `search-state.json` for corruption per
   [`incident-response-search-state-corruption.md`](../incident-response-search-state-corruption.md).

## Root-cause follow-up

1. Fix the underlying failure (dependency bump, script bug, expired
   credential, upstream API change) through a normal reviewed pull
   request.
2. Re-run the detection commands above to confirm the workflow now
   completes successfully on its normal schedule.
3. File a postmortem using
   [`runbooks/POSTMORTEM_TEMPLATE.md`](../POSTMORTEM_TEMPLATE.md) if the
   silent failure persisted long enough to cause user-facing staleness. See
   [`postmortem-2026-08-stale-workflow-startup-failure.md`](../postmortem-2026-08-stale-workflow-startup-failure.md)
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

  **Policy activation cutoff (2026-12-11, [#4160](https://github.com/kubestellar/console-kb/issues/4160)).**
  Within the lookback, count runs created at or after the earliest active Actions policy that allows
  `pull_request_target`. When the policy lookup is unavailable or finds no enabling policy, `list-runs`
  logs the fallback and uses `POLICY_CUTOFF` if set, then the recorded fleet activation instant
  `2026-12-09T15:27:20Z` if unset or empty. An invalid override fails `list-runs` before it fetches run pages.
  A window containing only runs before the cutoff reports zero current failures.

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
