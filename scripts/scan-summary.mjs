#!/usr/bin/env node
/**
 * scan-summary.mjs
 *
 * Thin CLI for the three runbook-Scope workflows that run no repo
 * script (`.github/workflows/codeql.yml`, `.github/workflows/
 * scorecard.yml`, `.github/workflows/stale.yml`), the pure helpers
 * living in `scripts/lib/scan-summary.mjs`. Emits one bounded
 * `scan-summary` JSON line on stdout via the shared
 * `scripts/lib/logger.mjs` `summary()` helper (status, workflow, job,
 * matrix, repository) plus the `$GITHUB_STEP_SUMMARY` table when that
 * variable is set, mirroring the convention every Scope-table workflow
 * that runs a repo script already carries (see the lib module's header
 * for the inventory this closes; issue #4282).
 *
 * This is the pushable script half of the split: the workflow half is
 * one `if: always()` step per workflow (Prevention spec 17 in
 * runbooks/incident-response-scheduled-workflow-failure/prevention-specs.md
 * carries its exact YAML), which needs a workflows-capable lane this
 * repository's App-tier automation does not hold. Until that lane
 * lands the steps, the script is runnable by hand from any checkout.
 *
 * Usage (the workflow step's exact shape):
 *
 *   SCAN_JOB_STATUS="${{ job.status }}" \
 *   SCAN_WORKFLOW="codeql" \
 *   REPOSITORY="${{ github.repository }}" \
 *   node scripts/scan-summary.mjs
 *
 * Env contract:
 *   SCAN_JOB_STATUS - required: the job's own outcome
 *                     (success|failure|cancelled|skipped), or the
 *                     literal "unknown" when the caller cannot know.
 *                     Validated against the vocabulary; an
 *                     out-of-vocabulary value exits 1 before any
 *                     emission (a mis-bound env var must not ride the
 *                     record as though it were measured).
 *   SCAN_WORKFLOW   - required: which of the three workflows the
 *                     record describes (codeql|scorecard|stale).
 *                     Validated against SCAN_WORKFLOW_JOBS; an
 *                     out-of-vocabulary value exits 1 before any
 *                     emission (a record naming a workflow this
 *                     repository does not run would describe a check
 *                     nobody can find).
 *   REPOSITORY      - optional: "owner/name" for the record; defaults
 *                     to the literal "unknown".
 *
 * Exit status: 0 on a measured `pass`, 1 on `fail` and `unknown`
 * AFTER emitting the record (emit-before-exit, the `patrol-summary`
 * contract: an unmeasured leg must not read as a green step in the
 * exit contract either; the wired step always passes a real outcome so
 * the `unknown` arm is the drift guard).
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
  buildScanSummaryRecord,
  SCAN_SUMMARY_ROWS,
  SCAN_WORKFLOW_JOBS,
  validateScanCliEnv,
} from './lib/scan-summary.mjs'

const log = createLogger('scan-summary')

/**
 * In-process CLI entry for the tests (the runCli convention of the
 * sibling scripts, required by the per-file `CLI_ENTRY_FLOORS` gate:
 * v8 attributes no spawned-subprocess coverage to the file under
 * test, the #3398 class, so a spawn-only suite would read this file
 * as uncovered and drop it below its floor).
 *
 * The env pair arrives pre-validated by `validateScanCliEnv` in the
 * lib module - the CLI holds only the emit/exit half, which keeps the
 * two summary CLIs structurally distinct for the duplication ratchet.
 *
 * Every dependency is injectable (`env`, `stdout`, `stderr`,
 * `appendFile`, `logger`); the return value is the POSIX exit code.
 */
export function runCli({
  logger = log,
  env = process.env,
  stdout = console.log,
  stderr = console.error,
  appendFile = appendFileSync,
} = {}) {
  const { error, jobStatus, workflow } = validateScanCliEnv(env)
  if (error) {
    stderr(error)
    return 1
  }

  const record = buildScanSummaryRecord({
    jobStatus,
    workflow,
    repository: env.REPOSITORY,
  })

  const entry = SCAN_WORKFLOW_JOBS[workflow]
  stdout(
    `Scan record (${entry.workflowFile}, job ${record.job}): job ${jobStatus} -> status ${record.status}.`,
  )
  // The event name stays a literal so the registry-drift scanner
  // (render-ci-step-summary-registry-drift.test.mjs) keeps finding
  // this emission site (the check-exec-sites-ledger convention for
  // summary() calls).
  logger.summary('scan-summary', {
    level: record.level,
    status: record.status,
    workflow: record.workflow,
    job: record.job,
    matrix: record.matrix,
    repository: record.repository,
  })
  appendStepSummaryTable(
    `Scan Workflows Summary (${entry.workflowFile})`,
    SCAN_SUMMARY_ROWS.map(([key, label]) => [label, record[key]]),
    { env, appendFile },
  )

  // Emit-before-exit: the record is already out (grep-able on every
  // path); the exit code now carries a non-pass status to the job
  // conclusion so an if: always() summary step re-reddens the run the
  // alert already covers, and never washes a failure green.
  return record.status === 'pass' ? 0 : 1
}

// Script-invocation guard: runCli() runs only when this file is the
// node entry point, never on import (the behavior suite exercises the
// wiring in-process, mirroring the sibling summary CLIs).
if (process.argv[1] && fileURLToPath(import.meta.url) === join(process.argv[1])) {
  process.exit(runCli())
}
