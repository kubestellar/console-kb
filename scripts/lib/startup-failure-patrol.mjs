/**
 * startup-failure-patrol.mjs (lib half)
 *
 * Pure query-shaping, filtering and rendering helpers for the
 * Actions-API `startup_failure` patrol the runbook's spec 1
 * ("Prevention (specs tracked, not implemented)", from #3980)
 * proposes: the only viable detector for the correlated
 * `pull_request_target` `startup_failure` burst class documented in
 * runbooks/incident-response-scheduled-workflow-failure.md.
 *
 * Why a patrol at all: a `workflow_run`-triggered arm can never observe
 * a source run that concluded `startup_failure` — GitHub does not start
 * the downstream run for such a source (proven in
 * kubestellar/console-kb#3980, re-verified 2026-12-04) — so
 * .github/workflows/scheduled-workflow-failure-issue.yml cannot be
 * extended to cover the burst class. The only working detection shape
 * is a scheduled workflow querying the Actions API over a lookback
 * window; that workflow (spec 1, unlanded) calls this module.
 *
 * This file mirrors the lib-module-plus-thin-CLI convention
 * `workflow-failure-notify.mjs`/`lib/workflow-failure-notify.mjs`
 * established for the alert workflow: the pure functions are
 * unit-testable in-process (issue #3398 class) while the thin CLI in
 * scripts/startup-failure-patrol.mjs holds the process plumbing.
 *
 * No exporter, metrics backend, or off-box data flow: the callers print
 * stdout only. The query helper builds a URL; the caller decides how to
 * fetch it (the CLI uses `gh api`, overridable for tests).
 */

/** Runs the Actions API will return per page (the API's maximum). */
export const PER_PAGE = 100

/** Sanity cap on pagination so a pathological result set cannot loop a
 * scheduled job forever (tap #846: the 2026-12-04/05 burst put 107
 * in-window runs in one repository alone). */
export const MAX_PAGES = 10

/** Default lookback window in hours: slightly more than a day so a
 * daily patrol never misses a burst that straddles two patrol runs. */
export const DEFAULT_LOOKBACK_HOURS = 26

/** The burst class the patrol scopes to: only `pull_request_target`
 * runs. Ordinary scheduled or push startup failures are the alert
 * workflow's own (live) coverage question, not this patrol's. */
export const PATROL_EVENT = 'pull_request_target'

/**
 * Builds the Actions API runs URL for one page of `startup_failure`
 * runs created after `sinceIso`.
 *
 * The window is applied server-side via the API's `created=<since>..*`
 * parameter so a page is bounded by the API rather than by the
 * newest-first ordering a single page happens to have, and the event
 * filter is applied client-side (see filterRuns) because the runs list
 * endpoint has no server-side event filter.
 * @param {string} repository - e.g. "kubestellar/console-kb"
 * @param {string} sinceIso - ISO-8601 instant, e.g. "2026-12-05T09:00:00Z"
 * @param {number} [page] - 1-based page number
 * @returns {string} the `gh api` path (no leading slash)
 */
export function buildRunsUrl(repository, sinceIso, page = 1) {
  const pagePart = page > 1 ? `&page=${page}` : ''
  return `repos/${repository}/actions/runs?status=startup_failure&created=${sinceIso}..*&per_page=${PER_PAGE}${pagePart}`
}

/**
 * The lookback cutoff for `LOOKBACK_HOURS` hours before `now`,
 * as an ISO-8601 instant with a trailing Z.
 * @param {number} lookbackHours
 * @param {Date} [now] - overridable for unit tests
 * @returns {string}
 */
export function lookbackCutoff(lookbackHours, now = new Date()) {
  return new Date(now.getTime() - lookbackHours * 3600 * 1000)
    .toISOString()
    .replace(/\.\d{3}Z$/, 'Z')
}

/**
 * Filters API runs to the burst class and the lookback window.
 *
 * Defense in depth: the server-side `created=` window already bounds the
 * pages this sees, but the client-side window re-filter keeps
 * LOOKBACK_HOURS overridable by tests and tolerates clock skew between
 * the runner and the API's created timestamps. Malformed created_at
 * values are skipped, not fatal (a run with no parseable timestamp
 * cannot be shown to be in or out of the window).
 * @param {Array<object>} runs - workflow_run objects from the API
 * @param {number} lookbackHours
 * @param {Date} [now] - overridable for unit tests
 * @returns {Array<object>}
 */
export function filterRuns(runs, lookbackHours, now = new Date()) {
  if (!Array.isArray(runs)) return []
  const cutoffMs = now.getTime() - lookbackHours * 3600 * 1000
  return runs.filter((run) => {
    if (!run || run.event !== PATROL_EVENT) return false
    const createdMs = Date.parse(run.created_at)
    if (!Number.isFinite(createdMs)) return false
    return createdMs >= cutoffMs
  })
}

/**
 * Renders one TSV line per run: `id\tworkflow-name\tcreated_at\thead_branch`.
 *
 * `head_branch` for a `pull_request_target` run is the source branch of
 * the PR that triggered it; empty is rendered as an empty field (the API
 * omits the key for deleted branches) and the tab-separated shape keeps
 * the patrol-body renderer and any consumer line-oriented (the same
 * contract the tap's patrol script uses).
 * @param {Array<object>} runs
 * @returns {string} lines joined by \n, with a trailing newline when
 * non-empty; the empty string for an empty window (a clean window).
 */
export function renderRunTsv(runs) {
  if (!Array.isArray(runs) || runs.length === 0) return ''
  return runs
    .map((run) =>
      [
        String(run.id),
        typeof run.name === 'string' ? run.name : '',
        typeof run.created_at === 'string' ? run.created_at : '',
        typeof run.head_branch === 'string' ? run.head_branch : '',
      ].join('\t'),
    )
    .join('\n') + '\n'
}

/**
 * Parses the TSV `renderRunTsv` produces (round-trip helper for the
 * body renderer; the CLI pipes list-runs output into patrol-body).
 * @param {string} tsv
 * @returns {Array<{id: string, name: string, created_at: string, head_branch: string}>}
 */
export function parseRunTsv(tsv) {
  if (typeof tsv !== 'string' || tsv === '') return []
  const runs = []
  for (const line of tsv.split('\n')) {
    if (line === '') continue
    const [id, name, created_at, head_branch] = line.split('\t')
    if (id === undefined) continue
    runs.push({
      id,
      name: name ?? '',
      created_at: created_at ?? '',
      head_branch: head_branch ?? '',
    })
  }
  return runs
}

/**
 * Escapes a value for interpolation into a markdown table cell
 * (tap #836's hardening, mirrored here).
 *
 * `head_branch` for a `pull_request_target` run is the attacker-chosen
 * source branch of any outside PR — Git ref-name rules still allow
 * backticks, pipes, brackets, `<`, `>` and `&` — and the workflow name
 * is repo-maintained but untrusted input all the same. Unescaped, a
 * branch name like `` ev`il|[b](https://evil.example/x) `` breaks out of
 * the inline-code span, splits the table row and plants a live link in
 * an auto-filed issue an on-call maintainer reads mid-incident.
 *
 * Escapes `& < > ` [ ]` as HTML entities (they render as literal
 * characters on GitHub, so the reader still sees the original branch
 * name) and `|` as `\|` so a cell cannot break the table layout.
 * @param {string} value
 * @returns {string}
 */
export function mdEscapeField(value) {
  if (typeof value !== 'string') return ''
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('`', '&#96;')
    .replaceAll('[', '&#91;')
    .replaceAll(']', '&#93;')
    .replaceAll('|', '\\|')
}

/** The runbook section the patrol body links an operator to. */
export const RUNBOOK_INCIDENT_URL =
  'https://github.com/kubestellar/console-kb/blob/master/runbooks/incident-response-scheduled-workflow-failure.md#incident-class-correlated-startup_failure-bursts-across-all-four-pull_request_target-workflows'

/**
 * Renders the markdown body for the burst issue/comment from the TSV
 * list-runs produced (tap's patrol-body mode, Node-shaped).
 *
 * Used for both the new-issue and the comment-on-existing paths, like
 * `workflow-failure-notify.mjs`'s comment-body/issue-body pair.
 * @param {object} options
 * @param {string} options.repository - e.g. "kubestellar/console-kb"
 * @param {string} options.tsv - the list-runs output
 * @param {number} [options.lookbackHours]
 * @param {string} [options.now] - timestamp line, overridable by tests
 * @param {string} [options.patrolRunUrl] - link to the patrol run,
 *   appended when set (the workflow passes $GITHUB_SERVER_URL/...)
 * @returns {string}
 */
export function renderPatrolBody({
  repository,
  tsv,
  lookbackHours = DEFAULT_LOOKBACK_HOURS,
  now = new Date().toISOString().replace('T', ' ').replace(/\.\d+Z$/, ' UTC'),
  patrolRunUrl = '',
} = {}) {
  const runs = parseRunTsv(tsv)
  const lines = [
    '## pull_request_target startup_failure burst',
    '',
    `The scheduled Actions-API patrol found \`pull_request_target\` workflow runs that concluded \`startup_failure\` in the last ${lookbackHours} hours.`,
    '',
    '| Detail | Value |',
    '|--------|-------|',
    `| **Repository** | \`${mdEscapeField(repository)}\` |`,
    `| **Detected** | ${now} |`,
  ]
  if (patrolRunUrl) {
    lines.push(`| **Patrol run** | ${patrolRunUrl} |`)
  }
  lines.push('')
  if (runs.length > 0) {
    lines.push('| Run | Workflow | Created | Branch |')
    lines.push('|-----|----------|---------|--------|')
    for (const run of runs) {
      // Workflow name and branch are escaped (#836 shape): both can
      // carry markdown metacharacters, and branch is attacker-chosen
      // via a PR source branch. run_id and created_at come from the
      // API and are inert.
      lines.push(
        `| [${run.id}](https://github.com/${repository}/actions/runs/${run.id}) | ${mdEscapeField(run.name)} | ${run.created_at} | \`${mdEscapeField(run.head_branch)}\` |`,
      )
    }
    const branches = new Set(runs.map((run) => run.head_branch))
    lines.push('', `**${runs.length} run(s) across ${branches.size} branch(es).**`, '')
  }
  lines.push(
    `Follow the [incident-class section of the Scheduled Workflow Failure runbook](${RUNBOOK_INCIDENT_URL}): verify the burst signature, corroborate against sibling repositories before assuming a repo-local cause, and do not change any \`.github/workflows/\` file in response to a sibling-correlated burst.`,
    '',
    '---',
    '*This issue was automatically created by the startup-failure patrol workflow.*',
  )
  return `${lines.join('\n')}\n`
}

/**
 * Decides whether pagination should continue after a page.
 *
 * The page's raw run count (all `startup_failure` runs the API returned,
 * BEFORE the event filter) is compared against PER_PAGE so a
 * mixed-event full page (startup_failure runs triggered by
 * schedule/push alongside the pull_request_target ones — the expected
 * case during a burst) still pages on; filtering first and comparing
 * against PER_PAGE would read any such full page as partial and stop
 * pagination early, silently re-truncating the window oldest-runs-first
 * (tap #846's lesson).
 * @param {number} pageRawCount - total runs in the page
 * @returns {boolean} true when another page should be fetched
 */
export function hasMorePages(pageRawCount) {
  return pageRawCount >= PER_PAGE
}

/**
 * Extracts the raw run count from one page's API response body.
 * @param {object} pageJson - parsed `{ workflow_runs: [...] }` response
 * @returns {number}
 */
export function pageRunCount(pageJson) {
  if (!pageJson || !Array.isArray(pageJson.workflow_runs)) return 0
  return pageJson.workflow_runs.length
}
