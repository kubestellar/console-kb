#!/usr/bin/env node
/**
 * lint-summary.mjs
 *
 * Thin CLI for the "Lint Workflows" check's CI-observability record
 * (`.github/workflows/actionlint.yml`), the pure helpers living in
 * `scripts/lib/lint-summary.mjs`. Emits one bounded
 * `actionlint-summary` JSON line on stdout via the shared
 * `scripts/lib/logger.mjs` `summary()` helper (status, job,
 * file_count, repository) plus the `$GITHUB_STEP_SUMMARY` table when
 * that variable is set, mirroring the convention every repo-local
 * check already carries (validate-schema, jscpd-ratchet, the exec-site
 * ledger, the patrol, the canary - see the lib module's header for the
 * inventory this closes).
 *
 * This is the pushable script half of the split: the workflow half is
 * one `if: always()` step in `.github/workflows/actionlint.yml`
 * (Prevention spec 15 in
 * runbooks/incident-response-scheduled-workflow-failure/prevention-specs.md
 * carries its exact YAML), which needs a workflows-capable lane this
 * repository's App-tier automation does not hold. Until that lane
 * lands the step, the mode is runnable by hand from any checkout.
 *
 * Usage (the workflow step's exact shape):
 *
 *   LINT_JOB_STATUS="${{ job.status }}" \
 *   REPOSITORY="${{ github.repository }}" \
 *   node scripts/lint-summary.mjs
 *
 * Env contract:
 *   LINT_JOB_STATUS - required: the job's own outcome
 *                     (success|failure|cancelled|skipped), or the
 *                     literal "unknown" when the caller cannot know.
 *                     Validated against the vocabulary; an
 *                     out-of-vocabulary value exits 1 before any
 *                     emission (a mis-bound env var must not ride the
 *                     record as though it were measured).
 *   REPOSITORY      - optional: "owner/name" for the record; defaults
 *                     to the literal "unknown".
 *   WORKFLOWS_DIR   - optional: override the scanned directory (used
 *                     by tests; default `<repoRoot>/.github/workflows`).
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
  buildLintSummaryRecord,
  countWorkflowFiles,
  defaultWorkflowsDir,
  isJobStatusValue,
  LINT_SUMMARY_ROWS,
  LINT_WORKFLOW_FILE,
} from './lib/lint-summary.mjs'

const log = createLogger('lint-summary')

const SCRIPTS_DIR = fileURLToPath(new URL('.', import.meta.url))
const REPO_ROOT = join(SCRIPTS_DIR, '..')

/**
 * In-process CLI entry, exported for unit testing (the runCli
 * convention of the sibling scripts; the #3398 in-process requirement:
 * v8 does not attribute spawned-subprocess coverage, and the per-file
 * `CLI_ENTRY_FLOORS` gate ratchets on the measured ratio, so a
 * spawn-only suite for this script would measure it as uncovered and
 * drop it below its floor).
 *
 * `env`, `stdout`, `stderr`, `appendFile`, `logger` and `countFiles`
 * are injectable so tests drive the wiring without spawning a
 * process. Returns a POSIX exit code instead of calling process.exit.
 */
export function runCli({
  env = process.env,
  stdout = console.log,
  stderr = console.error,
  appendFile = appendFileSync,
  logger = log,
  countFiles = (dir) => countWorkflowFiles(dir),
} = {}) {
  const jobStatus = env.LINT_JOB_STATUS
  if (!jobStatus) {
    stderr('lint-summary.mjs: missing required env var LINT_JOB_STATUS')
    return 1
  }
  if (!isJobStatusValue(jobStatus)) {
    stderr(
      `lint-summary.mjs: LINT_JOB_STATUS '${jobStatus}' is not in the job-outcome vocabulary (success|failure|cancelled|skipped|unknown)`,
    )
    return 1
  }

  const workflowsDir = env.WORKFLOWS_DIR || defaultWorkflowsDir(REPO_ROOT)
  const fileCount = countFiles(workflowsDir)
  const record = buildLintSummaryRecord({
    jobStatus,
    repository: env.REPOSITORY,
    fileCount,
  })

  stdout(
    `Lint Workflows (${LINT_WORKFLOW_FILE}): ${record.file_count} workflow file(s) linted, job ${jobStatus} -> status ${record.status}.`,
  )
  // The event name stays a literal so the registry-drift scanner
  // (render-ci-step-summary-registry-drift.test.mjs) keeps finding
  // this emission site (the check-exec-sites-ledger convention for
  // summary() calls).
  logger.summary('actionlint-summary', {
    level: record.level,
    status: record.status,
    job: record.job,
    file_count: record.file_count,
    repository: record.repository,
  })
  appendStepSummaryTable(
    'Lint Workflows',
    LINT_SUMMARY_ROWS.map(([key, label]) => [label, record[key]]),
    { env, appendFile },
  )

  // A fail or unknown must not read as a passing lint job: the record
  // is emitted first (grep-able on every path), then the exit status
  // carries it to the job conclusion for an if: always() step.
  if (record.status !== 'pass') return 1
  return 0
}

// Run runCli() only when invoked as a script; skip on import so the
// behavior tests can exercise the wiring without spawning a process
// (mirrors check-issue-labels.mjs).
if (process.argv[1] && fileURLToPath(import.meta.url) === join(process.argv[1])) {
  process.exit(runCli())
}
