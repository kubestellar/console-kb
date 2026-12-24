#!/usr/bin/env node
/**
 * inline-drift-summary.mjs
 *
 * Thin CLI for the `workflow-inline-drift` job's CI-observability
 * record (`.github/workflows/scripts-tests.yml`'s gate job, which
 * runs `python3 scripts/check_workflow_inline_drift.py` beside its
 * python unittest suite), the pure helpers living in
 * `scripts/lib/inline-drift-summary.mjs`. Emits one bounded
 * `inline-drift-summary` JSON line on stdout via the shared
 * `scripts/lib/logger.mjs` `summary()` helper (level, status, job,
 * workflow_count, run_block_count, pair_count, warning_only,
 * repository) plus the `$GITHUB_STEP_SUMMARY` table when that
 * variable is set, mirroring the convention every repo-local gate job
 * already carries (see the lib module's header for the inventory
 * this closes, issue #4432).
 *
 * This is the pushable script half of the split: the workflow half is
 * one `if: always()` step appended to the `workflow-inline-drift`
 * job's step list (Prevention spec 21 in
 * runbooks/incident-response-scheduled-workflow-failure/prevention-specs.md
 * carries its exact YAML), which needs a workflows-capable lane this
 * repository's App-tier automation does not hold. Until that lane
 * lands the step, the mode is runnable by hand from any checkout.
 *
 * Usage (the workflow step's exact shape):
 *
 *   GATE_JOB_STATUS="${{ job.status }}" \
 *   DRIFTED_PAIRS="${{ steps.gate.outputs.pair_count || '' }}" \
 *   REPOSITORY="${{ github.repository }}" \
 *   node scripts/inline-drift-summary.mjs
 *
 * Env contract:
 *   GATE_JOB_STATUS - required: the gate job's own outcome
 *                     (success|failure|cancelled|skipped), or the
 *                     literal "unknown" when the caller cannot know.
 *                     Validated against the vocabulary; an
 *                     out-of-vocabulary value exits 1 before any
 *                     emission (a mis-bound env var must not ride the
 *                     record as though it were measured).
 *   DRIFTED_PAIRS   - optional: the drifted-copy pair count the gate
 *                     measured, as published by the gate's own output.
 *                     Absent or empty reads as the literal "unknown"
 *                     on the record (never a coerced zero - the
 *                     absent-measurement rule); a non-numeric value
 *                     fails fast the same way the status does.
 *   REPOSITORY      - optional: "owner/name" for the record; defaults
 *                     to the literal "unknown".
 *   WORKFLOWS_DIR   - optional: override the scanned directory (used
 *                     by tests; default `<repoRoot>/.github/workflows`).
 *
 * Exit status: 0 on a measured `pass` or `warn` (warn is the gate
 * DETECTING its class under its warning-only ceiling - the alarm
 * belongs to the gate's own `::warning::` annotations, the same
 * distinction `patrol-summary` draws for `burst`), 1 on `fail` and
 * `unknown` AFTER emitting the record (emit-before-exit, the
 * `patrol-summary` contract: an unmeasured leg must not read as a
 * green step in the exit contract either; the wired step always
 * passes a real outcome so the `unknown` arm is the drift guard).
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
  buildInlineDriftSummaryRecord,
  countWorkflowsAndRunBlocks,
  defaultWorkflowsDir,
  INLINE_DRIFT_SUMMARY_ROWS,
  INLINE_DRIFT_WORKFLOW_FILE,
  isJobStatusValue,
} from './lib/inline-drift-summary.mjs'

const log = createLogger('inline-drift-summary')

const SCRIPTS_DIR = fileURLToPath(new URL('.', import.meta.url))
const REPO_ROOT = join(SCRIPTS_DIR, '..')

/**
 * Reads the DRIFTED_PAIRS env var into the pair count the record
 * carries: an absent or empty value is the absent measurement (null,
 * rendered as the literal "unknown" on the record); a non-negative
 * integer string is the gate's own measurement. Anything else is a
 * caller bug and fails fast rather than riding the record.
 *
 * @param {string|undefined} raw
 * @returns {number|null}
 */
export function parsePairCount(raw) {
  if (raw === undefined || raw === '') return null
  if (!/^\d+$/.test(String(raw).trim())) return NaN
  return Number(String(raw).trim())
}

/**
 * In-process CLI entry, exported for unit testing (the runCli
 * convention of the sibling scripts; the #3398 in-process
 * requirement: v8 does not attribute spawned-subprocess coverage, and
 * the per-file `CLI_ENTRY_FLOORS` gate ratchets on the measured
 * ratio, so a spawn-only suite for this script would measure it as
 * uncovered and drop it below its floor).
 *
 * `env`, `stdout`, `stderr`, `appendFile`, `logger` and `countWalk`
 * are injectable so tests drive the wiring without spawning a
 * process. Returns a POSIX exit code instead of calling process.exit.
 */
export function runCli({
  env = process.env,
  stdout = console.log,
  stderr = console.error,
  appendFile = appendFileSync,
  logger = log,
  countWalk = (dir) => countWorkflowsAndRunBlocks(dir),
} = {}) {
  const jobStatus = env.GATE_JOB_STATUS
  if (!jobStatus) {
    stderr('inline-drift-summary.mjs: missing required env var GATE_JOB_STATUS')
    return 1
  }
  if (!isJobStatusValue(jobStatus)) {
    stderr(
      `inline-drift-summary.mjs: GATE_JOB_STATUS '${jobStatus}' is not in the job-outcome vocabulary (success|failure|cancelled|skipped|unknown)`,
    )
    return 1
  }

  const pairCount = parsePairCount(env.DRIFTED_PAIRS)
  if (Number.isNaN(pairCount)) {
    stderr(
      `inline-drift-summary.mjs: DRIFTED_PAIRS '${env.DRIFTED_PAIRS}' is not a non-negative integer count`,
    )
    return 1
  }

  const workflowsDir = env.WORKFLOWS_DIR || defaultWorkflowsDir(REPO_ROOT)
  const counts = countWalk(workflowsDir)
  const record = buildInlineDriftSummaryRecord({
    jobStatus,
    pairCount,
    workflowCount: counts.workflow_count,
    runBlockCount: counts.run_block_count,
    repository: env.REPOSITORY,
  })

  stdout(
    `Inline-drift gate (${INLINE_DRIFT_WORKFLOW_FILE}): ${counts.workflow_count} workflow(s) / ${counts.run_block_count} run block(s) compared, ${record.pair_count} drifted pair(s), job ${jobStatus} -> status ${record.status}.`,
  )
  // The event name stays a literal so the registry-drift scanner
  // (render-ci-step-summary-registry-drift.test.mjs) keeps finding
  // this emission site (the check-exec-sites-ledger convention for
  // summary() calls).
  logger.summary('inline-drift-summary', {
    level: record.level,
    status: record.status,
    job: record.job,
    workflow_count: record.workflow_count,
    run_block_count: record.run_block_count,
    pair_count: record.pair_count,
    warning_only: record.warning_only,
    repository: record.repository,
  })
  appendStepSummaryTable(
    'Inline-drift gate',
    INLINE_DRIFT_SUMMARY_ROWS.map(([key, label]) => [label, record[key]]),
    { env, appendFile },
  )

  // A fail or unknown must not read as a passing gate job: the record
  // is emitted first (grep-able on every path), then the exit status
  // carries it to the job conclusion for an if: always() step. A warn
  // stays 0 - the warning-only ceiling already holds the job green
  // and the record names the detected state.
  if (record.status !== 'pass' && record.status !== 'warn') return 1
  return 0
}

// Run runCli() only when invoked as a script; skip on import so the
// behavior tests can exercise the wiring without spawning a process
// (mirrors lint-summary.mjs).
if (process.argv[1] && fileURLToPath(import.meta.url) === join(process.argv[1])) {
  process.exit(runCli())
}
