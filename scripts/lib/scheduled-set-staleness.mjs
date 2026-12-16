/**
 * scheduled-set-staleness.mjs (lib half)
 *
 * Pure helpers for the never-runs liveness coverage of the scheduled
 * workflow set (issue #4256, the console-kb port of the
 * kubestellar-mcp #1636/#1660 gate shape, itself the console #25435
 * watch-table family): a scheduled workflow that stops triggering
 * entirely (GitHub's 60-day scheduled-workflow inactivity
 * auto-disable, a `schedule:` block dropped or renamed in a refactor,
 * or a manual disable in the Actions UI) produces zero `workflow_run`
 * events, so every event-driven alert layer in this repository -
 * scheduled-workflow-failure-issue.yml (fires on a COMPLETED run),
 * alert-canary.yml's two liveness steps (count the alert's and the
 * patrol's own runs) and the patrol's list-runs (queries runs that
 * CONCLUDED startup_failure) - is blind to it.
 *
 * Before this module, the coverage was: alert-canary.yml itself (the
 * watching-the-watcher exemption) plus startup-failure-patrol.yml
 * (#4135's leg); the other ten of the twelve `schedule:`-bearing
 * workflows had no detector that notices them stopping - the gap the
 * runbook's Detection section carried as a manual cadence arithmetic
 * in prose ("no cncf-mission-gen.yml run in the last ~30 hours").
 *
 * The shape follows lib/patrol-canary.mjs: the CLI mode
 * `scheduled-staleness` of scripts/workflow-failure-notify.mjs holds
 * the process plumbing while the derivations and verdicts live here,
 * unit-testable in-process. What each workflow's newest-run age is
 * compared against is its cron period plus a grace - the
 * kubestellar/kubestellar-mcp#1432 canary constants, the same
 * two-periods-at-most rule the console #25436 watch table scaled:
 * 36h grace on daily and weekly workflows (a single missed or
 * delayed run does not page; a stopped workflow pages within two
 * periods at most).
 *
 * No exporter, metrics backend, or off-box data flow: the caller
 * prints stdout only.
 */

import { runCountStatus } from './run-count-status.mjs'

/**
 * The watch table: one entry per `schedule:`-bearing workflow in the
 * repository, excluding alert-canary.yml itself (the
 * watching-the-watcher exemption the runbook's map documents: the
 * canary cannot watch itself without re-triggering on its own
 * completions, the same self-listing boundary
 * scheduled-workflow-failure-issue.yml carries).
 *
 * Entry shape: { file, periodHours, graceHours }. Periods are the
 * cron intervals on master when this landed (daily 24h, weekly 168h,
 * 4x-daily 6h). Graces follow the #1432 constants: 36h on daily and
 * weekly rows, and the two-periods rule scaled for sub-daily rows
 * (6h on the 4x-daily platform-install-gen, the console #25436
 * convention: period x 2 on anything faster than daily).
 *
 * Exported so the drift suite
 * (scripts/__tests__/scheduled-workflow-liveness-doc-drift.test.mjs)
 * can pin the table to the repository's actual scheduled set in both
 * directions: a workflow file with a `schedule:` block missing from
 * this table is the uncovered exposure #4256 filed, and a table entry
 * naming a workflow with no cron is a stale detector that alarms
 * daily on zero runs forever.
 */
export const SCHEDULED_WATCH_TABLE = [
  { file: 'startup-failure-patrol.yml', periodHours: 24, graceHours: 36 },
  { file: 'cncf-mission-gen.yml', periodHours: 24, graceHours: 36 },
  { file: 'fuzz.yml', periodHours: 24, graceHours: 36 },
  { file: 'stale.yml', periodHours: 24, graceHours: 36 },
  { file: 'codeql.yml', periodHours: 24, graceHours: 36 },
  { file: 'platform-install-gen.yml', periodHours: 6, graceHours: 6 },
  { file: 'cncf-install-gen.yml', periodHours: 168, graceHours: 36 },
  { file: 'scan-missions.yml', periodHours: 168, graceHours: 36 },
  { file: 'scorecard.yml', periodHours: 168, graceHours: 36 },
  { file: 'mission-freshness-audit.yml', periodHours: 168, graceHours: 36 },
  { file: 'validate-schema.yml', periodHours: 168, graceHours: 36 },
]

/** The documented exemption: the canary itself. Watching the watcher
 * is out of scope (the runbook's map paragraph records the ruling);
 * the drift suite pins the exemption half too. */
export const EXEMPT_WORKFLOW_FILE = 'alert-canary.yml'

/**
 * The staleness verdict for one measured age.
 *
 * `late` is the detected state (the newest run is older than period
 * plus grace), `pass` the healthy window; `query_error` covers the
 * caller's dead-query marker. The classification rides the shared
 * run-count-status rule's vocabulary shape with the age comparison
 * done by the caller (an age is not a count, so the shared helper
 * classifies the count's presence while the period arithmetic stays
 * here).
 *
 * @param {string} statusWord - 'pass' | 'late' | 'query_error'
 * @returns {boolean} true when the word is in the vocabulary
 */
export function isStalenessStatus(statusWord) {
  return statusWord === 'pass' || statusWord === 'late' || statusWord === 'query_error'
}

/**
 * The alarm body for the overdue workflows, one line per late entry
 * (the renderCanaryBody single-line convention; each line names the
 * workflow file, its measured age and its period+grace budget so an
 * operator reading the issue can see the cadence without opening the
 * run).
 *
 * @param {{repository: string, githubServerUrl: string, canaryRunId: string,
 *          late: Array<{file: string, ageHours: string, periodHours: number, graceHours: number}>}} args
 * @returns {string} the issue/comment body
 */
export function renderScheduledStalenessBody({ repository, githubServerUrl, canaryRunId, late }) {
  const lines = late.map(
    (entry) =>
      `The newest run of ${entry.file} is ${entry.ageHours} old (expected <= ${entry.periodHours}h + ${entry.graceHours}h grace). The workflow may have been disabled (Actions UI, GitHub's 60-day scheduled-workflow inactivity auto-disable) or lost its \`schedule:\` trigger, so its scheduled runs - and every alert that rides them - may never fire again. Check https://github.com/${repository}/actions/workflows/${entry.file}`,
  )
  return `Scheduled workflow(s) stopped triggering in kubestellar/${repository.split('/')[1] ?? repository}: ${late.length} of the watched scheduled set is overdue. ${lines.join(' ')} Canary run: ${githubServerUrl}/${repository}/actions/runs/${canaryRunId}`
}

/**
 * The outcome record row set for the summary mode's step-summary
 * table (the CANARY_SUMMARY_ROWS convention): the measured set size,
 * the late list and the window's verdict.
 */
export const SCHEDULED_STALENESS_ROWS = Object.freeze([
  ['watched', 'Scheduled workflows watched'],
  ['late_count', 'Overdue workflows'],
  ['status', 'Staleness verdict'],
])

/**
 * The scheduled-set staleness window's bounded outcome record (issue
 * #4299): the shape the CLI's `scheduled-staleness-summary` mode emits
 * through `log.summary` and the `$GITHUB_STEP_SUMMARY` table
 * SCHEDULED_STALENESS_ROWS renders.
 *
 * Before this builder the window's only surviving record was the
 * canary record's `scheduled_staleness` verdict leg - a bare outcome
 * with no magnitude, because the canary record step binds the step's
 * outcome and not its published `late_count` - and this module's
 * SCHEDULED_STALENESS_ROWS described a record no emitter produced
 * (the citation-rot class). This builder is the emitter those rows
 * always described, mirroring `buildCanarySummaryRecord`'s polarity
 * rules:
 *
 * - `status` is the caller-derived verdict, never the count alone:
 *   "pass" for a clean window, "late" for the DETECTED state (an
 *   overdue workflow - the alarm branch belongs to the caller's
 *   step, exactly the way the canary's `stale` carries no exit-1 arm
 *   of its own), "query_error" for a dead query.
 * - `late_count` keeps its caller-given form through `String(...)`:
 *   the literal "unknown" after a dead query must never be read as a
 *   clean zero by anything parsing the record numerically.
 * - `watched` is the watch table's own size - a green window cannot
 *   otherwise prove how many workflows it actually measured against
 *   how many it skipped in the landing-to-first-cron window (the
 *   count mode's `queried=` line already prints that split to
 *   stdout; this leg carries it into the record).
 *
 * @param {object} options
 * @param {'pass'|'late'|'query_error'} options.status - the window's
 *        verdict
 * @param {string} options.lateCount - the count mode's late_count
 *        value, or the literal "unknown" after a failed query
 * @param {number} [options.watched] - the watch table's size (default
 *        SCHEDULED_WATCH_TABLE.length)
 * @returns {Record<string, string|number>} the bounded record
 */
export function buildScheduledStalenessSummaryRecord({
  status,
  lateCount,
  watched = SCHEDULED_WATCH_TABLE.length,
} = {}) {
  return {
    level: status === 'query_error' ? 'error' : 'info',
    watched,
    late_count: String(lateCount),
    status,
  }
}
