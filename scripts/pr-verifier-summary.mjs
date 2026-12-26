#!/usr/bin/env node
/**
 * pr-verifier-summary.mjs
 *
 * Thin CLI for the "PR Verifier" check's CI-observability record
 * (`.github/workflows/pr-verifier.yml`, the self-contained title/body
 * gate that replaced the #3336 reusable-caller), the pure helpers
 * living in `scripts/lib/pr-verifier-summary.mjs`. Emits one bounded
 * `pr-verifier-summary` JSON line on stdout via the shared
 * `scripts/lib/logger.mjs` `summary()` helper (status, job, checked,
 * repository) plus the `$GITHUB_STEP_SUMMARY` table when that
 * variable is set, mirroring the convention every event-triggered
 * check the alert watches already carries (the alert dispatch's
 * `alert-issue-summary`, the patrol's `patrol-summary`, the canary's
 * `canary-summary` - see the lib module's header for the inventory
 * this closes).
 *
 * This is the pushable script half of the split: the workflow half is
 * one `if: always()` summary JOB that `needs` the gated `verify` job
 * and reads `needs.verify.result` (never a step inside the gated job:
 * a step-level `if: always()` cannot override the job-level `if:`
 * gate, so the record would never land on the fork-PR skip - issue
 * #4336, the homebrew-tap #1124 class), plus the check step's
 * write-ahead `checked=` output publication. The runbook's Prevention
 * spec 22 carries the exact YAML, which needs a workflows-capable
 * lane this repository's App-tier automation does not hold. Until
 * that lane lands the job, the record is runnable by hand from any
 * checkout.
 *
 * Usage (the workflow job's exact shape):
 *
 *   PR_VERIFIER_JOB_STATUS="${{ needs.verify.result }}" \
 *   PR_VERIFIER_CHECKED="${{ needs.verify.outputs.pr_checked || 'unknown' }}" \
 *   REPOSITORY="${{ github.repository }}" \
 *   node scripts/pr-verifier-summary.mjs
 *
 * Env contract:
 *   PR_VERIFIER_JOB_STATUS - required: the verify job's own outcome
 *                     (success|failure|cancelled|skipped), or the
 *                     literal "unknown" when the caller cannot know.
 *                     Validated against the vocabulary; an
 *                     out-of-vocabulary value exits 1 before any
 *                     emission (a mis-bound env var must not ride the
 *                     record as though it were measured).
 *   PR_VERIFIER_CHECKED  - optional: what the title/body check step
 *                     measured (both|fail|none); unbound maps to the
 *                     literal "unknown" - never "none" - so a
 *                     gated-out run and a measured no-check stay
 *                     distinguishable. A skipped job status cannot
 *                     carry a check outcome, and a pass cannot carry
 *                     a measured failing check (the coherence guard).
 *   REPOSITORY          - optional: "owner/name" for the record;
 *                     defaults to the literal "unknown".
 *
 * Exit status: 0 on a measured `pass` or `skip` (skipped is this
 * job's correct, by-design state for a fork PR - the record exists
 * to name it, not to fail it), 1 on `fail` and `unknown` AFTER
 * emitting the record (emit-before-exit, the `patrol-summary`
 * contract: an unmeasured leg must not read as a green step in the
 * exit contract either; the wired job always passes a real outcome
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
  PR_VERIFIER_SUMMARY_ROWS,
  PR_VERIFIER_WORKFLOW_FILE,
  buildPrVerifierSummaryRecord,
  validatePrVerifierCliEnv,
} from './lib/pr-verifier-summary.mjs'

const log = createLogger('pr-verifier-summary')
const REPO_ROOT = join(fileURLToPath(new URL('.', import.meta.url)), '..')

/**
 * Testable entry point for this emitter, the single seam the behavior
 * suite drives (issue #3398's in-process requirement: v8 credits a
 * spawned subprocess to no file's coverage, so the CLI body must run
 * under the suite). `validatePrVerifierCliEnv` in the lib module has
 * already parsed and coherence-checked the env pair by the time this
 * body starts; what remains is emit-then-exit. The `seams` object
 * makes every side effect injectable, and the returned number is the
 * process exit status.
 */
export function runCli(seams = {}) {
  const { env = process.env, stdout = console.log, stderr = console.error, logger = log } =
    seams
  const { appendFile = appendFileSync } = seams
  const validated = validatePrVerifierCliEnv(env)
  if (validated.error) {
    stderr(validated.error)
    return 1
  }
  const { jobStatus, checked } = validated

  const record = buildPrVerifierSummaryRecord({
    jobStatus,
    checked,
    repository: env.REPOSITORY,
  })

  stdout(
    `PR Verifier record (${PR_VERIFIER_WORKFLOW_FILE}, job ${record.job}): job ${jobStatus} -> status ${record.status}, check ${record.checked}.`,
  )
  // The event name stays a literal so the registry-drift scanner
  // (render-ci-step-summary-registry-drift.test.mjs) keeps finding
  // this emission site (the check-exec-sites-ledger convention for
  // summary() calls).
  logger.summary('pr-verifier-summary', {
    level: record.level,
    status: record.status,
    job: record.job,
    checked: record.checked,
    repository: record.repository,
  })
  appendStepSummaryTable(
    'PR Verifier Summary',
    PR_VERIFIER_SUMMARY_ROWS.map(([key, label]) => [label, record[key]]),
    { env, appendFile },
  )

  // Emit-before-exit, expressed as an exit-code lookup: the record is
  // already out (grep-able on every path) and the code below carries
  // the verdict to the job conclusion, so an `if: always()` summary
  // job re-reddens a failed run and never washes one green. `skip` is
  // the fork-PR gate working as designed (exit 0); `unknown` is the
  // drift-guard arm and must not read green.
  const EXIT_BY_STATUS = { pass: 0, skip: 0, fail: 1, unknown: 1 }
  return EXIT_BY_STATUS[record.status] ?? 1
}

// Entry-point guard: only a direct `node pr-verifier-summary.mjs`
// invocation runs the CLI; an import (the behavior suite's path)
// must stay side-effect free.
const INVOKED_DIRECTLY =
  process.argv[1] !== undefined && fileURLToPath(import.meta.url) === join(process.argv[1])
if (INVOKED_DIRECTLY) {
  process.exit(runCli())
}
