#!/usr/bin/env node
/**
 * alert-issue-summary.mjs
 *
 * Thin CLI for the alert dispatch workflow's CI-observability record
 * (`.github/workflows/scheduled-workflow-failure-issue.yml`, "Open
 * Issue on Scheduled Workflow Failure"), the pure helpers living in
 * `scripts/lib/alert-issue-summary.mjs`. Emits one bounded
 * `alert-issue-summary` JSON line on stdout via the shared
 * `scripts/lib/logger.mjs` `summary()` helper (status, job, action,
 * watched_count, repository) plus the `$GITHUB_STEP_SUMMARY` table
 * when that variable is set, mirroring the convention every
 * alerting-layer surface already carries (the patrol's
 * patrol-summary, the canary's canary-summary, the scan-summary
 * steps - see the lib module's header for the inventory this closes;
 * issue #4296's folded finding, the homebrew-tap #1113 /
 * console-marketplace #1428 class).
 *
 * This is the pushable script half of the split: the workflow half is
 * one `if: always()` step at the end of the workflow's `open-issue`
 * job plus the two filing steps' write-ahead `alert_issue_action=`
 * output re-publications (the runbook's Prevention spec 19 carries
 * the exact YAML), which needs a workflows-capable lane this
 * repository's App-tier automation does not hold. Until that lane
 * lands the step, the record is runnable by hand from any checkout.
 *
 * Usage (the workflow step's exact shape):
 *
 *   ALERT_ISSUE_JOB_STATUS="${{ job.status }}" \
 *   ALERT_ISSUE_ACTION="${{ steps.comment.outputs.alert_issue_action || steps.open.outputs.alert_issue_action || 'unknown' }}" \
 *   REPOSITORY="${{ github.repository }}" \
 *   node scripts/alert-issue-summary.mjs
 *
 * Env contract:
 *   ALERT_ISSUE_JOB_STATUS - required: the job's own outcome
 *                     (success|failure|cancelled|skipped), or the
 *                     literal "unknown" when the caller cannot know.
 *                     Validated against the vocabulary; an
 *                     out-of-vocabulary value exits 1 before any
 *                     emission (a mis-bound env var must not ride the
 *                     record as though it were measured).
 *   ALERT_ISSUE_ACTION   - optional: what the filing arm did
 *                     (comment|issue|none); unbound maps to the
 *                     literal "unknown" - never "none" - so a
 *                     gated-out run and a measured did-nothing stay
 *                     distinguishable. A skipped job status cannot
 *                     carry a filing action (the coherence guard).
 *   REPOSITORY          - optional: "owner/name" for the record;
 *                     defaults to the literal "unknown".
 *   WORKFLOWS_DIR       - optional: override the directory the
 *                     watch-list count is derived from (used by
 *                     tests; default `<repoRoot>/.github/workflows`).
 *
 * Exit status: 0 on a measured `pass` or `skip` (skipped is this
 * job's correct, by-design state for a green source run - the record
 * exists to name it, not to fail it; the polarity the homebrew-tap
 * sibling's landed script carries), 1 on `fail` and `unknown` AFTER
 * emitting the record (emit-before-exit, the `patrol-summary`
 * contract: an unmeasured leg must not read as a green step in the
 * exit contract either; the wired step always passes a real outcome
 * so the `unknown` arm is the drift guard).
 *
 * No exporter, metrics backend, or external data flow: stdout /
 * `$GITHUB_STEP_SUMMARY` only, bounded fields only.
 */
import { appendFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { createLogger } from './lib/logger.mjs'
import { appendStepSummaryTable } from './lib/step-summary-table.mjs'
import {
  ALERT_ISSUE_SUMMARY_ROWS,
  ALERT_ISSUE_WORKFLOW_FILE,
  buildAlertIssueSummaryRecord,
  countWatchedWorkflows,
  defaultWorkflowsDir,
  validateAlertIssueCliEnv,
} from './lib/alert-issue-summary.mjs'

// The dispatch record's component name, and the repository root the
// watch-list count is derived from (overridable through WORKFLOWS_DIR
// for tests and by-hand runs).
const log = createLogger('alert-issue-summary')
const REPO_ROOT = join(fileURLToPath(new URL('.', import.meta.url)), '..')

// Testable entry point for this emitter. The env pair arrives
// pre-validated by `validateAlertIssueCliEnv` in the lib module, so
// this function holds only the emit/exit half (the same seam
// `validateScanCliEnv` cut for the scan-summary CLI, keeping the two
// summary CLIs structurally distinct for the duplication ratchet);
// v8 attributes no spawned-subprocess coverage to the file under
// test (#3398), and every dependency is injectable so the per-file
// `CLI_ENTRY_FLOORS` gate measures this path. The POSIX exit code is
// the return value, never process.exit.
export function runCli({
  env = process.env,
  stdout = console.log,
  stderr = console.error,
  appendFile = appendFileSync,
  logger = log,
  countWatched = (dir) => countWatchedWorkflows(dir),
} = {}) {
  const { error, jobStatus, action } = validateAlertIssueCliEnv(env)
  if (error) {
    stderr(error)
    return 1
  }

  const workflowsDir = env.WORKFLOWS_DIR || defaultWorkflowsDir(REPO_ROOT)
  const watchedCount = countWatched(workflowsDir)
  const record = buildAlertIssueSummaryRecord({
    jobStatus,
    action,
    repository: env.REPOSITORY,
    watchedCount,
  })

  stdout(
    `Alert dispatch record (${ALERT_ISSUE_WORKFLOW_FILE}, job ${record.job}): job ${jobStatus} -> status ${record.status}, action ${record.action}, ${record.watched_count} workflow(s) watched.`,
  )
  // The event name stays a literal so the registry-drift scanner
  // (render-ci-step-summary-registry-drift.test.mjs) keeps finding
  // this emission site (the check-exec-sites-ledger convention for
  // summary() calls).
  logger.summary('alert-issue-summary', {
    level: record.level,
    status: record.status,
    job: record.job,
    action: record.action,
    watched_count: record.watched_count,
    repository: record.repository,
  })
  appendStepSummaryTable(
    'Alert Dispatch Summary',
    ALERT_ISSUE_SUMMARY_ROWS.map(([key, label]) => [label, record[key]]),
    { env, appendFile },
  )

  // Emit-before-exit: the record is already out (grep-able on every
  // path); the exit code now carries a non-pass status to the job
  // conclusion so an if: always() summary step re-reddens a failed
  // run without ever washing it green. `skip` is the job's correct
  // by-design state for a green source run, and `unknown` must not
  // read as green either (the drift-guard arm).
  return record.status === 'pass' || record.status === 'skip' ? 0 : 1
}

// Script-invocation guard: runCli() runs only when this file is the
// node entry point, never on import (the behavior suite exercises the
// wiring in-process, mirroring the sibling summary CLIs).
if (process.argv[1] && fileURLToPath(import.meta.url) === join(process.argv[1])) {
  process.exit(runCli())
}
