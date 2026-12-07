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
 * @param {number|string} runCount - the measured count, or the literal
 *        string "unknown" when the query failed
 * @returns {'pass'|'stale'|'query_error'} the status vocabulary
 */
export function canaryStatus(runCount) {
  if (runCount === 'unknown') return 'query_error'
  const n = Number(runCount)
  // An empty or non-numeric count is a broken query result, not a zero:
  // only a well-formed 0 may read as `stale` (the detected state), so a
  // malformed value can never pass through as a clean window.
  if (runCount === '' || runCount === undefined || runCount === null) return 'query_error'
  if (!Number.isFinite(n) || n < 0) return 'query_error'
  return n > 0 ? 'pass' : 'stale'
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
