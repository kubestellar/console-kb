#!/usr/bin/env node
/**
 * CLI entry point rendering the comment/issue bodies for a proposed "Open
 * Issue on Scheduled Workflow Failure" workflow (see
 * scripts/lib/workflow-failure-notify.mjs for the full gap description and
 * docs/slo.md's "Follow-up not covered by this document" section).
 *
 * Mirrors kubestellar/homebrew-tap's scripts/workflow_failure_notify.sh
 * modes, applied there via .github/workflows/scheduled-workflow-failure-issue.yml:
 *
 *   node scripts/workflow-failure-notify.mjs comment-body
 *   node scripts/workflow-failure-notify.mjs issue-body
 *   node scripts/workflow-failure-notify.mjs failed-jobs
 *   node scripts/workflow-failure-notify.mjs canary-run-count
 *   node scripts/workflow-failure-notify.mjs canary-body
 *   node scripts/workflow-failure-notify.mjs alert-canary-failure-count
 *   node scripts/workflow-failure-notify.mjs alert-canary-failure-body
 *   node scripts/workflow-failure-notify.mjs patrol-canary-run-count
 *   node scripts/workflow-failure-notify.mjs patrol-canary-body
 *   node scripts/workflow-failure-notify.mjs select-tracker
 *   node scripts/workflow-failure-notify.mjs scheduled-staleness
 *   node scripts/workflow-failure-notify.mjs scheduled-staleness-body
 *   node scripts/workflow-failure-notify.mjs scheduled-staleness-summary
 *   node scripts/workflow-failure-notify.mjs canary-summary
 *
 * select-tracker prints the number of the open issue whose title
 * exactly equals SEARCH_TITLE (the dedup selection the five
 * alerting-workflow sites pasted inline, extracted per the accepted
 * console-marketplace#1245 ruling; issue #4156): nothing on no match
 * (exit 0), a multi-match reduced to the oldest with a ::warning:: on
 * stderr, exit 1 on a dead or unparsable query so a broken dedup
 * never reads as no-open-issue. The title crosses to the jq program
 * through env.SEARCH_TITLE (never --arg: gh's --jq rejects the
 * external jq binary's --arg; and never interpolation: the env form
 * is the shell-injection hardening console's #13720 fix established).
 * select-tracker requires REPOSITORY and SEARCH_TITLE; LABEL is
 * optional (default workflow-failure, the label the five sites
 * filtered by).
 *
 * Required env vars (mirroring the workflow_run event context):
 *   WORKFLOW_NAME   - e.g. "CodeQL Analysis"
 *   RUN_ID          - e.g. "123456789"
 *   RUN_URL         - e.g. "https://github.com/.../actions/runs/123456789"
 * issue-body also requires:
 *   WORKFLOW_FILE   - e.g. ".github/workflows/codeql.yml"
 * Optional for comment-body / issue-body:
 *   FAILED_JOBS     - comma-joined failed job names; omitted row/line if unset/empty.
 *   NOW             - override the timestamp line (used by tests); defaults
 *                     to the current UTC time.
 * failed-jobs mode uses:
 *   REPOSITORY      - e.g. "kubestellar/console-kb"
 *   RUN_ID          - e.g. "123456789"
 * failed-jobs prints the comma-joined names of jobs whose conclusion is
 * "failure" for that run, or the empty string if `gh run view` errors
 * (swallow-on-error, so a calling workflow step is never blocked).
 * canary-run-count and canary-body modes use (to be called from the
 * liveness canary of scheduled-workflow-failure-issue.yml; see
 * scripts/lib/alert-canary.mjs for the gap and the window math):
 *   REPOSITORY      - e.g. "kubestellar/console-kb"
 * canary-run-count optional:
 *   GH              - override the gh binary (used by tests)
 *   WINDOW_HOURS    - lookback window in hours (default 24)
 * canary-run-count prints one `run_count=<N>` line (any run of the
 * alert workflow in the window counts, whatever its conclusion: the
 * alert's runs are overwhelmingly `skipped`, so a conclusion filter
 * cannot answer "did it run") and exits 1 on a failed query, never
 * printing a zero or empty count, so a dead query reds the canary step
 * instead of reading as a clean or stale window.
 * canary-body also requires:
 *   GITHUB_SERVER_URL - e.g. "https://github.com"
 *   GITHUB_RUN_ID     - the canary's own run id
 * canary-body prints the single-line issue/comment body used when the
 * alert workflow itself has not run in the window.
 * alert-canary-failure-count mode uses (to be called from the health
 * step of alert-canary.yml beside the liveness step; issue #4268):
 *   REPOSITORY      - e.g. "kubestellar/console-kb"
 * alert-canary-failure-count optional:
 *   GH              - override the gh binary (used by tests)
 *   WINDOW_HOURS    - lookback window in hours (default 24, the same
 *                     window canary-run-count reads)
 * alert-canary-failure-count prints one `failure_count=<N>` line and
 * one `total=<M>` line - the count of the alert workflow's in-window
 * runs that concluded `failure`/`startup_failure`, over the window's
 * total run count - and exits 0 whatever the counts (a non-zero
 * failure count is the DETECTED state, the alarm branch belongs to
 * the caller) and 1 on a failed or unparsable query so a dead query
 * can never read as a healthy window.
 * alert-canary-failure-body also requires:
 *   GITHUB_SERVER_URL - e.g. "https://github.com"
 *   GITHUB_RUN_ID     - the canary's own run id
 *   FAILURE_COUNT     - the count mode's failure_count value
 *   TOTAL_RUNS        - the count mode's total value
 * alert-canary-failure-body prints the single-line issue/comment body
 * used when the alert workflow's own runs are failing.
 * canary-summary mode uses (to be called from an `if: always()` step of
 * .github/workflows/alert-canary.yml once the workflow half lands, the
 * same two-half shape patrol-summary took in startup-failure-patrol.yml;
 * the mode is runnable by hand today):
 *   REPOSITORY      - e.g. "kubestellar/console-kb" (required; keeps the
 *                     env contract loud when half-set)
 *   CANARY_STATUS   - the canary's outcome vocabulary, mirroring
 *                     PATROL_STATUS: "pass" (the query succeeded and the
 *                     watched workflow ran in the window), "stale" (the
 *                     query succeeded, zero runs - the canary's alarm
 *                     condition, the detected state this record exists
 *                     to make grep-able), or "query_error" (the count
 *                     query failed; RUN_COUNT is the literal "unknown",
 *                     never zero)
 *   RUN_COUNT       - the count step's output (the literal "unknown"
 *                     after a failed query, so the record cannot be
 *                     mistaken for a clean zero)
 * canary-summary optional:
 *   WINDOW_HOURS    - the window the count was measured over (default
 *                     24, matching canary-run-count's own default)
 *   CANARY_ACTION   - what the canary did about the window ("none" for
 *                     a pass, "comment" or "issue" when the alarm
 *                     branch filed or commented, "skipped" when the
 *                     alarm steps were skipped after a query error);
 *                     defaults to "unknown"
 *   PATROL_LIVENESS - the patrol-liveness step's outcome
 *                     ("success"/"failure"/"skipped"/"cancelled"),
 *                     carrying the SECOND detector window a canary run
 *                     measures (the patrol is the only detector for
 *                     the pull_request_target startup_failure burst
 *                     class, and the canary is the only detector for
 *                     the patrol's own never-runs mode, spec 10). An
 *                     unbound leg defaults to the literal "unknown",
 *                     never "success" (an absent measurement must not
 *                     read as a measured-clean window); an
 *                     out-of-vocabulary value exits 1 before any
 *                     emission. A "failure" is that step's DETECTED
 *                     state (the alarm it filed), not a canary-record
 *                     error, so the leg carries no exit-1 arm of its
 *                     own.
 *   PATROL_RUN_COUNT - the patrol-liveness step's published run_count
 *                     output (issue #4299: the magnitude half of the
 *                     second detector window - the step already writes
 *                     it to $GITHUB_OUTPUT, and the record step binds
 *                     only its outcome). Optional; an unbound leg
 *                     defaults to the literal "unknown", never a
 *                     number. A bound value must be a non-negative
 *                     integer (the shape the step's -gt 0 guard
 *                     publishes), and a count bound while its status
 *                     leg still reads the absent-measurement
 *                     "unknown" is a broken binding that exits 1
 *                     before any emission. The status leg is a STEP
 *                     OUTCOME, not a count classification, so a
 *                     "failure" outcome (that step's detected state)
 *                     does not require a positive count: the wired
 *                     binding reads steps.patrol-liveness.outcome,
 *                     which a filing-arm failure or a dead later
 *                     query can set while the step's own count write
 *                     never landed - the pair check is polarity-only
 *                     (measured-status/measured-count), the shape the
 *                     patrol_liveness leg itself carries.
 *   LATE_COUNT      - the scheduled-staleness step's published
 *                     late_count output (the same magnitude half for
 *                     the third detector window, issue #4299: how
 *                     many of the watched scheduled workflows were
 *                     overdue). Optional with the same "unknown"
 *                     default and the same polarity-only cross-check
 *                     against SCHEDULED_STALENESS: unknown status +
 *                     numeric count is a broken binding; a bound
 *                     count must be a non-negative integer (its
 *                     -eq 0 guard publishes exactly 0 on the clean
 *                     arm).
 *   ALERT_HEALTH    - the alert-health step's outcome (spec 16, the
 *                     fourth writer of a filing on a pass-status
 *                     run). Optional; an unbound leg defaults to the
 *                     literal "unknown", never "success" (the
 *                     absent-measurement polarity every outcome leg
 *                     carries); an out-of-vocabulary value exits 1
 *                     before any emission. A "failure" is that
 *                     step's DETECTED state (a failing alert fleet),
 *                     not a canary-record error. The leg feeds the
 *                     status/action coherence check's health
 *                     conditioning: the health step runs SECOND of
 *                     the four writer steps, so its detected exit 1
 *                     SKIPS the patrol-liveness and
 *                     scheduled-staleness steps - without this leg
 *                     the first real health detection's record (both
 *                     liveness legs skipped, CANARY_ACTION the
 *                     health step's filing) was refused as a crossed
 *                     binding with no emission.
 *   ALERT_FAILURE_COUNT - the alert-health step's published failing
 *                     count (the fourth window's magnitude numerator:
 *                     how many of the alert workflow's in-window runs
 *                     concluded failure/startup_failure, the step's
 *                     `failure_count` output). Optional with the same
 *                     literal-unknown default and the same
 *                     polarity-only cross-check against ALERT_HEALTH
 *                     the PATROL_RUN_COUNT/LATE_COUNT legs carry
 *                     against their status legs.
 *   ALERT_TOTAL_RUNS - the alert-health step's published window total
 *                     (the same window's `total` output, the verdict's
 *                     denominator - failure_count=0 over total=0 is
 *                     the liveness step's alarm, failure_count=0 over
 *                     total=100 a measured-clean fleet). Optional with
 *                     the same default and cross-check.
 * canary-summary prints one `alert-canary-summary` JSON line on stdout
 * (`{event, level, status, run_count, patrol_liveness,
 * scheduled_staleness, patrol_run_count, late_count, alert_health,
 * alert_failure_count, alert_total_runs,
 * window_hours, action}` via the shared logger's summary()) plus the
 * $GITHUB_STEP_SUMMARY table when that variable is set - the
 * every-scheduled-detector-emits-one convention
 * startup-failure-patrol.mjs's patrol-summary (spec 8) and
 * check-burst-tracker-closes.mjs's audit record (spec 9) established.
 * It exits 0 on "pass" and "stale" (a stale window is the canary
 * detecting its class - the alarm branch belongs to the workflow's
 * issue/comment steps) and 1 on "query_error" or any other value, the
 * record emitted first so a dead query is still grep-able.
 * patrol-canary-run-count and patrol-canary-body modes use (to be called
 * from a patrol-liveness step of alert-canary.yml once the workflow half
 * of #4135 lands - the same script-first, wiring-after two-half shape
 * canary-run-count/canary-body took; see scripts/lib/patrol-canary.mjs
 * for the gap: the patrol is the only detector for the burst class, and
 * its never-runs mode is invisible to every layer this repository has):
 *   REPOSITORY      - e.g. "kubestellar/console-kb"
 *   PATROL_FILE     - must equal the lib-pinned watched workflow
 *                     "startup-failure-patrol.yml" (setting ALERT_FILE
 *                     instead fails fast rather than silently counting
 *                     the alert workflow's runs, and any other value
 *                     fails fast too: the watched file is pinned in
 *                     scripts/lib/patrol-canary.mjs, so a renamed
 *                     patrol cannot be silently miscounted)
 * patrol-canary-run-count optional:
 *   GH              - override the gh binary (used by tests)
 *   WINDOW_HOURS    - lookback window in hours (default 24)
 * patrol-canary-run-count prints one `run_count=<N>` line - the Actions
 * API's own server-computed `total_count` for the window, so a window
 * holding more runs than any client page still counts exactly - and
 * exits 1 on a failed query, never printing a zero or empty count, so
 * a dead query reds the canary step instead of reading as a clean or
 * stale window. A zero count (zero patrol runs in the window, the
 * detected state) still prints `run_count=0` and exits 0: the alarm
 * branch is the workflow step's, not this mode's.
 * patrol-canary-body also requires:
 *   GITHUB_SERVER_URL - e.g. "https://github.com"
 *   GITHUB_RUN_ID     - the canary's own run id
 *   PATROL_FILE       - the watched workflow file; must equal the
 *                       lib-pinned PATROL_WORKFLOW_FILE (same rule the
 *                       count mode carries), so the body cannot name a
 *                       file the pin disagrees with
 * patrol-canary-body prints the single-line alarm body used when the
 * patrol itself has not run in the window (the failure-mode wording
 * names the schedule-trigger modes a patrol dies of, not the alert's
 * workflow_run modes).
 *
 * Exit status: 0 on success (including failed-jobs' swallow-on-error
 * case), 1 on an unknown mode, a missing required env var, or a failed
 * canary-run-count / patrol-canary-run-count query.
 */
import { execFileSync } from 'node:child_process'
import { appendFileSync } from 'node:fs'
import { createLogger } from './lib/logger.mjs'
import { appendStepSummaryTable } from './lib/step-summary-table.mjs'
import {
  renderCommentBody,
  renderIssueBody,
  joinFailedJobNames,
} from './lib/workflow-failure-notify.mjs'
import {
  buildCountArgv,
  buildHealthArgv,
  renderCanaryBody,
  renderAlertHealthBody,
  windowCutoffIso,
  DEFAULT_WINDOW_HOURS,
  buildCanarySummaryRecord,
  CANARY_SUMMARY_ROWS,
  canaryActionCoheres,
  isCanaryActionValue,
  isPatrolLivenessValue,
} from './lib/alert-canary.mjs'
import {
  buildPatrolRunsUrl,
  renderPatrolCanaryBody,
  PATROL_WORKFLOW_FILE,
} from './lib/patrol-canary.mjs'
import {
  buildSelectArgv,
  parseSelectResult,
  DEFAULT_LABEL,
} from './lib/tracker-select.mjs'
import {
  SCHEDULED_WATCH_TABLE,
  SCHEDULED_STALENESS_ROWS,
  buildScheduledStalenessSummaryRecord,
  isStalenessStatus,
  renderScheduledStalenessBody,
} from './lib/scheduled-set-staleness.mjs'

const log = createLogger('workflow-failure-notify')

function requireEnv(name, env) {
  const value = env[name]
  if (!value) {
    process.stderr.write(`workflow-failure-notify.mjs: missing required env var ${name}\n`)
    process.exit(1)
  }
  return value
}

function nowUtc(env) {
  if (env.NOW) return env.NOW
  return new Date().toISOString().replace('T', ' ').replace(/\.\d+Z$/, ' UTC')
}

/**
 * Runs one of the alert-workflow `gh run list` queries (the liveness
 * count or the health pair) and returns its validated single-line
 * stdout. Shared by canary-run-count and alert-canary-failure-count so
 * the two canary questions share one failed-query policy (exit 1 with
 * a structured error record, never a printed count - a false all-clear
 * is the failure mode both modes exist to prevent) and one clock
 * derivation (windowCutoffIso at the call site).
 *
 * The argv arrives fully built from the lib half (buildCountArgv /
 * buildHealthArgv), env-bounded, and is ledgered at each caller's
 * execFileSync line in .github/exec-sites.txt.
 *
 * @param {string} ghBin - the gh binary (env.GH or 'gh')
 * @param {string[]} argv - the full argv with the binary as argv[0]
 * @param {RegExp} shape - the validation the single output line must
 *        satisfy (a bare count, or a failure/total pair)
 * @param {string} expected - the human wording for the shape, used in
 *        the error when gh answers something else
 * @param {{repository: string, windowHours: number, sinceIso: string}} fields
 *        - the structured-record fields for the failure log
 * @returns {string} the validated, trimmed stdout line
 */
function runAlertQuery(ghBin, argv, shape, expected, fields) {
  const [, ...ghArgs] = argv
  let out
  try {
    // stdio pipes stderr through to the caller's log (rate-limit and
    // deprecation warnings must not be swallowed), while stdout stays
    // the single-line contract the alarm branch consumes.
    out = execFileSync(ghBin, ghArgs, { encoding: 'utf8' }).trim()
    if (!shape.test(out)) {
      throw new Error(`unexpected gh output (expected ${expected}, got ${JSON.stringify(out)})`)
    }
  } catch (err) {
    // A dead query must fail the canary, never read as a clean or a
    // stale window: exit 1 with a diagnostic, no count line (the
    // mirror of the patrol's list-runs contract, and of the sibling
    // repos' canary-run-count: a false all-clear is the failure mode
    // this canary exists to prevent).
    log.error('gh run list failed', {
      workflow: 'scheduled-workflow-failure-issue.yml',
      ...fields,
      error: err instanceof Error ? err.message : String(err),
    })
    process.exit(1)
  }
  return out
}

/**
 * The liveness window in hours, from WINDOW_HOURS. Malformed input
 * fails loudly rather than silently widening or narrowing the window
 * (the same contract the patrol's LOOKBACK_HOURS carries: a NaN window
 * read as "everything" would always pass; read as "nothing", always
 * alarm).
 */
function canaryWindowHours(env) {
  const raw = env.WINDOW_HOURS
  if (raw === undefined || raw === '') return DEFAULT_WINDOW_HOURS
  const parsed = Number(raw)
  if (!Number.isFinite(parsed) || parsed <= 0) {
    process.stderr.write(
      `workflow-failure-notify.mjs: invalid WINDOW_HOURS '${raw}' (expected a positive number)\n`,
    )
    process.exit(1)
  }
  return parsed
}

export function main(mode, env = process.env) {
  switch (mode) {
    case 'comment-body': {
      const workflowName = requireEnv('WORKFLOW_NAME', env)
      const runId = requireEnv('RUN_ID', env)
      const runUrl = requireEnv('RUN_URL', env)
      process.stdout.write(
        renderCommentBody({
          workflowName,
          runId,
          runUrl,
          failedJobs: env.FAILED_JOBS || '',
          now: nowUtc(env),
        }),
      )
      return 0
    }
    case 'issue-body': {
      const workflowName = requireEnv('WORKFLOW_NAME', env)
      const runId = requireEnv('RUN_ID', env)
      const runUrl = requireEnv('RUN_URL', env)
      const workflowFile = requireEnv('WORKFLOW_FILE', env)
      process.stdout.write(
        renderIssueBody({
          workflowName,
          runId,
          runUrl,
          workflowFile,
          failedJobs: env.FAILED_JOBS || '',
          now: nowUtc(env),
        }),
      )
      return 0
    }
    case 'failed-jobs': {
      const repository = requireEnv('REPOSITORY', env)
      const runId = requireEnv('RUN_ID', env)
      try {
        const jobsJson = execFileSync(
          'gh',
          ['run', 'view', runId, '--repo', repository, '--json', 'jobs'],
          { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] },
        )
        const { jobs } = JSON.parse(jobsJson)
        process.stdout.write(`${joinFailedJobNames(jobs)}\n`)
      } catch (err) {
        // Log the error with structured fields, then swallow-on-error to preserve stdout.
        log.warn('gh run view failed', {
          repository,
          runId,
          error: err instanceof Error ? err.message : String(err),
        })
        process.stdout.write('\n')
      }
      return 0
    }
    case 'canary-run-count': {
      const repository = requireEnv('REPOSITORY', env)
      const windowHours = canaryWindowHours(env)
      const ghBin = env.GH || 'gh'
      // The boundary instant is computed here so the run count and any
      // diagnostics share one clock, and is baked into the --jq
      // projection by the lib half (buildCountArgv → countJq): a run
      // older than the cutoff does not count, so the count can actually
      // reach 0 when the alert workflow is dead (#4077: without the
      // window comparison, gh's newest-100 page counts 100 historical
      // runs forever and the canary reads pass while the alert is
      // offline).
      const sinceIso = windowCutoffIso(windowHours)
      // argv is env-bounded (REPOSITORY plus a constant projection) and
      // is ledgered at the shared helper's execFileSync line in
      // .github/exec-sites.txt.
      const count = runAlertQuery(
        ghBin,
        buildCountArgv(repository, sinceIso),
        /^\d+$/,
        'a count',
        { repository, windowHours, sinceIso },
      )
      process.stdout.write(`run_count=${count}\n`)
      return 0
    }
    case 'canary-body': {
      const repository = requireEnv('REPOSITORY', env)
      const githubServerUrl = requireEnv('GITHUB_SERVER_URL', env)
      const canaryRunId = requireEnv('GITHUB_RUN_ID', env)
      process.stdout.write(
        renderCanaryBody({
          repository,
          githubServerUrl,
          canaryRunId,
          windowHours: String(canaryWindowHours(env)),
        }),
      )
      return 0
    }
    case 'alert-canary-failure-count': {
      // The health half of the alert canary (issue #4268): the
      // liveness mode above counts the alert's runs conclusions-free
      // (correctly - its runs are overwhelmingly `skipped`, so a
      // conclusion filter cannot answer "did it run"), which means an
      // alert stuck failing reads run_count=100 and the canary's own
      // record prints status: pass while every protection the alert
      // owes the watched workflows is offline. This mode asks the
      // complementary question: of the runs the same window counted,
      // how many concluded `failure`/`startup_failure`. Prints one
      // `failure_count=<N>` line and one `total=<M>` line; exits 0
      // whatever the counts (a non-zero failure count is the DETECTED
      // state - the alarm branch belongs to the caller) and 1 on a
      // dead or unparsable query so a dead query can never read as a
      // healthy window.
      const repository = requireEnv('REPOSITORY', env)
      const windowHours = canaryWindowHours(env)
      const ghBin = env.GH || 'gh'
      // The boundary instant is computed here so the count and any
      // diagnostics share one clock, the same shape canary-run-count
      // takes: a run older than the cutoff does not count, so the
      // window cannot ride yesterday's failures forever (#4077).
      const sinceIso = windowCutoffIso(windowHours)
      // argv is env-bounded (REPOSITORY plus a constant projection) and
      // is ledgered at the shared helper's execFileSync line in
      // .github/exec-sites.txt.
      const pair = runAlertQuery(
        ghBin,
        buildHealthArgv(repository, sinceIso),
        /^\d+\/\d+$/,
        'a failure/total pair',
        { repository, windowHours, sinceIso },
      )
      const [failureCount, totalRuns] = pair.split('/')
      process.stdout.write(`failure_count=${failureCount}\n`)
      process.stdout.write(`total=${totalRuns}\n`)
      return 0
    }
    case 'alert-canary-failure-body': {
      const repository = requireEnv('REPOSITORY', env)
      const githubServerUrl = requireEnv('GITHUB_SERVER_URL', env)
      const canaryRunId = requireEnv('GITHUB_RUN_ID', env)
      const failureCount = requireEnv('FAILURE_COUNT', env)
      const totalRuns = requireEnv('TOTAL_RUNS', env)
      process.stdout.write(
        renderAlertHealthBody({
          repository,
          githubServerUrl,
          canaryRunId,
          windowHours: String(canaryWindowHours(env)),
          failureCount,
          totalRuns,
        }),
      )
      return 0
    }
    case 'patrol-canary-run-count': {
      const repository = requireEnv('REPOSITORY', env)
      // PATROL_FILE, not ALERT_FILE: a step that sets ALERT_FILE and
      // forgets to switch must fail loudly, not silently fall back to
      // counting the alert workflow's runs (the exact misconfiguration
      // that would defeat this canary's purpose, #4135).
      const patrolFile = requireEnv('PATROL_FILE', env)
      // The watched file is pinned in the lib half
      // (PATROL_WORKFLOW_FILE, the one file the canary must never
      // silently drift away from); the env var's value must agree
      // with it or the step fails loudly. Without this check a
      // step configured for a renamed patrol file would count the
      // pinned constant's runs instead - answering a different
      // question than the configuration asked (the PR #4136
      // review's rename-divergence finding).
      if (patrolFile !== PATROL_WORKFLOW_FILE) {
        process.stderr.write(
          `workflow-failure-notify.mjs: PATROL_FILE '${patrolFile}' does not match the watched workflow '${PATROL_WORKFLOW_FILE}' (the watched file is pinned in scripts/lib/patrol-canary.mjs; update the pin and this step together)\n`,
        )
        process.exit(1)
      }
      const windowHours = canaryWindowHours(env)
      const ghBin = env.GH || 'gh'
      const sinceIso = windowCutoffIso(windowHours)
      const url = buildPatrolRunsUrl(repository, sinceIso)
      let count
      try {
        // The count is the Actions API's own server-computed
        // `total_count` for the window (per_page=1 keeps one run body
        // on the wire while the total stays exact no matter how many
        // runs the window holds - a fetched-page count is capped by
        // whatever limit fetched it). The URL is env-bounded
        // (REPOSITORY plus the lib half's constant patrol file baked
        // in) and is ledgered at this line in .github/exec-sites.txt.
        count = execFileSync(ghBin, ['api', url, '--jq', '.total_count'], {
          encoding: 'utf8',
          maxBuffer: 1024 * 1024,
        }).trim()
        if (!/^\d+$/.test(count)) {
          throw new Error(`unexpected gh output (expected a count, got ${JSON.stringify(count)})`)
        }
      } catch (err) {
        // The same failed-query-is-fatal policy canary-run-count
        // carries: exit 1 with a diagnostic, no count line, so a dead
        // query reds the future canary step instead of reading as a
        // clean or a stale window (a false all-clear is the failure
        // mode this canary exists to prevent).
        log.error('gh api failed', {
          repository,
          workflow: patrolFile,
          windowHours,
          sinceIso,
          error: err instanceof Error ? err.message : String(err),
        })
        process.exit(1)
      }
      process.stdout.write(`run_count=${count}\n`)
      return 0
    }
    case 'patrol-canary-body': {
      const repository = requireEnv('REPOSITORY', env)
      const patrolFile = requireEnv('PATROL_FILE', env)
      // The same pin the count mode carries: the body names the
      // lib-pinned PATROL_WORKFLOW_FILE, so a disagreeing env value
      // must fail loudly rather than render text about a file the
      // configuration did not name.
      if (patrolFile !== PATROL_WORKFLOW_FILE) {
        process.stderr.write(
          `workflow-failure-notify.mjs: PATROL_FILE '${patrolFile}' does not match the watched workflow '${PATROL_WORKFLOW_FILE}' (the watched file is pinned in scripts/lib/patrol-canary.mjs; update the pin and this step together)\n`,
        )
        process.exit(1)
      }
      const githubServerUrl = requireEnv('GITHUB_SERVER_URL', env)
      const canaryRunId = requireEnv('GITHUB_RUN_ID', env)
      process.stdout.write(
        renderPatrolCanaryBody({
          repository,
          githubServerUrl,
          canaryRunId,
          windowHours: String(canaryWindowHours(env)),
        }),
      )
      return 0
    }
    case 'select-tracker': {
      const repository = requireEnv('REPOSITORY', env)
      const searchTitle = requireEnv('SEARCH_TITLE', env)
      const label = env.LABEL || DEFAULT_LABEL
      const ghBin = env.GH || 'gh'
      // The dedup selection the five alerting-workflow sites pasted
      // inline (#4156, the accepted console-marketplace#1245 class):
      // one tested mode instead of five private copies. The argv is
      // env-bounded (REPOSITORY, LABEL, and the title crossing via
      // env.SEARCH_TITLE inside the jq program - gh's --jq rejects
      // the external jq binary's --arg, the docs#7861 rule, and the
      // env form is the shell-injection hardening console's #13720
      // fix established for this query) and is ledgered at this line
      // in .github/exec-sites.txt.
      const argv = buildSelectArgv(repository, label)
      const [, ...ghArgs] = argv
      let stdoutText
      try {
        stdoutText = execFileSync(ghBin, ghArgs, { encoding: 'utf8' })
      } catch (err) {
        // A dead query must fail the caller, never read as
        // no-open-issue: exit 1 with a diagnostic (the polarity rule
        // canary-run-count and the patrol's list-runs carry - a false
        // all-clear is the failure mode every detector here prevents).
        log.error('gh issue list failed', {
          repository,
          label,
          searchTitle,
          error: err instanceof Error ? err.message : String(err),
        })
        process.exit(1)
      }
      let selection
      try {
        selection = parseSelectResult(stdoutText)
      } catch (err) {
        // An unparsable response is the same broken-dedup shape: a
        // corrupt read must not pass through as an empty selection.
        log.error('unparseable gh issue list result', {
          repository,
          label,
          searchTitle,
          error: err instanceof Error ? err.message : String(err),
        })
        process.exit(1)
      }
      // The multi-match warning goes to stderr (the run log) so the
      // caller's single-number stdout assumption cannot be broken by
      // output mixing; only the selected number prints on stdout.
      if (selection.warning !== null) {
        process.stderr.write(`::warning::${selection.warning}\n`)
      }
      if (selection.number !== null) {
        process.stdout.write(`${selection.number}\n`)
      }
      return 0
    }
    case 'scheduled-staleness': {
      // The never-runs liveness coverage for the scheduled workflow
      // set (issue #4256, the mcp #1636/#1660 shape): for every entry
      // in the lib-pinned SCHEDULED_WATCH_TABLE, query the workflow's
      // NEWEST run and compare its created_at age to the entry's
      // period plus grace. A workflow whose newest run is older than
      // period + grace is late - either not triggering at all (the
      // class this detects) or running so far off its cron that its
      // consumers cannot rely on the cadence. Prints one
      // `late <file> <age>h` line per late workflow and a final
      // `late_count=<N>` line; exits 0 whether or not any workflow is
      // late (late workflows are this mode's OUTPUT, the alarm branch
      // belongs to the caller) and 1 on a failed query so a dead
      // query can never read as a clean window.
      const repository = requireEnv('REPOSITORY', env)
      const ghBin = env.GH || 'gh'
      const nowHours = () => Date.now() / 3_600_000
      const lateEntries = []
      let queried = 0
      for (const entry of SCHEDULED_WATCH_TABLE) {
        let newestCreatedAt
        try {
          // The newest run's createdAt, projected server-side. The
          // argv is env-bounded (REPOSITORY plus the lib-pinned table
          // entry's file) and is ledgered at this line in
          // .github/exec-sites.txt.
          const out = execFileSync(
            ghBin,
            [
              'run',
              'list',
              '--repo',
              repository,
              '--workflow',
              entry.file,
              '--limit',
              '1',
              '--json',
              'createdAt',
              '--jq',
              '.[0].createdAt // empty',
            ],
            { encoding: 'utf8', maxBuffer: 1024 * 1024 },
          ).trim()
          newestCreatedAt = out
        } catch (err) {
          log.error('gh run list failed', {
            repository,
            workflow: entry.file,
            error: err instanceof Error ? err.message : String(err),
          })
          process.exit(1)
        }
        // A workflow with zero runs ever is late only once its first
        // cron slot has passed (the console #25594 landing-to-first-cron
        // window); with no run to age, skip it rather than paging on
        // every canary slot between landing and first cron.
        if (newestCreatedAt === '') {
          process.stderr.write(`no runs yet for ${entry.file}; skipping (landing-to-first-cron window)\n`)
          continue
        }
        queried += 1
        const ageHours = ((Date.now() - Date.parse(newestCreatedAt)) / 3_600_000).toFixed(1)
        if (Number(ageHours) > entry.periodHours + entry.graceHours) {
          lateEntries.push({ ...entry, ageHours })
          process.stdout.write(`late ${entry.file} ${ageHours}h\n`)
        }
      }
      process.stdout.write(`late_count=${lateEntries.length}\n`)
      process.stdout.write(`queried=${queried}\n`)
      return 0
    }
    case 'scheduled-staleness-body': {
      // The alarm body for the overdue workflows, the lib's
      // renderScheduledStalenessBody through the CLI env contract:
      // LATE_FILES and LATE_AGES are the space-separated parallel
      // lists the count mode's caller collected from its late lines.
      const repository = requireEnv('REPOSITORY', env)
      const githubServerUrl = requireEnv('GITHUB_SERVER_URL', env)
      const canaryRunId = requireEnv('GITHUB_RUN_ID', env)
      const lateFiles = (env.LATE_FILES || '').split(/\s+/).filter(Boolean)
      const lateAges = (env.LATE_AGES || '').split(/\s+/).filter(Boolean)
      const late = lateFiles.map((file, i) => {
        const entry = SCHEDULED_WATCH_TABLE.find((e) => e.file === file)
        if (!entry) {
          process.stderr.write(
            `workflow-failure-notify.mjs: scheduled-staleness-body: '${file}' is not in the lib-pinned SCHEDULED_WATCH_TABLE (scripts/lib/scheduled-set-staleness.mjs); update the table and the step together\n`,
          )
          process.exit(1)
        }
        return { file, ageHours: lateAges[i] || 'unknown', periodHours: entry.periodHours, graceHours: entry.graceHours }
      })
      process.stdout.write(
        renderScheduledStalenessBody({ repository, githubServerUrl, canaryRunId, late }),
      )
      return 0
    }
    case 'scheduled-staleness-summary': {
      // The staleness window's own outcome record (issue #4299, the
      // emitter SCHEDULED_STALENESS_ROWS has described since #4256
      // with no mode producing it): the canary record's
      // scheduled_staleness leg carries the step's verdict only, and
      // the step's published late_count - the magnitude that says
      // how many of the watched set are overdue - died in the step
      // log. Runnable by hand today; the workflow half (an
      // if: always() step in alert-canary.yml reading the
      // scheduled-staleness step's outputs) needs a workflows-capable
      // lane and is specced in the runbook's spec 12 update.
      //
      // Env contract:
      //   STALENESS_STATUS - required: "pass" (the step's measured
      //                      clean arm, late_count=0), "late" (the
      //                      DETECTED state, a positive late_count -
      //                      the alarm branch belongs to the step
      //                      that filed it), or "query_error" (the
      //                      count mode exited 1 before publishing).
      //   LATE_COUNT       - the count mode's late_count value, or
      //                      the literal "unknown" after a failed
      //                      query; cross-checked against
      //                      STALENESS_STATUS the way the patrol's
      //                      STUCK_STATUS/STUCK_RUN_COUNT pair is.
      //   WATCHED          - optional: the watched-set size for the
      //                      record's watched leg (default: the
      //                      lib-pinned watch table's own length, so
      //                      a by-hand run cannot paste a stale
      //                      count).
      const repository = requireEnv('REPOSITORY', env)
      const stalenessStatus = requireEnv('STALENESS_STATUS', env)
      if (!isStalenessStatus(stalenessStatus)) {
        process.stderr.write(
          `workflow-failure-notify.mjs: scheduled-staleness-summary: STALENESS_STATUS '${stalenessStatus}' is not in the staleness vocabulary (pass|late|query_error)\n`,
        )
        process.exit(1)
      }
      const lateCountLeg =
        env.LATE_COUNT === undefined || env.LATE_COUNT === '' ? 'unknown' : env.LATE_COUNT
      // The same broken-binding cross-check the patrol's stuck legs
      // carry: only the fallback pair query_error/unknown reads as an
      // absent measurement, and each verdict requires the count
      // shape its step publishes (pass pairs with 0, late with a
      // positive integer). The record is emitted first on every path
      // past these guards so a refusal stays grep-able.
      if (stalenessStatus === 'query_error') {
        if (lateCountLeg !== 'unknown') {
          process.stderr.write(
            `workflow-failure-notify.mjs: scheduled-staleness-summary: LATE_COUNT '${lateCountLeg}' does not match STALENESS_STATUS 'query_error' (expected unknown)\n`,
          )
          process.exit(1)
        }
      } else if (!/^\d+$/.test(lateCountLeg)) {
        process.stderr.write(
          `workflow-failure-notify.mjs: scheduled-staleness-summary: LATE_COUNT '${lateCountLeg}' does not match STALENESS_STATUS '${stalenessStatus}' (expected ${stalenessStatus === 'pass' ? '0' : 'a positive integer'})\n`,
        )
        process.exit(1)
      } else if ((stalenessStatus === 'pass') !== (lateCountLeg === '0')) {
        process.stderr.write(
          `workflow-failure-notify.mjs: scheduled-staleness-summary: LATE_COUNT '${lateCountLeg}' does not match STALENESS_STATUS '${stalenessStatus}' (expected ${stalenessStatus === 'pass' ? '0' : 'a positive integer'})\n`,
        )
        process.exit(1)
      }
      let watchedLeg = SCHEDULED_WATCH_TABLE.length
      if (env.WATCHED !== undefined && env.WATCHED !== '') {
        if (!/^\d+$/.test(env.WATCHED)) {
          process.stderr.write(
            `workflow-failure-notify.mjs: scheduled-staleness-summary: WATCHED '${env.WATCHED}' is not a non-negative integer\n`,
          )
          process.exit(1)
        }
        watchedLeg = Number(env.WATCHED)
      }
      const record = buildScheduledStalenessSummaryRecord({
        status: stalenessStatus,
        lateCount: lateCountLeg,
        watched: watchedLeg,
      })
      // The event name stays a literal so the registry-drift scanner
      // (render-ci-step-summary-registry-drift.test.mjs) keeps
      // finding this emission site (the check-exec-sites-ledger
      // convention for summary() calls).
      log.summary('scheduled-staleness-summary', {
        level: record.level,
        status: record.status,
        late_count: record.late_count,
        watched: record.watched,
      })
      appendStepSummaryTable(
        'Scheduled-Set Staleness',
        SCHEDULED_STALENESS_ROWS.map(([key, label]) => [label, record[key]]),
        { env, appendFile: appendFileSync },
      )
      // Emit-before-exit (the patrol-summary contract): "late" is the
      // DETECTED state and stays exit 0 here - the alarm exit belongs
      // to the count step that filed - while "query_error" exits 1
      // after the emission so an if: always() record step re-reddens
      // the run instead of washing a dead query green.
      if (record.status === 'query_error') process.exit(1)
      return 0
    }
    case 'canary-summary': {
      // The canary run's outcome record (the patrol-summary shape
      // applied one workflow short): the canary is the alerting
      // layer's own watchdog, and without this mode its green runs
      // leave nothing grep-able behind - a clean window, a detected
      // dead alert/patrol, and a dead query are indistinguishable
      // from the job log alone. Keyed on CANARY_STATUS, never the
      // count alone: the count cannot distinguish a clean window
      // from a dead query, and keying on the count is exactly how a
      // failed query reads as clean. The record is emitted first
      // (so a failure is still grep-able), then the exit status
      // carries it to the job conclusion for an if: always() step -
      // the same contract patrol-summary holds for the patrol job.
      const repository = requireEnv('REPOSITORY', env)
      const status = requireEnv('CANARY_STATUS', env)
      const runCount = requireEnv('RUN_COUNT', env)
      // The patrol-liveness leg (the SECOND detector window a canary
      // run measures, the tap #978 shape): PATROL_LIVENESS carries
      // the patrol-liveness step's outcome, unbound legs default to
      // the literal "unknown" - never "success" - so an absent
      // measurement cannot read as a measured-clean window, and an
      // out-of-vocabulary value fails fast rather than riding the
      // record as though it were measured.
      const patrolLiveness = env.PATROL_LIVENESS || 'unknown'
      if (!isPatrolLivenessValue(patrolLiveness)) {
        process.stderr.write(
          `workflow-failure-notify.mjs: canary-summary: PATROL_LIVENESS '${patrolLiveness}' is not in the step-outcome vocabulary (success|failure|skipped|cancelled) or 'unknown'\n`,
        )
        process.exit(1)
      }
      // The scheduled-set staleness leg (issue #4256, the third
      // detector window): SCHEDULED_STALENESS carries the
      // scheduled-staleness step's outcome with the same
      // absent-measurement default - "unknown", never "success" - so
      // a dropped binding cannot read as a measured-clean cadence
      // window for the scheduled set.
      const scheduledStaleness = env.SCHEDULED_STALENESS || 'unknown'
      if (!isPatrolLivenessValue(scheduledStaleness)) {
        process.stderr.write(
          `workflow-failure-notify.mjs: canary-summary: SCHEDULED_STALENESS '${scheduledStaleness}' is not in the step-outcome vocabulary (success|failure|skipped|cancelled) or 'unknown'\n`,
        )
        process.exit(1)
      }
      // The alert-health step's outcome leg (spec 16, the fourth
      // writer of a filing on a pass-status run): ALERT_HEALTH
      // carries the alert-health step's outcome with the same
      // absent-measurement default - "unknown", never "success" - so
      // a dropped binding cannot read as a measured-green health
      // window. The leg feeds the status/action coherence check's
      // health conditioning: the health step's detected exit 1
      // SKIPS the two later windows (patrol-liveness and
      // scheduled-staleness), so the wired record of a health
      // detection reads both liveness legs "skipped" and its action
      // the health step's filing - a pair the pre-health guard
      // refused as a crossed binding, exiting 1 before any emission
      // on the canary's own successful detection.
      const alertHealth = env.ALERT_HEALTH || 'unknown'
      if (!isPatrolLivenessValue(alertHealth)) {
        process.stderr.write(
          `workflow-failure-notify.mjs: canary-summary: ALERT_HEALTH '${alertHealth}' is not in the step-outcome vocabulary (success|failure|skipped|cancelled) or 'unknown'\n`,
        )
        process.exit(1)
      }
      // The second window's magnitude leg (issue #4299): the
      // patrol-liveness step publishes run_count to $GITHUB_OUTPUT,
      // and the record step binds only its outcome - so the count
      // dies in the step log and a detected-then-cleared window is
      // indistinguishable from a still-firing one. The leg is
      // optional with the absent-measurement default (the literal
      // "unknown", never a number). A bound value must be a
      // non-negative integer - the shape the step's -gt 0 guard
      // publishes - and a count bound while its status leg still
      // reads the absent-measurement "unknown" is a broken binding
      // that exits 1 before any emission (a partial record reads as
      // a run that happened). The cross-check is deliberately
      // polarity-only, not count-classifying: PATROL_LIVENESS is a
      // STEP OUTCOME (the wired binding reads
      // steps.patrol-liveness.outcome), which a filing-arm failure
      // sets while the step's count write never landed (a dead
      // select-tracker query exits before the -gt 0 arm, a `gh issue
      // comment` failure exits after it), so requiring a positive
      // count under "failure" would refuse the wired run's own
      // record - the exact refusal shape the #4263 coherence
      // landing had to widen past.
      const patrolRunCount = env.PATROL_RUN_COUNT === undefined || env.PATROL_RUN_COUNT === '' ? 'unknown' : env.PATROL_RUN_COUNT
      if (patrolRunCount !== 'unknown' && !/^\d+$/.test(patrolRunCount)) {
        process.stderr.write(
          `workflow-failure-notify.mjs: canary-summary: PATROL_RUN_COUNT '${patrolRunCount}' is neither the literal unknown nor a non-negative integer\n`,
        )
        process.exit(1)
      }
      if (patrolLiveness === 'unknown' && patrolRunCount !== 'unknown') {
        process.stderr.write(
          `workflow-failure-notify.mjs: canary-summary: PATROL_RUN_COUNT '${patrolRunCount}' does not match PATROL_LIVENESS 'unknown' (expected unknown)\n`,
        )
        process.exit(1)
      }
      // The third window's magnitude leg (the same #4299 shape, one
      // window later): the scheduled-staleness step publishes
      // late_count to $GITHUB_OUTPUT, and the same polarity-only
      // cross-check applies against SCHEDULED_STALENESS - a bound
      // count must be a non-negative integer (its -eq 0 guard
      // publishes exactly 0 on the clean arm), and unknown status +
      // numeric count is the broken-binding pair. The step's
      // outcome leg is likewise a step outcome, not a count
      // classification, so no positive-count requirement rides the
      // "failure" outcome either.
      const lateCount = env.LATE_COUNT === undefined || env.LATE_COUNT === '' ? 'unknown' : env.LATE_COUNT
      if (lateCount !== 'unknown' && !/^\d+$/.test(lateCount)) {
        process.stderr.write(
          `workflow-failure-notify.mjs: canary-summary: LATE_COUNT '${lateCount}' is neither the literal unknown nor a non-negative integer\n`,
        )
        process.exit(1)
      }
      if (scheduledStaleness === 'unknown' && lateCount !== 'unknown') {
        process.stderr.write(
          `workflow-failure-notify.mjs: canary-summary: LATE_COUNT '${lateCount}' does not match SCHEDULED_STALENESS 'unknown' (expected unknown)\n`,
        )
        process.exit(1)
      }
      // The fourth window's magnitude legs (issue #4299's shape one
      // window later): the alert-health step publishes its
      // failure_count/total pair to $GITHUB_OUTPUT ahead of its
      // -eq 0 guard, and the record step binds only the window's
      // outcome (ALERT_HEALTH) - so the pair that says how many of
      // the alert's runs are failing, of how many, dies in the step
      // log while the tracker the alarm files carries it. The legs
      // are optional with the absent-measurement default (the
      // literal "unknown", never a number), the same polarity-only
      // cross-checks the other magnitude legs carry: a bound value
      // must be a non-negative integer, and a count bound while
      // ALERT_HEALTH still reads the absent-measurement "unknown"
      // is a broken binding that exits 1 before any emission. The
      // total leg exists because the pair is the verdict's
      // denominator: failure_count=0 over total=0 is the liveness
      // step's alarm (an empty window), while failure_count=0 over
      // total=100 is a measured-clean fleet - indistinguishable
      // magnitudes with opposite meanings.
      const alertFailureCount = env.ALERT_FAILURE_COUNT === undefined || env.ALERT_FAILURE_COUNT === '' ? 'unknown' : env.ALERT_FAILURE_COUNT
      if (alertFailureCount !== 'unknown' && !/^\d+$/.test(alertFailureCount)) {
        process.stderr.write(
          `workflow-failure-notify.mjs: canary-summary: ALERT_FAILURE_COUNT '${alertFailureCount}' is neither the literal unknown nor a non-negative integer\n`,
        )
        process.exit(1)
      }
      if (alertHealth === 'unknown' && alertFailureCount !== 'unknown') {
        process.stderr.write(
          `workflow-failure-notify.mjs: canary-summary: ALERT_FAILURE_COUNT '${alertFailureCount}' does not match ALERT_HEALTH 'unknown' (expected unknown)\n`,
        )
        process.exit(1)
      }
      const alertTotalRuns = env.ALERT_TOTAL_RUNS === undefined || env.ALERT_TOTAL_RUNS === '' ? 'unknown' : env.ALERT_TOTAL_RUNS
      if (alertTotalRuns !== 'unknown' && !/^\d+$/.test(alertTotalRuns)) {
        process.stderr.write(
          `workflow-failure-notify.mjs: canary-summary: ALERT_TOTAL_RUNS '${alertTotalRuns}' is neither the literal unknown nor a non-negative integer\n`,
        )
        process.exit(1)
      }
      if (alertHealth === 'unknown' && alertTotalRuns !== 'unknown') {
        process.stderr.write(
          `workflow-failure-notify.mjs: canary-summary: ALERT_TOTAL_RUNS '${alertTotalRuns}' does not match ALERT_HEALTH 'unknown' (expected unknown)\n`,
        )
        process.exit(1)
      }
      // The run-wide action leg (issue #4249's fold, the #4238
      // PATROL_ACTION class ported to the canary's own record - the
      // last unguarded leg): CANARY_ACTION carries what the canary
      // run DID about the windows it measured. The same fail-fast
      // vocabulary guard the patrol-liveness leg carries: a typo'd
      // binding (a renamed word, a sibling's vocabulary carried over)
      // exits 1 without emitting a record that reads as a run that
      // happened. The leg defaults to "unknown" - never "none", the
      // measured did-nothing word - and until the workflow half lands
      // its pass-arm canary_action=none write (specced in the fold
      // comment on the tracker), "unknown" is the honest reading on
      // every green run.
      const canaryAction = env.CANARY_ACTION || 'unknown'
      if (!isCanaryActionValue(canaryAction)) {
        process.stderr.write(
          `workflow-failure-notify.mjs: canary-summary: CANARY_ACTION '${canaryAction}' is not in the action vocabulary (none|issue|comment|skipped|unknown)\n`,
        )
        process.exit(1)
      }
      // The status/action pair coherence (the same broken-hand-off
      // class the #4238 PATROL_ACTION pair checks reject), keyed on
      // the canary workflow's own step gating: a pass window never
      // reaches the alert window's filing arms (a filing action on a
      // pass status is the PATROL window's or the scheduled-set
      // window's alarm, coherent only with those steps' detected
      // failure outcomes), a stale window's alarm always reached its
      // write (so none/skipped is the invisible-filing shape), and a
      // dead alert query skips the patrol step entirely (nothing
      // could have filed). An unknown action keeps every status -
      // the one-sided rule the sibling coherence guards carry (a
      // by-hand run that binds nothing is unmeasured, not wrong).
      if (
        !canaryActionCoheres({
          status,
          action: canaryAction,
          patrolLiveness,
          scheduledStaleness,
          alertHealth,
        })
      ) {
        process.stderr.write(
          `workflow-failure-notify.mjs: canary-summary: CANARY_ACTION '${canaryAction}' does not cohere with CANARY_STATUS '${status}' (patrol_liveness '${patrolLiveness}', scheduled_staleness '${scheduledStaleness}', alert_health '${alertHealth}')\n`,
        )
        process.exit(1)
      }
      const record = buildCanarySummaryRecord({
        status,
        runCount,
        windowHours: canaryWindowHours(env),
        action: canaryAction,
        patrolLiveness,
        scheduledStaleness,
        patrolRunCount,
        lateCount,
        alertHealth,
        alertFailureCount,
        alertTotalRuns,
      })
      // The event name stays a literal so the registry-drift scanner
      // (render-ci-step-summary-registry-drift.test.mjs) keeps
      // finding this emission site (the check-exec-sites-ledger
      // convention for summary() calls).
      log.summary('alert-canary-summary', {
        level: record.level,
        status: record.status,
        run_count: record.run_count,
        patrol_liveness: record.patrol_liveness,
        scheduled_staleness: record.scheduled_staleness,
        patrol_run_count: record.patrol_run_count,
        late_count: record.late_count,
        alert_health: record.alert_health,
        alert_failure_count: record.alert_failure_count,
        alert_total_runs: record.alert_total_runs,
        window_hours: record.window_hours,
        action: record.action,
      })
      appendStepSummaryTable(
        'Alert Workflow Canary',
        CANARY_SUMMARY_ROWS.map(([key, label]) => [label, record[key]]),
        { env, appendFile: appendFileSync },
      )
      // A query_error (or an unexpected status value) must not read
      // as a passing canary: exit 1 after the record. "stale" is the
      // canary DETECTING its class (the alarm branch belongs to the
      // workflow's issue/comment steps), the same distinction
      // patrol-summary draws for "burst". A "failure" on the patrol
      // liveness leg is that step's DETECTED state, not a canary
      // record error - its alarm branch belongs to the step that
      // filed it, so the leg does not add an exit-1 arm here.
      // process.exit, not a returned code: this CLI's entrypoint
      // calls main() without propagating its return value.
      if (record.status !== 'pass' && record.status !== 'stale') process.exit(1)
      return 0
    }
    default:
      process.stderr.write(
        `workflow-failure-notify.mjs: unknown mode '${mode}' (expected comment-body|issue-body|failed-jobs|canary-run-count|canary-body|alert-canary-failure-count|alert-canary-failure-body|patrol-canary-run-count|patrol-canary-body|select-tracker|scheduled-staleness|scheduled-staleness-body|scheduled-staleness-summary|canary-summary)\n`,
      )
      process.exit(1)
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main(process.argv[2])
}
