/**
 * alert-canary.mjs (lib half)
 *
 * Pure window-math and rendering helpers for the liveness canary of
 * `.github/workflows/scheduled-workflow-failure-issue.yml` ("Open Issue
 * on Scheduled Workflow Failure") this module's callers implement: that
 * alert workflow is the only automated detector for a job-level
 * `failure` of every workflow in
 * runbooks/incident-response-scheduled-workflow-failure.md's Scope
 * table, and its own never-runs mode (disabled by 60 days of
 * repository inactivity, a broken `on.workflow_run.workflows` list, a
 * watch-list name that no longer matches a workflow's `name:`) is
 * invisible to every layer this repository has, including the alert
 * itself: a `workflow_run`-triggered arm only fires when a source run
 * completes, so zero source runs means zero signal, forever. The
 * runbook records the gap ("if it ever stops running, every protection
 * above disappears quietly" - the fallback is a manual history check)
 * and both sibling repositories already run this canary
 * (kubestellar/homebrew-tap `.github/workflows/alert-canary.yml`, and
 * kubestellar/kubestellar-mcp `.github/workflows/alert-canary.yml`).
 *
 * Why a count, not a conclusion: the alert workflow's runs are
 * overwhelmingly `skipped` (its `if:` gate rejects the vast majority of
 * source completions), so "did it run" cannot be answered from any
 * conclusion filter. `gh run list --workflow <file> --limit 100
 * --json createdAt` plus a client-side window count answers it for any
 * cadence: any run in the window, whatever its conclusion, proves the
 * trigger is alive.
 *
 * The HEALTH question is the second blind spot this module closes
 * (issue #4268): liveness counts conclusions-free, so an alert stuck
 * at 100% `failure` reads `run_count=100, status: pass` while every
 * protection it verifies is offline. `healthJq`/`buildHealthArgv`
 * count `failure`/`startup_failure` conclusions inside the same
 * window, `alertHealthStatus` classifies the pair (an empty window is
 * the LIVENESS step's alarm, not this mode's), and
 * `renderAlertHealthBody` carries the job-level failure-mode wording
 * a failing alert dies of - never the never-runs modes the liveness
 * body already names.
 *
 * This file mirrors the lib-module-plus-thin-CLI convention
 * `workflow-failure-notify.mjs`/`lib/workflow-failure-notify.mjs`
 * established for the alert workflow itself: the pure functions are
 * unit-testable in-process (issue #3398 class) while the thin CLI in
 * scripts/workflow-failure-notify.mjs holds the process plumbing.
 *
 * No exporter, metrics backend, or off-box data flow: the callers print
 * stdout only. The query helper builds argv; the caller decides how to
 * run it (the CLI uses `gh`, overridable for tests).
 */

import { runCountStatus } from './run-count-status.mjs'

/**
 * The workflow file the canary watches: the alert workflow itself.
 * Exported so tests and the runbook's spec can pin the one file the
 * canary must never silently drift away from (watching any other
 * workflow would report a healthy alert while the alert is dead - the
 * exact false negative this module exists to prevent).
 */
export const ALERT_WORKFLOW_FILE = 'scheduled-workflow-failure-issue.yml'

/** Default liveness window in hours. Any run of the alert workflow in
 * the window counts, whatever its conclusion: the alert triggers on
 * `workflow_run` events, which fire at high frequency in this
 * repository (tens of runs a day), so 24h is generous while still
 * being short enough that a dead trigger is caught the same day. */
export const DEFAULT_WINDOW_HOURS = 24

/**
 * The `--jq` projection for the `gh run list` query: a single integer,
 * the count of runs whose `createdAt` falls inside the window (a run
 * older than `sinceIso` does not count, whatever its position in the
 * newest-`--limit` page). Server-side projection keeps the child's
 * stdout to one line regardless of how many runs the window holds (the
 * raw 100-run page is megabytes against a number; see the patrol's
 * #4049 maxBuffer class).
 *
 * The window comparison is load-bearing (#4077): without it the count
 * is the newest page's length and reads 100 for any workflow with 100
 * historical runs, alive or dead, so the canary can never see the
 * never-runs modes it exists for. `sinceIso` must come from
 * `windowCutoffIso` (second precision, no milliseconds) so the string
 * comparison against gh's `createdAt` values cannot mis-order.
 *
 * @param {string} sinceIso - the window's lower bound, an ISO-8601
 *   UTC instant at second precision (windowCutoffIso's output)
 * @returns {string} the jq expression
 */
export function countJq(sinceIso) {
  return `[.[] | select(.createdAt >= "${sinceIso}")] | length`
}

/**
 * Builds the `gh run list` argv for the canary's count query.
 *
 * @param {string} repository - e.g. "kubestellar/console-kb"
 * @param {string} [sinceIso] - the window's lower bound; REQUIRED for
 *   a meaningful liveness count. When omitted the argv keeps the old
 *   windowless projection (`. | length`) purely for backward
 *   compatibility with existing callers; every liveness caller must
 *   pass `windowCutoffIso`'s output or the count cannot go false.
 * @param {string} [workflowFile] - defaults to ALERT_WORKFLOW_FILE
 * @param {number} [limit] - the `--limit` ceiling (default 100)
 * @returns {string[]} the argv, with the `gh` binary as argv[0]
 */
export function buildCountArgv(repository, sinceIso, workflowFile = ALERT_WORKFLOW_FILE, limit = 100) {
  return [
    'gh',
    'run',
    'list',
    '--repo',
    repository,
    '--workflow',
    workflowFile,
    '--limit',
    String(limit),
    '--json',
    'createdAt',
    '--jq',
    sinceIso === undefined ? '. | length' : countJq(sinceIso),
  ]
}

/**
 * The `--jq` projection for the health query: a single `failure/total`
 * pair, the counts of runs whose conclusion is `failure` or
 * `startup_failure` and of all runs in the window.
 *
 * The health question is a DIFFERENT question from the liveness one
 * (`countJq`): liveness asks "did the alert run at all" and cannot
 * filter on conclusion (the alert's runs are overwhelmingly
 * `skipped`, so a conclusion filter cannot answer it), while health
 * asks "of the runs the liveness window already counted, how many
 * concluded failing". The window comparison is the same load-bearing
 * `>=` boundary `countJq` carries (#4077): without it the count is
 * the newest page's and a workflow with 100 historical failures reads
 * `total=100` forever, alive or dead.
 *
 * `startup_failure` is counted alongside `failure` because it is the
 * other mode the alert's own job gate can never report for itself
 * (a `workflow_run` arm never fires for a source run that failed at
 * startup - the runbook's dead-arm record), and because a run stuck
 * at `startup_failure` still produces fresh `createdAt` values that
 * keep the LIVENESS count non-zero: the exact combination where the
 * existing canary reads `run_count=100, status: pass` while every
 * protection it verifies is offline.
 *
 * Output contract: one line `<failures>/<total>`, both integers, so
 * the CLI's single-output contract (one line the alarm branch
 * consumes) holds for both counts.
 *
 * @param {string} sinceIso - the window's lower bound, an ISO-8601
 *   UTC instant at second precision (windowCutoffIso's output)
 * @returns {string} the jq expression
 */
export function healthJq(sinceIso) {
  return (
    `[.[] | select(.createdAt >= "${sinceIso}")] ` +
    'as $w | ([($w[] | select(.conclusion == "failure" or .conclusion == "startup_failure"))] | length | tostring) ' +
    '+ "/" + ($w | length | tostring)'
  )
}

/**
 * Builds the `gh run list` argv for the canary's health query.
 *
 * Same shape as {@link buildCountArgv} (server-side projection, the
 * same limit ceiling) but reading `conclusion` instead of `createdAt`
 * alone: the projection needs both fields to count failures inside
 * the window and the window's total.
 *
 * @param {string} repository - e.g. "kubestellar/console-kb"
 * @param {string} sinceIso - the window's lower bound, REQUIRED (the
 *   health question is meaningless without a window; there is no
 *   windowless backward-compat arm here because no caller predates
 *   the window - the #4077 lesson landed with the liveness twin)
 * @param {string} [workflowFile] - defaults to ALERT_WORKFLOW_FILE
 * @param {number} [limit] - the `--limit` ceiling (default 100)
 * @returns {string[]} the argv, with the `gh` binary as argv[0]
 */
export function buildHealthArgv(repository, sinceIso, workflowFile = ALERT_WORKFLOW_FILE, limit = 100) {
  return [
    'gh',
    'run',
    'list',
    '--repo',
    repository,
    '--workflow',
    workflowFile,
    '--limit',
    String(limit),
    '--json',
    'createdAt,conclusion',
    '--jq',
    healthJq(sinceIso),
  ]
}

/**
 * The ISO-8601 instant `windowHours` before `now`, truncated to whole
 * seconds (GitHub's `createdAt` values carry no sub-second precision
 * for workflow runs, and string comparison against a longer timestamp
 * would mis-order: `"2026-12-06T06:38:13.5Z"` compares greater than
 * `"2026-12-06T06:38:13Z"` for every prefix-equal pair, so a
 * boundary run counted by `>=` on one side would be dropped on the
 * other). String arithmetic, never a real Date parse of the boundary.
 *
 * @param {number} windowHours
 * @param {Date} [now] - test seam; defaults to the real clock
 * @returns {string} ISO-8601 UTC instant, second precision
 */
export function windowCutoffIso(windowHours, now = new Date()) {
  const ms = now.getTime() - windowHours * 3_600_000
  return new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z')
}

/**
 * The liveness verdict from a measured run count.
 *
 * `stale` is the canary's alarm condition - the *detected* state, not
 * a canary failure - so it maps to exit 0 for the count step itself
 * (the alarm logic, filing the issue, is the caller's); `query_error`
 * is a failure of the canary's own query and must never read as a
 * healthy or a stale window.
 *
 * The classification rule lives in `lib/run-count-status.mjs`'s
 * `runCountStatus` (shared with the startup-failure patrol's
 * `patrolStatus`, whose detected state `burst` is what a positive
 * count maps to): an empty or non-numeric count is a broken query
 * result, not a zero - only a well-formed 0 may read as `stale`.
 *
 * @param {number|string} runCount - the measured count, or the literal
 *        string "unknown" when the query failed
 * @returns {'pass'|'stale'|'query_error'} the status vocabulary
 */
export function canaryStatus(runCount) {
  return runCountStatus(runCount, 'pass', 'stale')
}

/**
 * The health verdict from a measured failure count over the window's
 * run total: the second question the canary asks about the alert
 * workflow, after the liveness one `canaryStatus` answers.
 *
 * The polarity split with `canaryStatus` is load-bearing:
 *   - `failing` is the DETECTED state (at least one alert run in the
 *     window concluded `failure`/`startup_failure`) - the alarm the
 *     health step files, not a canary failure - so it maps to exit 0
 *     for the count step itself;
 *   - `pass` means every in-window run concluded green or skipped
 *     (the alert's healthy shape: its `if:` gate skips the vast
 *     majority of source completions, so `skipped` is the healthy
 *     conclusion, not a failing one);
 *   - an EMPTY window (total 0) is `pass` here, not this mode's
 *     alarm: zero runs at all is the LIVENESS question's detected
 *     state, and the existing `Check alert workflow ran in last 24h`
 *     step owns it - a health alarm on an empty window would double-
 *     file that step's tracker with different wording;
 *   - `query_error` is the canary's own query failing and must never
 *     read as a pass or a failing window (the same rule every
 *     detector record in this repository carries).
 *
 * @param {number|string} failureCount - the measured count of
 *        `failure`/`startup_failure` conclusions in the window
 * @param {number|string} totalRuns - the window's total run count
 * @returns {'pass'|'failing'|'query_error'} the status vocabulary
 */
export function alertHealthStatus(failureCount, totalRuns) {
  const failures = Number(failureCount)
  const total = Number(totalRuns)
  // The literal failed-query marker or a non-numeric value is a
  // broken query result, not a zero: only a well-formed pair may read
  // as a verdict (the runCountStatus rule, applied to both legs -
  // either one unparsable makes the pair unparsable).
  if (
    failureCount === 'unknown' ||
    totalRuns === 'unknown' ||
    failureCount === '' ||
    totalRuns === '' ||
    failureCount === undefined ||
    totalRuns === undefined ||
    failureCount === null ||
    totalRuns === null
  ) {
    return 'query_error'
  }
  if (!Number.isFinite(failures) || !Number.isFinite(total)) return 'query_error'
  if (failures < 0 || total < 0) return 'query_error'
  return failures > 0 ? 'failing' : 'pass'
}

/**
 * The canary's issue/comment body when the alert workflow's own runs
 * are FAILING (the health mode's alarm; the mirror of
 * {@link renderCanaryBody}'s never-runs alarm). Single line, the same
 * plain `--body` usage shape, with the failure-mode wording a FAILING
 * alert dies of: not the never-runs modes (disabled, broken trigger
 * list) but the job-level ones (a failing step after the gate
 * selected a source run - `npm ci`, the dedup query's exit-1, the
 * `gh issue create` call - or a `startup_failure` of the alert's own
 * file). Naming the never-runs modes here would send an operator
 * hunting for a trigger that is provably alive: the liveness step
 * counted these runs.
 *
 * @param {object} args
 * @param {string} args.repository - e.g. "kubestellar/console-kb"
 * @param {string} [args.workflowFile] - defaults to ALERT_WORKFLOW_FILE
 * @param {string} args.githubServerUrl - e.g. "https://github.com"
 * @param {string} args.canaryRunId - the canary's own run id
 * @param {string} args.windowHours - rendered into the body
 * @param {string} args.failureCount - the measured failing count
 * @param {string} args.totalRuns - the window's total run count
 * @returns {string} the single-line body
 */
export function renderAlertHealthBody({
  repository,
  workflowFile = ALERT_WORKFLOW_FILE,
  githubServerUrl,
  canaryRunId,
  windowHours,
  failureCount,
  totalRuns,
}) {
  return (
    `${failureCount} of the alert workflow's last ${totalRuns} run(s) in the ` +
    `last ${windowHours}h concluded \`failure\`/\`startup_failure\`, so the alert ` +
    'is running but NOT filing: every job-level failure alert it owes the ' +
    'watched workflows is offline while its runs still count as liveness. ' +
    'The alert cannot watch itself (the self-listing boundary), the patrol ' +
    'scopes to `pull_request_target` `startup_failure` bursts, and the ' +
    'scheduled-set staleness watch reads only run age - a failing run keeps ' +
    `a fresh timestamp. Check ${githubServerUrl}/${repository}/actions/workflows/${workflowFile} ` +
    'for the failing run\'s log (commonly a failed `npm ci`, the dedup ' +
    'query\'s dead-query exit 1, or the `gh issue create` call) and see ' +
    'runbooks/incident-response-scheduled-workflow-failure.md. Canary ' +
    `run: ${githubServerUrl}/${repository}/actions/runs/${canaryRunId}\n`
  )
}

/**
 * The canary's issue/comment body when the alert workflow has not run
 * in the window. Single line, matching the CLI modes' plain
 * `gh issue comment --body "$BODY"` / `gh issue create --body "$BODY"`
 * usage, and mirroring the sibling repos' canary-body wording: the
 * disabled/broken-trigger failure modes it names are exactly the three
 * a `workflow_run`-gated watch can die of.
 *
 * @param {object} args
 * @param {string} args.repository - e.g. "kubestellar/console-kb"
 * @param {string} [args.workflowFile] - defaults to ALERT_WORKFLOW_FILE
 * @param {string} args.githubServerUrl - e.g. "https://github.com"
 * @param {string} args.canaryRunId - the canary's own run id
 * @param {string} args.windowHours - rendered into the body
 * @returns {string} the single-line body
 */
export function renderCanaryBody({
  repository,
  workflowFile = ALERT_WORKFLOW_FILE,
  githubServerUrl,
  canaryRunId,
  windowHours,
}) {
  return (
    `No run of \`${workflowFile}\` in the last ${windowHours}h, so every ` +
    'job-level failure alert it files is offline: a `workflow_run`-triggered ' +
    'arm only fires when a source run completes, so a dead alert means dead ' +
    'coverage with no other signal. It may be disabled (60 days of repository ' +
    'inactivity), have a broken `on.workflow_run.workflows` list, or a ' +
    'watch-list name that no longer matches a workflow’s `name:`. Check ' +
    `${githubServerUrl}/${repository}/actions/workflows/${workflowFile} and ` +
    'see runbooks/incident-response-scheduled-workflow-failure.md. Canary ' +
    `run: ${githubServerUrl}/${repository}/actions/runs/${canaryRunId}\n`
  )
}

/**
 * The step-outcome vocabulary the record's `patrol_liveness` leg
 * accepts: the four conclusions an Actions step's `outcome` context
 * can carry, plus the literal `unknown` for an unbound leg.
 *
 * `PATROL_LIVENESS` is the canary's SECOND detector window - the
 * patrol-liveness step's outcome (the patrol is the only detector for
 * the `pull_request_target` startup_failure burst class, and the kb
 * canary is the only detector for the patrol's own never-runs mode;
 * spec 10). The record's `status`/`run_count` legs describe only the
 * FIRST window (the alert workflow's liveness), so without a
 * `patrol_liveness` leg a canary run whose patrol-liveness step
 * detected a dead patrol (that step files its tracker and exits 1)
 * still emits `{"status":"pass",...}` - a detected window reading as
 * a clean canary in the one grep-able line, the exact shape the
 * tap's issue #978 filed for its four-window record and the console
 * #25736 class closed for the stuck legs.
 *
 * `failure` is the patrol-liveness step's DETECTED state (the alarm
 * it filed), not a canary-record error - the same distinction the
 * record's own `stale` status carries; the leg's vocabulary never
 * theless names it plainly because a reader must be able to tell a
 * detected patrol window from a skipped or dead one.
 */
export const PATROL_LIVENESS_VOCABULARY = [
  'success',
  'failure',
  'skipped',
  'cancelled',
  'unknown',
]

/**
 * Validates the `patrol_liveness` leg's value against
 * {@link PATROL_LIVENESS_VOCABULARY}. An out-of-vocabulary value is a
 * caller bug (a mis-bound env var), and the record must not silently
 * carry it as though it were measured - the same fail-fast contract
 * the CLI's `CANARY_STATUS` handling carries for unexpected values.
 *
 * @param {string} value - the raw `PATROL_LIVENESS` env value, or
 *        "unknown" when unbound
 * @returns {boolean} true when the value is in the vocabulary
 */
export function isPatrolLivenessValue(value) {
  return PATROL_LIVENESS_VOCABULARY.includes(value)
}

/**
 * The action vocabulary the record's run-wide `action` leg accepts
 * (issue #4249's fold, the #4238 `PATROL_ACTION` class ported to the
 * canary's own record): what the canary run DID about the windows it
 * measured.
 *
 * The members name the workflow's own writing sites (plus the two
 * reserved words the sibling vocabularies carry):
 *
 * - `none` - the measured did-nothing word. The alert-liveness and
 *   patrol-liveness pass arms write it to `$GITHUB_OUTPUT` in the
 *   workflow half specced in the fold comment on the tracker: no
 *   arm writes it today, so the leg reads the honest `unknown` on
 *   every green run until that half lands (the vocabulary ships the
 *   word ahead of the write, so the day the `canary_action=none`
 *   line lands the guard already accepts it - the tap #1029
 *   sequence's rule).
 * - `issue` / `comment` - the alarm branches' two filings (an open
 *   tracker gets the comment, no tracker gets the issue), written
 *   ahead of the `gh` call each precedes so the write always
 *   survives a filing failure.
 * - `skipped` - the alarm-steps-skipped-after-a-dead-query state the
 *   mode's contract has documented since spec 12 (the tap
 *   vocabulary's fifth member, same shape here): no arm writes it
 *   today; reserved so a future dead-query arm is never refused.
 * - `unknown` - the absent-measurement default, never `none`: an
 *   unbound leg is unmeasured, not a measured did-nothing.
 *
 * A value outside the set is a caller bug (a typo'd binding), and
 * the CLI's `canary-summary` mode fails fast on it rather than
 * letting it ride the record as though it were measured - the same
 * contract `isPatrolLivenessValue` carries for the second window's
 * outcome leg.
 */
export const CANARY_ACTION_VOCABULARY = [
  'none',
  'issue',
  'comment',
  'skipped',
  'unknown',
]

/**
 * Validates the run-wide `action` leg's value against
 * {@link CANARY_ACTION_VOCABULARY}. An out-of-vocabulary value is a
 * caller bug (a mis-bound env var), and the record must not silently
 * carry it as though it were measured - the same fail-fast contract
 * `isPatrolLivenessValue` carries for the `patrol_liveness` leg.
 *
 * @param {string} value - the raw `CANARY_ACTION` env value, or
 *        "unknown" when unbound
 * @returns {boolean} true when the value is in the vocabulary
 */
export function isCanaryActionValue(value) {
  return CANARY_ACTION_VOCABULARY.includes(value)
}

/**
 * The canary run's bounded outcome record, the shape the CLI's
 * `canary-summary` mode emits through `log.summary` and the
 * `$GITHUB_STEP_SUMMARY` table.
 *
 * Mirrors `lib/startup-failure-patrol.mjs`'s `buildPatrolSummaryRecord`
 * (spec 8's "Write patrol outcome record" step) with the canary's own
 * vocabulary swapped in: the canary is the alerting layer's own
 * watchdog, and its run leaves nothing grep-able on any exit path
 * without it - a green window, a detected stale alert/patrol (the
 * alarm branch files an issue and exits 1), and a dead query are
 * indistinguishable from the job log alone.
 *
 * `run_count` keeps its caller-given form: the literal string
 * "unknown" after a failed query must never be read as a clean zero
 * by anything parsing the record numerically, so the value is forced
 * through `String(...)` rather than `Number(...)` - the same rule
 * `buildPatrolSummaryRecord`'s `run_count` carries.
 *
 * `patrol_liveness` (the second detector window's leg, the tap #978
 * shape) defaults to the literal "unknown" when not given - never
 * "success" - so an absent measurement reads as unmeasured, never as
 * measured-clean (a future workflow edit that drops the binding must
 * surface as `unknown`, not silently convert every canary run into
 * an all-clear for the patrol window).
 *
 * @param {object} options
 * @param {'pass'|'stale'|'query_error'} options.status - from
 *        {@link canaryStatus} (the record's caller derives it from the
 *        count step's outcome the same way the patrol's summary step
 *        derives `PATROL_STATUS` from the list step's outcome)
 * @param {string} options.runCount - the count step's output, or the
 *        literal "unknown" after a failed query
 * @param {number} [options.windowHours] - the window the count was
 *        measured over (default 24, `DEFAULT_WINDOW_HOURS`)
 * @param {string} [options.action] - what the canary did about the
 *        window ("none" for a pass, "comment" or "issue" when the
 *        alarm branch filed or commented, "skipped" when the alarm
 *        steps were skipped after a query error); defaults to
 *        "unknown"
 * @param {string} [options.patrolLiveness] - the patrol-liveness
 *        step's outcome ("success"/"failure"/"skipped"/"cancelled"),
 *        or the literal "unknown" when the step did not run or the
 *        caller bound nothing; defaults to "unknown"
 * @param {string} [options.scheduledStaleness] - the
 *        scheduled-staleness step's outcome (issue #4256's third
 *        detector window: "success" for a clean cadence window,
 *        "failure" for the detected-overdue alarm, plus the step-
 *        outcome set), or the literal "unknown" when the step did not
 *        run; defaults to "unknown" - the same absent-measurement
 *        polarity patrol_liveness carries
 * @param {string} [options.patrolRunCount] - the patrol-liveness
 *        step's published count (issue #4299's magnitude half: the
 *        patrol window's `run_count` output, the number the step
 *        already writes to `$GITHUB_OUTPUT`), or the literal
 *        "unknown" when the step did not run, its query died before
 *        the write, or the caller bound nothing; defaults to
 *        "unknown" - the same absent-measurement polarity
 *        `patrol_liveness` carries, so a verdict without its
 *        magnitude reads as unmeasured rather than as a clean zero
 * @param {string} [options.lateCount] - the scheduled-staleness
 *        step's published count (the number of overdue workflows the
 *        third window measured, its `late_count` output), or the
 *        literal "unknown" on the same three absent paths; defaults
 *        to "unknown" - the same polarity
 * @param {string} [options.alertHealth] - the alert-health step's
 *        outcome (spec 16, the fourth writer of a filing on a
 *        pass-status run; its detected `failure` skips the two later
 *        windows, so the wired record of its detection is the pair
 *        the coherence guard conditions on), or the literal
 *        "unknown" when the step did not run or the caller bound
 *        nothing; defaults to "unknown" - the same absent-measurement
 *        polarity every outcome leg carries
 * @param {string} [options.alertFailureCount] - the alert-health
 *        step's published failing count (the fourth window's
 *        magnitude: how many of the alert workflow's in-window runs
 *        concluded `failure`/`startup_failure`, the step's
 *        `failure_count` output), or the literal "unknown" on the
 *        same absent paths the other magnitude legs take; defaults
 *        to "unknown" - issue #4299's polarity one window later, so
 *        the health verdict's numerator does not die in the step log
 * @param {string} [options.alertTotalRuns] - the alert-health step's
 *        published window total (the same window's `total` output,
 *        the verdict's denominator), or the literal "unknown" on the
 *        same absent paths; defaults to "unknown" - the pair
 *        `failure_count=0, total=0` (an empty window, the liveness
 *        step's alarm) must stay distinguishable from
 *        `failure_count=0, total=100` (a measured-clean fleet)
 * @returns {Record<string, string|number>} the bounded record
 */
export function buildCanarySummaryRecord({
  status,
  runCount,
  windowHours = DEFAULT_WINDOW_HOURS,
  action = 'unknown',
  patrolLiveness = 'unknown',
  scheduledStaleness = 'unknown',
  patrolRunCount = 'unknown',
  lateCount = 'unknown',
  alertHealth = 'unknown',
  alertFailureCount = 'unknown',
  alertTotalRuns = 'unknown',
} = {}) {
  return {
    level: status === 'query_error' ? 'error' : 'info',
    status,
    run_count: String(runCount),
    patrol_liveness: String(patrolLiveness),
    scheduled_staleness: String(scheduledStaleness),
    late_count: String(lateCount),
    patrol_run_count: String(patrolRunCount),
    alert_health: String(alertHealth),
    alert_failure_count: String(alertFailureCount),
    alert_total_runs: String(alertTotalRuns),
    window_hours: windowHours,
    action,
  }
}

/**
 * The (record key, table label) pairs the canary's step-summary table
 * and the `alert-canary-summary` KNOWN_EVENTS entry render, in table
 * order. Lives beside the record builder (the
 * `PATROL_SUMMARY_ROWS` / `AUDIT_SUMMARY_ROWS` convention) so the
 * in-process table the CLI appends and the registry-driven table
 * `render-ci-step-summary.mjs` posts from a tee'd log cannot drift
 * apart.
 */
export const CANARY_SUMMARY_ROWS = [
  ['status', 'Status'],
  ['run_count', 'Runs in window'],
  ['patrol_liveness', 'Patrol liveness'],
  ['scheduled_staleness', 'Scheduled-set staleness'],
  ['late_count', 'Overdue workflows'],
  ['patrol_run_count', 'Patrol runs in window'],
  ['alert_health', 'Alert health'],
  ['alert_failure_count', 'Alert runs failing'],
  ['alert_total_runs', 'Alert runs in window'],
  ['window_hours', 'Window (h)'],
  ['action', 'Action'],
]

/**
 * Whether the run-wide `action` leg coheres with the record's
 * `status` (and, for the pairs that need them, the `patrol_liveness`
 * and `scheduled_staleness` legs): the status/action pair check the
 * #4238 `PATROL_ACTION` guard established, keyed on the canary
 * workflow's OWN step gating so every pair a wired run can produce
 * passes and every pair it cannot is refused (issue #4249's fold).
 *
 * The gating that decides each arm (verified on
 * `.github/workflows/alert-canary.yml`):
 *
 * - the alert-liveness step runs first; a `pass` status means its
 *   window measured runs and its alarm branch never ran, so the
 *   only writers a pass run can reach are the pass arm's `none`
 *   (workflow half pending) and - because the patrol-liveness and
 *   scheduled-staleness steps run AFTER a successful alert step and
 *   their alarms fire independently - a filing written by EITHER
 *   window's alarm while the alert window stayed green. A filing
 *   action on a pass status is therefore coherent ONLY with
 *   `patrol_liveness: failure` (that step's detected state) OR
 *   `scheduled_staleness: failure` (the third detector window's,
 *   issue #4256 - the landing missed the pair's conditioning when
 *   it widened the record, so the first real staleness detection
 *   would have refused its own record) OR `alert_health: failure`
 *   (the alert-health step's detected state, spec 16 - its alarm
 *   runs SECOND of the four writers, before patrol-liveness and
 *   scheduled-staleness, so its exit 1 skips both later windows and
 *   the wired record of its detection reads both liveness legs
 *   `skipped`; without the third conditioning the first real health
 *   detection's own record was refused with no emission); with any
 *   other tuple of legs it is a crossed binding.
 * - a `stale` status means the alert window measured zero runs and
 *   its alarm branch ran to its write (the write precedes the `gh`
 *   call it precedes, so it always lands), so `none` and `skipped`
 *   are the invisible-filing shape - a run that filed reading as an
 *   idle run in the one grep-able line.
 * - a `query_error` status means the alert step died at its count
 *   query before any alarm branch; GitHub Actions then SKIPS the
 *   patrol-liveness step (no `if:` gate on it), so nothing in the
 *   run could have filed and only the absent/reserved words are
 *   coherent.
 * - an `unknown` action keeps every status (the one-sided rule
 *   every sibling coherence guard carries: a by-hand run that binds
 *   nothing is unmeasured, not wrong).
 * - a status outside the pass/stale/query_error vocabulary is not
 *   this check's to judge: the CLI's existing contract passes it
 *   through to the record and exits 1 after the emission, and the
 *   coherence check returns true so that behavior is unchanged.
 *
 * @param {object} options
 * @param {string} options.status - the record's status leg
 *        (`CANARY_STATUS`)
 * @param {string} options.action - the run-wide action leg
 *        (`CANARY_ACTION`), already validated against
 *        {@link CANARY_ACTION_VOCABULARY}
 * @param {string} [options.patrolLiveness] - the second window's
 *        outcome leg, for the pass+filing pair's conditioning
 * @param {string} [options.scheduledStaleness] - the third window's
 *        outcome leg (issue #4256), for the same pair's
 *        conditioning: `failure` is that step's detected state, the
 *        other writer of a filing on a pass status
 * @param {string} [options.alertHealth] - the alert-health step's
 *        outcome leg (spec 16, issue #4268's step), for the same
 *        pair's conditioning: `failure` is that step's detected
 *        state, the third writer of a filing on a pass status - and
 *        the only one whose detection skips BOTH later windows (it
 *        runs second of the four writers), so its coherent pair is
 *        the both-skipped tuple no other writer can produce
 * @returns {boolean} true when the pair coheres (or the status is
 *          outside this check's vocabulary)
 */
export function canaryActionCoheres({
  status,
  action,
  patrolLiveness = 'unknown',
  scheduledStaleness = 'unknown',
  alertHealth = 'unknown',
} = {}) {
  if (action === 'unknown') return true
  if (status === 'pass') {
    if (action === 'none' || action === 'skipped') return true
    // A filing on a pass status is the patrol window's, the
    // scheduled-set window's or the health window's alarm; only
    // those steps' detected states can have written it.
    return (
      patrolLiveness === 'failure' ||
      scheduledStaleness === 'failure' ||
      alertHealth === 'failure'
    )
  }
  if (status === 'stale') {
    return action === 'issue' || action === 'comment'
  }
  if (status === 'query_error') {
    return action === 'unknown' || action === 'skipped'
  }
  return true
}
