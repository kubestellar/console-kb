/**
 * patrol-canary.mjs (lib half)
 *
 * Pure helpers for the liveness canary of the startup-failure patrol
 * (`.github/workflows/startup-failure-patrol.yml`) the CLI modes
 * `patrol-canary-run-count` / `patrol-canary-body` of
 * scripts/workflow-failure-notify.mjs implement: the patrol is the
 * ONLY detector for the correlated `pull_request_target`
 * `startup_failure` burst class
 * (runbooks/incident-response-scheduled-workflow-failure.md's
 * "Incident class" section; a `workflow_run`-triggered arm can never
 * observe a source run that concluded `startup_failure`), and the
 * patrol's own never-runs mode is invisible to every layer this
 * repository has:
 *
 *   - the alert workflow's gate reaches the patrol only through
 *     `failure AND schedule`, so a patrol run that merely fails is
 *     seen (it reds the alert) while a patrol that NEVER runs
 *     produces zero `workflow_run` events, zero gate evaluations and
 *     zero signal - and a healthy patrol never trips the gate either,
 *     so silence cannot distinguish alive-and-clean from dead (the
 *     runbook's spec 1 "Feedback loop into the alert" paragraph
 *     records this verbatim);
 *   - the alert canary (`lib/alert-canary.mjs`) counts the ALERT
 *     workflow's runs, not the patrol's (issue #4135: "the same
 *     liveness hole the canary closed for the alert itself, one
 *     workflow short").
 *
 * This module is the port of kubestellar/homebrew-tap's
 * patrol-canary modes (its finding #837, script-half PR #872) to this
 * repository's Node layout, mirroring the lib-module-plus-thin-CLI
 * convention `lib/alert-canary.mjs` established for the alert canary:
 * the pure functions are unit-testable in-process while the thin CLI
 * holds the process plumbing.
 *
 * No exporter, metrics backend, or off-box data flow: the callers
 * print stdout only. The URL helper builds the Actions API endpoint;
 * the caller decides how to fetch it (the CLI uses `gh api`,
 * overridable for tests).
 */

import { runCountStatus } from './run-count-status.mjs'

/**
 * The workflow file this canary watches: the startup-failure patrol
 * itself. Exported so tests and the runbook's spec can pin the one
 * file the canary must never silently drift away from (counting any
 * other workflow would report a healthy patrol while the patrol is
 * dead - the exact false negative this module exists to prevent; the
 * alert canary's ALERT_WORKFLOW_FILE carries the same rule for the
 * alert).
 */
export const PATROL_WORKFLOW_FILE = 'startup-failure-patrol.yml'

/** Default liveness window in hours. Any run of the patrol in the
 * window counts, whatever its conclusion: the patrol runs on a daily
 * cron (08:13 UTC), so 24h is one full slot plus slack for GitHub's
 * schedule jitter; a window materially longer than the cadence would
 * let a dead patrol coast on yesterday's run, a materially shorter
 * one false-alarm on ordinary jitter. */
export const DEFAULT_WINDOW_HOURS = 24

/**
 * The Actions API endpoint whose `.total_count` is the patrol's
 * in-window run count.
 *
 * Why the runs endpoint with `per_page=1` and a `created=` range, not
 * `gh run list --limit N`: the count must be the API's own
 * server-computed `total_count` for the window, not a count of the
 * runs a client happens to fetch (a fetched page is capped by
 * whatever limit fetched it, so counting it can only ever produce a
 * page count - the page-ceiling class the tap's #899 fix closed for
 * its canary-run-count, and the same mechanism the patrol's own
 * `list-runs` uses for its lookback, tap #846). The window is stated
 * once, server-side, in the `created=<since>..*` parameter, so no
 * client-side clock-skew filter has to agree with a server boundary.
 *
 * @param {string} repository - e.g. "kubestellar/console-kb"
 * @param {string} sinceIso - the window's lower bound, an ISO-8601
 *   UTC instant at second precision (windowCutoffIso's output in
 *   lib/alert-canary.mjs, reused by the CLI for both canaries so the
 *   two windows share one clock shape)
 * @returns {string} the endpoint path+query for `gh api`
 */
export function buildPatrolRunsUrl(repository, sinceIso) {
  return `repos/${repository}/actions/workflows/${PATROL_WORKFLOW_FILE}/runs?created=${sinceIso}..*&per_page=1`
}

/**
 * The liveness verdict from a measured patrol run count.
 *
 * `stale` is the canary's alarm condition - the *detected* state
 * (zero patrol runs in the window), not a canary failure - so the
 * count query maps it to exit 0 and the alarm logic (filing the
 * issue, exiting 1) is the workflow step's; `query_error` is a
 * failure of the canary's own query and must never read as a healthy
 * or a stale window. The classification rule is the shared
 * `lib/run-count-status.mjs` `runCountStatus` (the same rule the
 * alert canary's `canaryStatus` and the patrol's `patrolStatus`
 * apply: an empty or non-numeric count is a broken query result, not
 * a zero).
 *
 * @param {number|string} runCount - the measured count, or the literal
 *        string "unknown" when the query failed
 * @returns {'pass'|'stale'|'query_error'} the status vocabulary
 */
export function patrolCanaryStatus(runCount) {
  return runCountStatus(runCount, 'pass', 'stale')
}

/**
 * The canary's issue/comment body when the patrol has not run in the
 * window. Single line, matching the CLI mode's plain
 * `gh issue comment --body "$BODY"` / `gh issue create --body "$BODY"`
 * usage and mirroring the alert canary's `renderCanaryBody` shape,
 * with the failure-mode wording the PATROL can die of (a schedule
 * trigger, not the alert's `workflow_run` trigger: telling an
 * operator to check a `workflow_run.workflows` list the patrol does
 * not have would send them hunting for a trigger that cannot be the
 * cause).
 *
 * @param {object} args
 * @param {string} args.repository - e.g. "kubestellar/console-kb"
 * @param {string} [args.patrolWorkflowFile] - defaults to
 *        PATROL_WORKFLOW_FILE (the test seam for the pin that the
 *        default never silently changes)
 * @param {string} args.githubServerUrl - e.g. "https://github.com"
 * @param {string} args.canaryRunId - the canary's own run id
 * @param {string} [args.windowHours] - rendered into the body
 * @returns {string} the single-line body
 */
export function renderPatrolCanaryBody({
  repository,
  patrolWorkflowFile = PATROL_WORKFLOW_FILE,
  githubServerUrl,
  canaryRunId,
  windowHours = String(DEFAULT_WINDOW_HOURS),
}) {
  return (
    `No run of \`${patrolWorkflowFile}\` in the last ${windowHours}h, so the ` +
    '`pull_request_target` `startup_failure` burst class is unwatched - the ' +
    'patrol is the only detector for it (a workflow-run-triggered arm can ' +
    'never observe a `startup_failure` source run). It may be disabled (60 days of ' +
    'repository inactivity, or manually in the Actions UI), have a broken or ' +
    'renamed `schedule:` trigger, or the cron offset may have drifted past ' +
    'the window. Check ' +
    `${githubServerUrl}/${repository}/actions/workflows/${patrolWorkflowFile} ` +
    'and see runbooks/incident-response-scheduled-workflow-failure.md. Canary ' +
    `run: ${githubServerUrl}/${repository}/actions/runs/${canaryRunId}\n`
  )
}
