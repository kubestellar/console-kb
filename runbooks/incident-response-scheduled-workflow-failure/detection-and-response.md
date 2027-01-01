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
manual check below is needed. A `Workflow failure: Startup Failure
Patrol` issue is now always a broken patrol: until
[#4360](https://github.com/kubestellar/console-kb/issues/4360) (the
[#4355](https://github.com/kubestellar/console-kb/issues/4355)
workflow half) the patrol's detector alarm steps filed their class
tracker and then `exit 1` by design, so a detected window also redded
the patrol job and the alert filed a false twin on the red (first
live firing 2026-12-19:
[#4350](https://github.com/kubestellar/console-kb/issues/4350), 29
seconds after the real tracker
[#4349](https://github.com/kubestellar/console-kb/issues/4349)); the
alarm steps now conclude `success` on a detected window, the class
tracker the same run filed is the incident, and the run's own
`startup-failure-patrol-summary` outcome record names the detection
in its `stuck_status`/`stuck_inprogress_status`/`unvalidated_status`/
`event_caller_status` legs. Use
the manual history check as a fallback —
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

**Never-runs coverage map (issue #4256).** The *missing* run check
above is no longer prose-only arithmetic: `alert-canary.yml`'s
`Check scheduled workflows ran within their cadence` step (daily
06:30 UTC, beside the two liveness steps) now measures it for the
whole scheduled set through the tested `scheduled-staleness` mode of
`scripts/workflow-failure-notify.mjs` (the watch table pinned in
`scripts/lib/scheduled-set-staleness.mjs`, both-direction pinned by
`scripts/__tests__/scheduled-workflow-liveness-doc-drift.test.mjs`).
Every scheduled workflow in this repository carries the watch:
`alert-canary.yml` (the exemption - watching the watcher is out of
scope for the same self-triggering boundary
`scheduled-workflow-failure-issue.yml` carries, so this one workflow
keeps the manual history check below as its only detector),
`cncf-install-gen.yml`, `cncf-mission-gen.yml`, `codeql.yml`,
`fuzz.yml`, `mission-freshness-audit.yml`, `platform-install-gen.yml`,
`scan-missions.yml`, `scorecard.yml`, `stale.yml`,
`startup-failure-patrol.yml`, and `validate-schema.yml`. Each row is
compared against its cron period plus a grace (36h on daily and
weekly workflows, 6h on the 4x-daily `platform-install-gen.yml`), so
a stopped trigger pages within two periods at most; the alarm files
or comments on one deduplicated
`Workflow failure: Scheduled Workflow Set` issue. A stale leg or
staleness entry behind the map fails the drift suite in the same PR
that lands it. The step's capture carries the mode's exit status
past its `tee` (`PIPESTATUS[0]`, no `|| true` on the pipeline), so a
dead staleness query reds the step instead of reading an unmeasured
window as clean (issue #4263 defect 2, pinned the same way). The
manual history check below remains the triage
fallback for a firing canary.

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

- A run that never starts (stuck `queued`). The shadow class of the
  burst above: a run that is created and never starts at all sits in
  `queued` forever with zero jobs ever created, no conclusion, and no
  events, so every detector named in this runbook is blind to it - the
  alert's `workflow_run` arm fires only on `completed` events, the
  canary steps count the alert's and the patrol's own runs, the
  patrol's `list-runs` queries runs that *concluded*
  `startup_failure`, and the close audit reads issue timelines, not
  run state. The worst case is a PR-gating workflow stuck this way:
  the check sits `queued` on the PR forever with no failure to alert
  on, silently blocking the merge. The sibling evidence shows the
  class is real and recurring: console 35 live instances (oldest
  2026-03-05, 24 distinct workflows), docs 27 (oldest 2026-05-12),
  kubestellar-mcp 1 (queued since 2026-12-07) - every one found by an
  agent querying the Actions API by hand, none by a detector. This
  repository holds zero today (verified 2026-12-11), which is when
  the detector should land, before the class's next burst.

  **The tested script half is landed**: the `stuck-queued-count` mode
  of `scripts/startup-failure-patrol.mjs` (the port of
  kubestellar-mcp's [#1552](https://github.com/kubestellar/kubestellar-mcp/pull/1552);
  console's #25722 and docs' #7905 are the Node siblings) counts the
  repository's runs still `queued` older than `STUCK_THRESHOLD_HOURS`
  (default 6h) over a server-side `created=*..<before>` window -
  reading the Actions API's server-computed `total_count` so a
  fetched-page cap can never undercount it - prints one
  `run_count=<N>` line plus the status vocabulary line (`clean` /
  `stuck` / `query_error`), exits 0 whether the count is zero or
  non-zero (a non-zero count is the detected state - the alarm branch
  belongs to the caller), and exits 1 on a failed or unparsable query
  or a malformed threshold so a dead query can never read as a clean
  window. **The mode is wired into the patrol**: the
  `Check for stuck queued runs` step in
  `.github/workflows/startup-failure-patrol.yml` (Prevention spec 13,
  applied from the console precedent, its PR #25734 - the count read,
  the stable tracker title
  `Workflow failure: run stuck in queued and never started`, dedup
  through the tested `select-tracker` mode, and the alarm branch's
  filing) runs on every patrol whose list step succeeded, so a
  detected zombie files or comments on the
  deduplicated tracker while the run concludes `success` - the
  outcome record's `stuck_status` leg carries the detection (the
  `exit 1` the branch used to end in is dropped, issue #4360).
  Between patrol runs, the manual backstop is
  the by-hand count:

  ```bash
  REPOSITORY=kubestellar/console-kb node scripts/startup-failure-patrol.mjs stuck-queued-count
  ```

  A non-zero count is the alarm - find and cancel the stuck run from
  the Actions UI or `gh api -X POST
  repos/kubestellar/console-kb/actions/runs/<run-id>/cancel` (a
  maintainer step; agents' tokens are denied the Actions write
  endpoints). The full backlog, if one accumulates, can be cleared in
  one pass:

  ```bash
  gh api "repos/kubestellar/console-kb/actions/runs?status=queued&per_page=100" \
    --jq '.workflow_runs[].id' \
    | xargs -I{} gh api -X POST repos/kubestellar/console-kb/actions/runs/{}/cancel
  ```

  How to read the patrol's outcome record for this class: the record
  carries both windows a patrol run measures, so the
  `PATROL_SUMMARY` line's `stuck_status`/`stuck_run_count` legs are
  the stuck window's verdict, not the burst window's (`status`/
  `run_count` are the burst legs; the stuck legs sit between them and
  `lookback_hours`). A `stuck_status` of `stuck` is the detection -
  an incident marker, not a patrol failure, the same polarity a
  detected burst carries; `query_error` is a dead stuck query and
  raises the record's level to `error`; and the literal `unknown`
  means no stuck measurement was bound in that run's wiring (never a
  clean window). The stuck step sits before the record step and
  publishes its verdict through `id: stuck` outputs the record step
  binds (`STUCK_STATUS`/`STUCK_RUN_COUNT`), so a run whose list step
  succeeded carries a measured stuck verdict; a run where the stuck
  step was skipped or its query died before publishing still records
  `unknown`/`unknown` - the correct absent-measurement encoding.

  The stuck arm's *action* rides the record beside its measurements
  (issue #4197, the console #25766 class): the burst arm's `action`
  leg names only the burst steps' filings, so the stuck arm's filing
  has its own leg, `stuck_action`, from the closed vocabulary
  `none|issue|comment|cancel_clean|unknown` - `none` is a MEASURED
  clean window (the stuck arm ran, found zero zombies, did nothing),
  `issue`/`comment` name the alarm branch's filing, `cancel_clean`
  is reserved for a self-heal sweep that clears every zombie it
  measured (none is wired here yet), and `unknown` means no stuck
  action was bound in that run's wiring - never `none`, the same
  absent-measurement polarity the measurement legs carry. Both
  halves have landed: the stuck step writes `stuck_action` to its
  outputs on every non-error exit path and the summary step binds
  `STUCK_ACTION` from them, so a run whose stuck arm filed or
  commented records that filing, and a run whose stuck step was
  skipped or died before publishing still records the honest
  `stuck_action: "unknown"` - never a false `none`. The
  `SUMMARY_STEP_BINDS_STUCK_ACTION` recorded-state pin in
  `scripts/__tests__/stuck-queued-wiring-doc-drift.test.mjs` holds
  the wiring to the record shape in both directions (the #25697
  convention).

  The run-wide `action` leg (the burst arm's own filings, issue
  #4238) is the leg the same record carries for THIS class's burst
  window, and it is the one leg the workflow binds through
  `env.PATROL_ACTION` rather than a step output: the burst steps
  write `comment`/`issue` to `$GITHUB_ENV` as they file, the
  clean-window resolution step writes `clean_window` (an open
  tracker got its all-clear) or `none` (nothing to resolve), and the
  summary step binds `PATROL_ACTION` from the environment with an
  `|| 'unknown'` arm that carries a dead-query run (the burst steps
  are gated behind the list step's success, so no action word can
  exist there - `unknown`, never `skipped`, is this repository's
  dead-query word; the tap sibling's wiring writes `skipped` on that
  arm, and the mode's vocabulary keeps both words for that reason).
  The leg is guarded like every other leg (issue #4238): a bound
  value outside the closed vocabulary
  `none|issue|comment|clean_window|skipped|unknown` fails the step
  instead of emitting a record nothing can interpret, and the
  status/action pair must be one the workflow's own step gating can
  produce - a `pass` window only reaches arms that cannot have filed
  (`none`/`clean_window`), a `burst` window always reaches a filing
  arm (`issue`/`comment`, never the measured did-nothing `none` -
  the invisible-filing shape), and a `query_error` window reached no
  burst step at all. A by-hand run that binds no `PATROL_ACTION`
  keeps every status and records `unknown` - the one-sided rule the
  arm coherence checks carry. The wiring pins in
  `scripts/__tests__/startup-failure-patrol-doc-drift.test.mjs` hold
  the binding, the four writes and the guards in place in both
  directions.

  The wiring-state drift pins in
  `scripts/__tests__/stuck-queued-wiring-doc-drift.test.mjs` hold this
  section and the `docs/slo.md` entry to the wired state in both
  directions: if the workflow step is ever removed, the caveat must
  return in the same change.

- A run whose jobs finished but whose run-level record never closed
  (stuck `in_progress`, the finished-jobs residue class). The sibling
  of the stuck-queued class above: instead of a run that never starts
  while its PR waits, this is a run whose jobs ran and completed
  while the run-level record never closed - `status=in_progress`,
  `conclusion=null`, forever. The jobs-endpoint discriminator against
  the queued class: a stuck-queued run's jobs endpoint reports
  `total_count: 0` (nothing ever started), while a stuck-inprogress
  run's jobs completed - strictly worse to triage on a PR-gating
  workflow, because the check sits in progress forever with green
  jobs behind it and the run's own log page looks healthy. Every
  detector this runbook names is blind to it from both directions at
  once: no conclusion (the alert's `workflow_run` arms fire on
  `completed` events, `list-runs` queries concluded `startup_failure`,
  the unvalidated and event-caller windows filter concluded runs), and
  a live-looking age (a stuck run keeps updating the newest-run age,
  so the liveness legs read a workflow whose every run sticks as
  perfectly alive).

  The class is proven live in the org: kubestellar/console's Label
  Helper run
  [30165202220](https://github.com/kubestellar/console/actions/runs/30165202220)
  has sat `status=in_progress`, `conclusion=null` since
  2026-07-25T16:13:43Z - five months - while its one and only job
  completed `success` seven seconds after the run was created (found
  only because console #26612 replayed the runs query with the status
  filter the endpoint provides; console's own hourly patrol had been
  printing "No stuck workflow runs found" the whole time, because it
  queries the runs endpoint without the status filter and only ever
  inspects the newest 30 runs). The sibling fix has already landed in
  console-marketplace (issue #1544, PR #1545, merged 2026-12-28), and
  the homebrew-tap sibling carries the same finding open as #1251
  with its script half delivered. This repository holds zero today
  (verified live at filing), which is when the detector should land,
  before the class's next org-wide event.

  **The tested script half is landed**: the `stuck-inprogress-count`
  mode of `scripts/startup-failure-patrol.mjs` (the
  console-marketplace #1544/#1545 landed shape, its homebrew-tap
  sibling #1251) counts the repository's runs still `in_progress`
  older than `STUCK_INPROGRESS_THRESHOLD_HOURS` (default 6h,
  deliberately a separate constant from the queued twin's
  `STUCK_THRESHOLD_HOURS`: a queued run legitimately waits minutes
  while an in_progress run legitimately runs for the job's duration,
  and the two thresholds must be tunable apart) - one query over the
  server-side `created=*..<before>` window reading the API's
  server-computed `total_count` (per_page=1, the exact-total
  mechanism), printing `run_count=<N>` plus the status vocabulary
  line (`clean` / `stuck` / `query_error`), exiting 0 whether the
  count is zero or non-zero (a non-zero count is the detected state -
  the alarm branch belongs to the caller) and 1 on a failed or
  unparsable query or a malformed threshold, so a dead query can
  never read as a clean window. **The workflow half is landed**
  (issue #4528): the `Check for stuck in-progress runs` step in
  `.github/workflows/startup-failure-patrol.yml`, the stuck-queued
  step's twin (the `id: stuck-inprogress` outputs capture, the
  count/status/action writes on every non-error exit path, dedup
  onto a stable tracker title through the tested `select-tracker`
  mode; its detected window files and concludes `success`, the
  `exit 1` dropped with the queued twin's in issue #4360), runs
  beside the queued
  twin on every patrol. The `patrol-summary` record carries the
  `stuck_inprogress_*` legs (issue
  [#4532](https://github.com/kubestellar/console-kb/issues/4532)):
  the `Write patrol outcome record` step binds the
  stuck-inprogress step's `status`/`count`/`stuck_inprogress_action`
  outputs, so every run's one grep-able record line names the
  window's verdict - `unknown` only when the step was skipped or its
  query died, never a silent all-clear.
  Between patrol runs, the manual backstop is the by-hand count:

  ```bash
  REPOSITORY=kubestellar/console-kb node scripts/startup-failure-patrol.mjs stuck-inprogress-count
  ```

  A non-zero count is the alarm - read the run's jobs endpoint
  (`gh api repos/kubestellar/console-kb/actions/runs/<run-id>/jobs`)
  to confirm the residue shape (jobs completed, run-level record
  open), then cancel the stuck run from the Actions UI or
  `gh api -X POST
  repos/kubestellar/console-kb/actions/runs/<run-id>/cancel` (a
  maintainer step; agents' tokens are denied the Actions write
  endpoints - the same cancel contract the stuck-queued class
  carries). The wiring-state drift pins in
  `scripts/__tests__/stuck-inprogress-wiring-doc-drift.test.mjs`
  hold this section and the `docs/slo.md` entry to the wired state
  in both directions: the workflow step and the landed wording
  moved in the same PR (issue #4528).

- A merge no check ever ran for (fork PR, zero-job `failure`). The
  inverse of the stuck-queued class above: instead of a run that never
  starts while its PR waits, this is a run that never starts because
  its PR was a fork PR whose workflows were never approved - and the
  PR merged anyway. Every detector this runbook names reads a signal
  this class cannot produce: the patrol's `list-runs` reads runs that
  concluded `startup_failure` (these conclude plain `failure`), the
  stuck-queued mode reads runs still `queued` (these concluded), and a
  `workflow_run`-triggered arm can never observe a run that never
  started.

  The signature, verified on every instance: a fork PR carries the
  `needs-ok-to-test` label from opening until merge (prow never
  received `/ok-to-test`, so prow's own test job never ran either); a
  maintainer adds `lgtm` + `approved` labels manually; tide merges
  minutes later; every `pull_request` workflow at the PR's head
  concludes `failure` with `total_count: 0` from the jobs endpoint,
  `run_attempt: 1`, logs 404 (never ran), `created_at` = push time
  and `updated_at` = merge time to the second. The merged commit's
  own push-event runs are path-filtered, so a docs-only merge runs
  nothing on master either: the content landed with zero validation
  of any kind.

  This has happened six times in this repository: twice on
  2026-12-11,
  [#4161](https://github.com/kubestellar/console-kb/pull/4161)
  (`fix(patrol): honor the policy activation cutoff`, 6 zero-job red
  runs, merged 13:12Z) and
  [#4167](https://github.com/kubestellar/console-kb/pull/4167)
  (`docs(fixes): add landing READMEs for cncf-generated,
  cncf-install, llm-d, and orbit`, 6 zero-job red runs, merged
  13:11Z), once on 2026-12-18,
  [#4324](https://github.com/kubestellar/console-kb/pull/4324)
  (`Fix Falco mission chart version and troubleshooting`, 9 zero-job
  red runs at head `97fe9ad5`, merged 12:29:20Z), twice more on
  2026-12-28, both invisible to the wired detector until issue
  #4536's window re-key: #4479 (9 zero-job red runs, pushed Dec-26
  16:47Z, flipped at merge 20:19:43Z - a 51.5h push-to-merge gap)
  and #4483 (9 zero-job red runs, pushed Dec-26 19:59Z, flipped at
  merge 21:25:20Z - 49.4h), both first-time fork contributors whose
  workflows were never approved, and once on 2026-12-21, itself
  invisible to every patrol on both sides of #4536's re-key (issue
  #4561):
  [#4353](https://github.com/kubestellar/console-kb/pull/4353)
  (`chore(cncf-install): bump Prometheus mission to chart 31.3.1 /
  app v3.17.0`, SaltGardenia, 9 zero-job red runs at head
  `409c426f`, pushed Dec-19 13:14:37Z, flipped at merge 18:56:26Z -
  a 53.7h push-to-merge gap, the longest yet; `lgtm` + `approved`
  added by hand at 18:56:09Z and tide merged 15 seconds later; no
  `ok-to-test` ever added). Its 53.7h gap placed the flip outside
  the pre-fix `created=`-keyed window (every patrol slot between
  push and flip ran while the runs still awaited approval) and
  outside the post-fix 26h flip-keyed window (a Dec-21 flip is
  unreachable from any patrol run after #4537 landed Dec-30), so
  only the #4349-patrol-convention hand replay caught it. All six
  were
  fork PRs (ChinesePrince07/console-kb, kr-subh/console-kb,
  Saifjafri212213/console-kb, rajatkolhapure, epangar,
  SaltGardenia) whose
  workflows were never approved;
  the same class landed in four sibling repositories the same
  December-11 week (docs #7909/#7917, console-marketplace #1305,
  homebrew-tap #860/#962), and docs carries the canonical write-up
  as its issue
  [#7929](https://github.com/kubestellar/docs/issues/7929) - this
  repository's port of that issue's detector.

  **The #4324 triage record (issue #4349, the wired step's first
  live catch)**: the merged content was validated by hand at the
  merge commit `bf47b4ec` on 2026-12-19 and passed everything the
  merge skipped - the changed-file arms of mission-content-
  validation, mission-safety-scan, kb-quality-enforcement (score
  100/100) and scan-pr, the `--all` arms of validate-schema (1747/1747
  files) and scan-pr, the JSON fixtures fuzz, and the full scripts
  suite (`252 test files, 3731 passed | 1 expected fail`); the
  pushed chart 9.2.2 / app 0.45.2 pair matches the published falcosecurity
  chart index exactly, and all three container tags resolve on
  Docker Hub (the validation step's three "image not found"
  warnings are its `crane`-less registry-probe limitation, recorded
  on the PR itself). What the merge ACTUALLY skipped is narrower
  than the 9 red runs suggest: push-event runs at the merge commit
  ran and passed scripts-tests, fuzz, codeql, validate-schema,
  scan-missions and build-index (the path-filtered `fixes/**`
  set), so the runs that never ran anywhere are the three
  PR-only changed-file gates with no push arm
  (`mission-content-validation.yml`, `kb-quality-enforcement.yml`
  and `mission-safety-scan.yml`) plus `copilot-dco.yml` (a
  PR-opened labeler whose DCO verdict the prow `dco` label
  already carries). No fix-forward was needed; the residual
  prevention question (the three PR-only gates never re-run their
  changed-file arms after a fork merge) is upstream of this
  runbook and stays with the owner: leave `/ok-to-test` before
  `lgtm`/`approve`, per the prevention note below.

  **The #4479/#4483 triage records (the deferred validation PR
  #4537 promised and issue #4561 completed, 2027-01-01)**: the two
  2026-12-28 instances were re-validated by hand on current
  master - both changed files
  (`fixes/cncf-install/install-argo-events.json`,
  `fixes/cncf-install/install-argo-workflows.json`) pass
  mission-content-validation (0 errors; the two `crane`-less
  registry-probe warnings and the `localhost:2746` URL warning are
  the validation step's known limitations, not findings),
  mission-safety-scan and validate-schema, and both pinned chart
  versions (2.5.1 / 2.0.23) are the current newest entries in the
  upstream `argoproj.github.io/argo-helm` index with matching
  appVersions (v1.9.14 / v4.1.8). Both triages are green; the
  residual is record-keeping, not content.

  **The #4353 triage record (issue #4561, the hand-replay
  catch)**: the merged content was re-validated by hand on
  current master (the chart bump the merge landed unvalidated,
  31.0.2 -> 31.3.1 / app v3.16.0 -> v3.17.0 on
  `fixes/cncf-install/install-prometheus.json`) -
  mission-content-validation reads 0 errors (3 warnings, the same
  `crane`-less registry-probe limitation), and mission-safety-scan
  and validate-schema pass on the file. The change itself is
  **superseded**: commit `21a954af` (2026-12-29, a validated
  scanner-lane bump) moved the same file to chart 31.3.4, so the
  unvalidated content no longer ships at head. No fix-forward was
  needed. The residual lesson is the window math the instance
  list above records: a flip older than the post-fix 26h window
  is unreachable by any future patrol, so a missed instance of
  this class is only ever caught by the hand replay against the
  merge history (the #4349 convention), which is why the instance
  list, not the detector, is the deliverable for past instances.

  **The tested script half is landed**: the
  `merged-fork-unvalidated-count` mode of
  `scripts/startup-failure-patrol.mjs` (the port of docs' #7929
  landed shape, with the #4213 head comparison and the #4536
  flip-keyed window) counts the window's `pull_request` runs
  concluded `failure` whose jobs endpoint reports zero jobs **at
  the PR's final head** - a staged query (the candidates page
  `status=failure&event=pull_request&created=<fetch-since>..*`
  whose fetch bound is the real window pushed back 96h
  (`DEFAULT_UNVALIDATED_FETCH_WINDOW_HOURS`, because the class's
  `failure` conclusion only arrives at MERGE time while `created=`
  keys on push time and the endpoint ignores a server-side
  `updated=` filter - issue #4536's 51.5h push-to-merge blind spot,
  PRs #4479/#4483; the real window is then restored client-side on
  each row's `updated_at`, the flip instant, so the mode's
  semantics stay "merged within the window"), then one
  `repos/<repo>/actions/runs/<id>/jobs` total_count per candidate,
  then, for each zero-job run, the PR resolution that compares the
  run's head to the PR's current head: `commits/<sha>/pulls` first,
  the `pulls?head=<owner>:<branch>&state=all` fork recovery when
  that answers empty - the fork-PR blind spot the docs ci-maintainer
  lane verified live on docs#7954, where the commits-association
  endpoint returns an empty array for fork-PR head commits. The
  recovery's `head` parameter takes the `<owner>:<branch>` form,
  NOT the full `<owner>/<repo>:<branch>`: GitHub answers the
  full-name form with an empty array even when the PR exists
  (verified live on PR #4161, issue #4218 - the owner-only form
  answers the PR, the full-name form answers zero rows), and with
  it every stage-2 resolution would read unresolved and count,
  re-opening the #4213 false positive exactly when the
  commits-association blind spot forces the recovery to run) -
  prints `run_count=<N>` plus the status vocabulary line (`clean` /
  `detected` / `query_error`), exits 0 whether the count is zero or
  non-zero (a non-zero count is the detected state - the alarm branch
  belongs to the caller), and exits 1 on a failed or unparsable query
  at any stage, a capped candidate walk, or a malformed
  `UNVALIDATED_WINDOW_HOURS` so a dead query can never read as a
  clean window - with one carve-out (issue #4220): a dead or
  unparsable **jobs** query on a run the head comparison already
  excludes defers to the classification and continues with a stderr
  warning naming the run and its verdict, because the run cannot
  count whatever its jobs endpoint would say and the dead endpoint
  protects nothing there. Measured live: GitHub 502'd one run
  record's jobs endpoint (`actions/runs/49137140962/jobs`, a Fuzzing
  run at PR #4212's superseded head) for 40+ minutes while the run
  record itself, its PR resolution endpoints and its siblings' jobs
  endpoints all answered; without the carve-out that one corrupt
  record would have reddened the first wired patrol window. The
  carve-out is one-sided by construction: a dead jobs query on a
  final-head run, an unresolved resolution, or a malformed head sha
  keeps the exit-1 contract, so a dead query on a run that could
  change the count never reads as clean. The head comparison is the
  docs #7953 false-positive fix (issue #4213): a zero-job run at a
  **superseded** head (the pre-approval pushes of a fork PR approved
  mid-flight, whose merged content ran green at its final head) and
  a run whose PR **closed unmerged** (content never landed) do not
  count, while a dead or empty PR resolution still counts - an
  unresolved lookup never reads as an exclusion. The
  `merged-fork-unvalidated-count` mode is invoked by the patrol
  workflow's `Check for merged-without-validation runs` step in
  `startup-failure-patrol.yml` (Prevention spec 14, landed), and the
  patrol's outcome record carries the measured verdict in its
  `unvalidated_status`/`unvalidated_run_count` legs. The unvalidated
  arm's *action* has its own leg beside those measurements (issue
  #4234, the #4197 stuck-action class one window later): the burst
  arm's `action` leg names only the burst steps' filings, so the
  unvalidated arm's filing has its own leg, `unvalidated_action`,
  from the closed vocabulary `none|issue|comment|cancel_clean|unknown`
  - `none` is a MEASURED clean window, `issue`/`comment` name the
  alarm branch's filing, `cancel_clean` is reserved for a re-run
  sweep that validates every detected merge (none is wired here yet),
  and `unknown` means no unvalidated action was bound in that run's
  wiring - never `none`, the same absent-measurement polarity the
  measurement legs carry. The script half is landed (the record leg,
  the vocabulary validation, the `Unvalidated arm action` summary
  row); the workflow half is landed too (the #4234 env binding in
  the summary step: `UNVALIDATED_ACTION:
  ${{ steps.unvalidated.outputs.unvalidated_action || 'unknown' }}`,
  applied from Prevention spec 14's update - the step's three
  `unvalidated_action` writes already landed with the step itself),
  and the
  `SUMMARY_STEP_BINDS_UNVALIDATED_ACTION` recorded-state pin in
  `scripts/__tests__/merged-fork-unvalidated-wiring-doc-drift.test.mjs`
  holds both halves to the same change (the #25697 convention).
  Since it landed, every record carries the measured action - and a
  skipped or silent step still carries
  `unvalidated_action: "unknown"` - the honest unmeasured word,
  never a false `none`. The by-hand
  backstop still works between patrol runs:

  ```bash
  REPOSITORY=kubestellar/console-kb node scripts/startup-failure-patrol.mjs merged-fork-unvalidated-count
  ```

  A non-zero count is the record, not an alarm to fix by re-running:
  the PR already merged, so the runs cannot start now. Triage the
  merged content instead - re-run the validation the merge skipped
  (checkout the merge commit, run `cd scripts && npm test`) and, if
  the content broke something, fix forward. The prevention is
  upstream of the detector: leave `/ok-to-test` (or "Approve and run"
  in the Actions tab) BEFORE `lgtm`/`approve` on a fork PR, or make
  tide's merge query exclude PRs still carrying `needs-ok-to-test`
  (an org-level prow config change, kubestellar/infra - an owner
  decision, not a repository edit; docs issue #7929 records the same
  upstream question). The drift pins in
  `scripts/__tests__/merged-fork-unvalidated-wiring-doc-drift.test.mjs`
  hold this section and the `docs/slo.md` entry to the wired state in
  both directions: if the workflow step is ever removed, the caveat
  must return in the same change.

- An event-triggered workflow failing at startup (the five
  reusable-caller class). The workflow outside every watch list:
  `add-help-wanted.yml`, `assignment-helper.yml`, `copilot-dco.yml`,
  `feedback.yml` and `label-helper.yml` fire on `issues`,
  `issue_comment` and `pull_request` events and delegate their entire
  job bodies to `kubestellar/infra` reusables at a pinned SHA - the
  same shape that produced both recorded incident classes (the
  #3336 nonexistent-callee startup failures on `pr-verifier.yml`,
  and the #3068/#3071 stale-pin startup failures on these very
  files). No detector this runbook names can see their startup
  failures: the alert's `workflow_run` watch list arms for completed
  runs of watched names (and GitHub never starts the downstream run
  for a `startup_failure` source anyway - the same dead-arm evidence
  that forced the patrol shape), the patrol's burst projection
  filters to `pull_request_target` events, and the staleness table
  keys on `schedule:`-bearing files only, which an event-triggered
  workflow has none of. The class has a confirmed real-world
  instance: `feedback.yml` sat in continuous `startup_failure` from
  2026-08-26 through 2026-08-29 (29 runs, every PR closed in the
  window; `add-help-wanted.yml` and `label-helper.yml` carried the
  same stale `1a04a3fd` pin and failed the same way), found only by
  a chance agent audit 3.4 days after the first failed run (#3069
  fixed it).

  **Both halves are landed** (issue #4311): the
  `event-caller-failure-count` mode of
  `scripts/startup-failure-patrol.mjs` counts the window's
  `startup_failure` runs whose workflow name is in
  `EVENT_CALLER_WATCH_TABLE` (pure helpers in
  `scripts/lib/startup-failure-patrol.mjs`, pinned by
  `scripts/__tests__/startup-failure-patrol.test.mjs` and the
  in-process `scripts/__tests__/startup-failure-patrol-main.test.mjs`)
  - a page-walk of the repository-wide runs query over the
  `EVENT_CALLER_WINDOW_HOURS` window (default 26h) with BOTH window
  bounds server-side (`created=<since>..<until>`, the upper bound
  the walk's own clock - the console #26048 correction: an
  open-ended page serves the repository's NEWEST matching runs, so
  the founding Aug 26-29 window re-read by hand counted zero watched
  names for a window that held 29) with the name filter riding in
  the `--jq` projection (`buildEventCallerPageJq`, the same split
  the burst class uses; `?workflow_id=` would need one call per
  watched workflow), pagination keyed on each page's RAW run count
  (a full mixed page is the incident shape), a stop on the first
  partial page, and a fatal page-cap exhaustion (a truncated window
  must never read as a clean one - the same contract list-runs and
  the unvalidated walk carry) - printing `run_count=<N>` plus the
  status vocabulary line (`clean` / `detected` / `query_error`),
  exiting 0 whether the count is zero or non-zero (a non-zero count
  is the detected state - the alarm branch belongs to the caller)
  and 1 on a failed or unparsable query, a malformed window, or a
  page-cap-exhausted walk, so a dead or truncated query can never
  read as a clean window. The workflow half is landed too: the
  `Check for event-caller startup failures` step in
  `.github/workflows/startup-failure-patrol.yml` (Prevention spec
  18) runs on every patrol whose list step succeeded, dedups onto
  the stable tracker title `Workflow failure: event-triggered
  workflow failing at startup` through the tested `select-tracker`
  mode, and files on a detected window (concluding `success`; the
  `exit 1` is dropped, issue #4360). The watch table is pinned
  to the repository's workflow state in both directions by
  `scripts/__tests__/event-caller-watch-table-drift.test.mjs`: a
  deleted workflow file leaves a stale entry, and a sixth
  event-triggered infra-delegating caller that no other detector
  covers lands un-enumerated. The patrol's outcome record carries
  the measured verdict in its `event_caller_status`/
  `event_caller_run_count` legs and the arm's filing in its
  `event_caller_action` leg (the #4197/#4234 convention one window
  later; the summary step binds `EVENT_CALLER_STATUS`,
  `EVENT_CALLER_RUN_COUNT` and `EVENT_CALLER_ACTION` from the step's
  `id: event-caller` outputs). The by-hand backstop between patrol
  runs:

  ```bash
  REPOSITORY=kubestellar/console-kb node scripts/startup-failure-patrol.mjs event-caller-failure-count
  ```

  A non-zero count is the alarm: read the run's workflow name
  against `EVENT_CALLER_WATCH_TABLE`, open one of its run URLs from
  `gh api "repos/kubestellar/console-kb/actions/runs?status=startup_failure&created=<since>..<until>" --jq '.workflow_runs[] | select(.name as $n | ["Add Help Wanted Label","Assignment Helper","Copilot DCO","Feedback Wanted","Label Helper"] | index($n)) | [.id, .name, .created_at, .html_url] | @tsv'`
  (BOTH window bounds server-side, `<since>` = now minus the window
  hours and `<until>` = now, floored to the second - an open-ended
  `..*` upper bound serves the repository's newest matching runs,
  not the window's, so a by-hand historical re-read counted zero
  watched names for a window that held 29; walk
  `&page=<n>` while a page is full), and fix the caller's `uses:`
  pin or its callee contract (the
  #3069 shape: re-point the stale pin at a live commit of
  `kubestellar/infra`). A `startup_failure` run has no logs, so the
  evidence is the conclusion itself plus the caller's `uses:` line.
