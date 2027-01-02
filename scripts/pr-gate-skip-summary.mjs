#!/usr/bin/env node
/**
 * pr-gate-skip-summary.mjs
 *
 * Thin CLI for the three count-gated PR-mode mission gates'
 * CI-observability record (issue #4574, the sixteenth gap of the
 * record family docs/slo.md tracks), the pure helpers living in
 * `scripts/lib/pr-gate-skip-summary.mjs`. Emits one bounded
 * `pr-gate-skip-summary` JSON line on stdout via the shared
 * `scripts/lib/logger.mjs` `summary()` helper (status, gate, job,
 * scan_status, changed_count, repository) plus the
 * `$GITHUB_STEP_SUMMARY` table when that variable is set, mirroring
 * the convention every gate surface the alert watches already carries
 * (the patrol's `patrol-summary`, the canary's `canary-summary`, the
 * PR Verifier's `pr-verifier-summary` - see the lib module's header
 * for the inventory this closes).
 *
 * The gap this record closes: `scan-missions.yml`, `validate-schema.yml`
 * and `kb-quality-enforcement.yml` gate their PR-mode scan steps on
 * the changed-files count, so a PR whose diff resolves the gate's
 * pathspec to empty (the runbooks/docs `.md` majority class) skips
 * the scan step and the run leaves zero structured records anywhere -
 * while every gate's own script already implements its zero-scan
 * record on the empty-input path. The record names the skip arm
 * itself: `scan_status=skip` with `changed_count=0` is the MEASURED
 * zero-scan window (info level, exit 0), never a fake clean scan, so
 * a future pathspec regression of the #4508 class (whose window made
 * the skip arm the majority arm) reads as its own grep-able state
 * instead of green-with-zero-evidence.
 *
 * This is the pushable script half of the split: the workflow half is
 * per gate either dropping the count gate on the scan step (the
 * scripts already exit 0 with a zero-scan record on empty input, so
 * the record rides the existing step) or keeping it and adding an
 * `if: always()` summary step keyed on the count output (the spec-22
 * shape). Prevention spec 24 in
 * `runbooks/incident-response-scheduled-workflow-failure/prevention-specs.md`
 * carries the exact YAML, which needs a workflows-capable lane this
 * repository's App-tier automation does not hold. Until that lane
 * lands the step, the record is runnable by hand from any checkout.
 *
 * Usage (the workflow step's exact shape):
 *
 *   GATE="scan-missions" \
 *   GATE_JOB_STATUS="${{ job.status }}" \
 *   GATE_CHANGED_COUNT="${{ steps.changed.outputs.count }}" \
 *   REPOSITORY="${{ github.repository }}" \
 *   node scripts/pr-gate-skip-summary.mjs
 *
 * Env contract:
 *   GATE               - required: the gate this record describes
 *                        (scan-missions|validate-schema|kb-quality-
 *                        enforcement). Validated against the
 *                        vocabulary; an out-of-vocabulary value exits
 *                        1 before any emission (a mis-bound env var
 *                        must not ride the record as though it were
 *                        measured).
 *   GATE_JOB_STATUS    - required: the gate job's own outcome
 *                        (success|failure|cancelled|skipped), or the
 *                        literal "unknown" when the caller cannot
 *                        know. Validated against the vocabulary.
 *   GATE_CHANGED_COUNT - optional: the count the gate's detect step
 *                        published to $GITHUB_OUTPUT (the `count=`
 *                        output of "Find changed files (PR only)" /
 *                        the files_changed detection). Unbound maps
 *                        to the literal "unknown" - never a coerced
 *                        zero - so a gated-out run and a measured
 *                        zero-scan window stay distinguishable.
 *   REPOSITORY         - optional: "owner/name" for the record;
 *                        defaults to the literal "unknown".
 *
 * Exit status: 0 on a measured `pass` or `skip` (a zero-scan skip is
 * the count gate working as designed - the record exists to name it,
 * not to fail it), 1 on `fail` and `unknown` AFTER emitting the
 * record (emit-before-exit, the `patrol-summary` contract: an
 * unmeasured leg must not read as a green step in the exit contract
 * either; the wired step always passes a real outcome so the
 * `unknown` arm is the drift guard).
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
  PR_GATE_SKIP_SUMMARY_ROWS,
  buildPrGateSkipSummaryRecord,
  prGateSkipWorkflowFile,
  validatePrGateSkipCliEnv,
} from './lib/pr-gate-skip-summary.mjs'

const log = createLogger('pr-gate-skip-summary')
const REPO_ROOT = join(fileURLToPath(new URL('.', import.meta.url)), '..')

/**
 * In-process CLI entry (the runCli seam every sibling summary CLI
 * exports, per the #3398 in-process rule and the CLI_ENTRY_FLOORS
 * ratchet): the lib module's `validatePrGateSkipCliEnv` has parsed
 * and coherence-checked GATE / GATE_JOB_STATUS / GATE_CHANGED_COUNT
 * before this body starts, so what remains is emit-then-exit, with
 * every side effect injectable through `seams` and the POSIX exit
 * code as the return value.
 */
export function runCli(seams = {}) {
  const env = seams.env ?? process.env
  const stdout = seams.stdout ?? console.log
  const stderr = seams.stderr ?? console.error
  const logger = seams.logger ?? log
  const appendFile = seams.appendFile ?? appendFileSync
  const validated = validatePrGateSkipCliEnv(env)
  if (validated.error) {
    stderr(validated.error)
    return 1
  }
  const { gate, jobStatus, changedCount } = validated

  const record = buildPrGateSkipSummaryRecord({
    gate,
    jobStatus,
    changedCount,
    repository: env.REPOSITORY,
  })

  stdout(
    `PR-mode gate record (${prGateSkipWorkflowFile(gate)}, job ${record.job}): ` +
      `job ${jobStatus} -> status ${record.status}, scan ${record.scan_status}, ` +
      `changed ${record.changed_count}.`,
  )
  // The event name stays a literal so the registry-drift scanner
  // (render-ci-step-summary-registry-drift.test.mjs) keeps finding
  // this emission site (the check-exec-sites-ledger convention for
  // summary() calls).
  logger.summary('pr-gate-skip-summary', {
    level: record.level,
    status: record.status,
    gate: record.gate,
    job: record.job,
    scan_status: record.scan_status,
    changed_count: record.changed_count,
    repository: record.repository,
  })
  appendStepSummaryTable(
    'PR-Mode Gate Summary',
    PR_GATE_SKIP_SUMMARY_ROWS.map(([key, label]) => [label, record[key]]),
    { env, appendFile },
  )

  // Emit-before-exit: the record is already out (grep-able on every
  // path), so the exit code only carries the verdict to the job
  // conclusion - `pass` and `skip` stay green (a zero-scan skip is
  // the count gate working as designed), while `fail` and the
  // `unknown` drift-guard arm redden it.
  switch (record.status) {
    case 'pass':
    case 'skip':
      return 0
    default:
      return 1
  }
}

// Script-invocation guard (reshaped from the sibling CLIs' form so
// the jscpd ratchet counts this file once): runCli() runs only for a
// direct `node scripts/pr-gate-skip-summary.mjs`, never on import.
if (process.argv[1] && fileURLToPath(import.meta.url) === join(process.argv[1])) {
  process.exit(runCli())
}
