#!/usr/bin/env node
/**
 * inline-drift-summary.mjs
 *
 * Thin CLI for the "scripts/ workflow inline-drift gate" check's
 * CI-observability record (`.github/workflows/scripts-tests.yml`'s
 * `workflow-inline-drift` job, the gate for issue #4156), the pure
 * helpers living in `scripts/lib/inline-drift-summary.mjs`. Emits one
 * bounded `inline-drift-summary` JSON line on stdout via the shared
 * `scripts/lib/logger.mjs` `summary()` helper (status, job,
 * workflow_count, run_block_count, pair_count, warning_only,
 * repository) plus the `$GITHUB_STEP_SUMMARY` table when that variable
 * is set, mirroring the convention every repo-local gate job already
 * carries (see the lib module's header for the inventory this closes;
 * issue #4432).
 *
 * This is the pushable script half of the split: the workflow half is
 * one `if: always()` step in the `workflow-inline-drift` job of
 * `.github/workflows/scripts-tests.yml` (Prevention spec 21 in
 * runbooks/incident-response-scheduled-workflow-failure/prevention-specs.md
 * carries its exact YAML), which needs a workflows-capable lane this
 * repository's App-tier automation does not hold. Until that lane
 * lands the step, the script is runnable by hand from any checkout.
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
 *   DRIFTED_PAIRS   - optional: the gate's own published drifted-pair
 *                     count (a digit string). An empty or
 *                     non-numeric value reads as the literal
 *                     "unknown" in the record - never a coerced zero,
 *                     because an absent measurement must not read as a
 *                     measured clean window.
 *   REPOSITORY      - optional: "owner/name" for the record; defaults
 *                     to the literal "unknown".
 *   WORKFLOWS_DIR   - optional: override the scanned directory (used
 *                     by tests; default `<repoRoot>/.github/workflows`).
 *
 * Exit status: 0 on a measured `pass` or `warn` (the warning-only
 * ceiling holding a detection green is the gate working, not a
 * failure), 1 on `fail` and `unknown` AFTER emitting the record
 * (emit-before-exit, the `patrol-summary` contract: an unmeasured leg
 * must not read as a green step in the exit contract either; the
 * wired step always passes a real outcome so the `unknown` arm is the
 * drift guard).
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
  countRunBlocks,
  countWorkflowFiles,
  defaultWorkflowsDir,
  INLINE_DRIFT_JOB,
  INLINE_DRIFT_SUMMARY_ROWS,
  parseDriftedPairs,
  validateInlineDriftCliEnv,
} from './lib/inline-drift-summary.mjs'

const log = createLogger('inline-drift-summary')

// The repo root the derived counts walk from when WORKFLOWS_DIR is
// not bound (tests inject their own directory through env).
const SCRIPTS_DIR = fileURLToPath(new URL('.', import.meta.url))
const REPO_ROOT = join(SCRIPTS_DIR, '..')

/**
 * In-process CLI entry, exported for unit testing (the runCli
 * convention of the sibling scripts, required by the per-file
 * statement-coverage floor: v8 attributes no spawned child's
 * execution to the file under test, the #3398 class).
 *
 * The required env leg arrives pre-validated by
 * `validateInlineDriftCliEnv` in the lib module (the
 * `validateScanCliEnv` shape), so this function holds only the
 * count/emit/exit half. Each dependency below is injectable - the
 * tests drive the wiring without spawning a process - and the return
 * value is the POSIX exit code, never process.exit.
 */
export function runCli(seams = {}) {
  const {
    env = process.env,
    stdout = console.log,
    stderr = console.error,
    appendFile = appendFileSync,
    logger = log,
    countFiles = (dir) => countWorkflowFiles(dir),
    countBlocks = (dir) => countRunBlocks(dir),
  } = seams
  const { error, jobStatus } = validateInlineDriftCliEnv(env)
  if (error) {
    stderr(error)
    return 1
  }

  const workflowsDir = env.WORKFLOWS_DIR || defaultWorkflowsDir(REPO_ROOT)
  const workflowCount = countFiles(workflowsDir)
  const runBlockCount = countBlocks(workflowsDir)
  const driftedPairs = parseDriftedPairs(env.DRIFTED_PAIRS)
  const record = buildInlineDriftSummaryRecord({
    jobStatus,
    workflowCount,
    runBlockCount,
    driftedPairs,
    repository: env.REPOSITORY,
  })

  stdout(
    `Inline-drift gate (${INLINE_DRIFT_JOB} job): ${record.workflow_count} workflow(s) / ` +
      `${record.run_block_count} run block(s) compared, ${record.pair_count} drifted pair(s), ` +
      `job ${jobStatus} -> status ${record.status}.`,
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
    'Inline-Drift Gate Summary',
    INLINE_DRIFT_SUMMARY_ROWS.map(([key, label]) => [label, record[key]]),
    { env, appendFile },
  )

  // Emit-before-exit: the record is already out (grep-able on every
  // path); the exit code now carries a non-pass/non-warn status to the
  // job conclusion. `warn` is the gate DETECTING drifted pairs its
  // warning-only ceiling held green - exit 0, the same polarity the
  // gate itself carries under WARNING_ONLY.
  if (record.status === 'pass' || record.status === 'warn') return 0
  return 1
}

// Script-invocation guard: runCli() runs only when this file is the
// node entry point, never on import (the behavior suite exercises the
// wiring in-process, mirroring the sibling summary CLIs).
if (process.argv[1] && fileURLToPath(import.meta.url) === join(process.argv[1])) {
  process.exit(runCli())
}
