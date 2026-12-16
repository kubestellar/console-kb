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
 * @returns {Record<string, string|number>} the bounded record
 */
export function buildCanarySummaryRecord({
  status,
  runCount,
  windowHours = DEFAULT_WINDOW_HOURS,
  action = 'unknown',
  patrolLiveness = 'unknown',
  scheduledStaleness = 'unknown',
} = {}) {
  return {
    level: status === 'query_error' ? 'error' : 'info',
    status,
    run_count: String(runCount),
    patrol_liveness: String(patrolLiveness),
    scheduled_staleness: String(scheduledStaleness),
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
 *   would have refused its own record); with any other pair of legs
 *   it is a crossed binding.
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
 * @returns {boolean} true when the pair coheres (or the status is
 *          outside this check's vocabulary)
 */
export function canaryActionCoheres({
  status,
  action,
  patrolLiveness = 'unknown',
  scheduledStaleness = 'unknown',
} = {}) {
  if (action === 'unknown') return true
  if (status === 'pass') {
    if (action === 'none' || action === 'skipped') return true
    // A filing on a pass status is the patrol window's or the
    // scheduled-set window's alarm; only those steps' detected
    // states can have written it.
    return patrolLiveness === 'failure' || scheduledStaleness === 'failure'
  }
  if (status === 'stale') {
    return action === 'issue' || action === 'comment'
  }
  if (status === 'query_error') {
    return action === 'unknown' || action === 'skipped'
  }
  return true
}
