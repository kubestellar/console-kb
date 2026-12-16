/**
 * scan-summary.mjs (lib half)
 *
 * Pure record-building helpers for the CI-observability summary of the
 * three runbook-Scope workflows that run no repo script today
 * (`.github/workflows/codeql.yml` "CodeQL Security Analysis",
 * `.github/workflows/scorecard.yml` "OpenSSF Scorecard", and
 * `.github/workflows/stale.yml` "Stale Issues"), the CLI-facing half of
 * the two-half split this repository's convention establishes for every
 * repo-local check workflow (the #4023 gate-summaries ruling, applied to
 * the last Scope-table members the convention never reached: issue
 * #4282).
 *
 * The gap: those three workflows are in the scheduled-workflow-failure
 * runbook's Scope table (`scope-and-incident-classes.md`) and are watched
 * by the `scheduled-workflow-failure-issue.yml` alert, but the alert only
 * fires on `conclusion == 'failure'` - nothing records that a run RAN or
 * what its job-level outcome was. A green run's downloaded log carries
 * only runner noise (CodeQL's autobuild output, Scorecard's docker
 * invocation, the actions/stale statistics block; verified live 2026-12-16
 * on runs 49741680316, 49734549778 and 49683484606: zero `SUMMARY`
 * record matches in any of the three, while the newest Fuzzing run
 * carries fourteen distinct structured records). Every Scope-table
 * workflow that runs a repo script already emits one; these three run
 * none, so the record has to come from a caller-side step keyed on the
 * job's own outcome expression.
 *
 * The shape is the landed sibling one: kubestellar/homebrew-tap's
 * `scripts/scan_summary.sh` (#1059/#1060) and
 * kubestellar/console-marketplace's `scripts/scan_summary.py` (#1391/
 * #1392) emit the same `SCAN_SUMMARY`-class record for the same three
 * workflows; this module is the console-kb (mjs) instance.
 *
 * The status leg keys on the job OUTCOME the caller supplies
 * (`SCAN_JOB_STATUS`, bound from `${{ job.status }}` or
 * `needs.<job>.result` in the workflow half), never on anything parsed
 * from a run log, because the log is exactly what the gap leaves empty.
 * `success` maps to `pass`; `failure`, `cancelled` and `skipped` map to
 * `fail` because all three leave the scanned surface unverified by that
 * run - a skipped check is no window at all, not a clean one (the
 * polarity rule every detector record in this repository carries); a
 * missing or out-of-vocabulary value is a caller bug and fails fast
 * BEFORE any emission, so a mis-bound env var cannot ride the record as
 * though it were measured.
 *
 * This file mirrors the lib-module-plus-thin-CLI convention
 * `lib/lint-summary.mjs` established: the pure functions are
 * unit-testable in-process (the #3398 class) while the thin CLI in
 * `scripts/scan-summary.mjs` holds the process plumbing.
 *
 * No exporter, metrics backend, or off-box data flow: the caller prints
 * stdout / appends to `$GITHUB_STEP_SUMMARY` only, and every field is
 * a bounded vocabulary word or a count.
 */
import { readdirSync } from 'node:fs'
import { join } from 'node:path'

/**
 * The workflows this record describes, keyed by the `SCAN_WORKFLOW` leg
 * the caller binds. The `job` leg of each entry is the job name the
 * workflow's own YAML carries (what a reader greps a check run for), and
 * `matrix` is the job-level matrix the workflow defines (a CodeQL
 * languages matrix of length N means one record per language job, the
 * count a reader needs to know a run covered all N). Exported so tests
 * and the runbook spec can pin the set (a record naming any other
 * workflow would describe a check this repository does not run - the
 * same rule `ALERT_WORKFLOW_FILE` carries for the alert canary).
 */
export const SCAN_WORKFLOW_JOBS = {
  codeql: {
    workflowFile: 'codeql.yml',
    job: 'analyze-javascript',
    matrixLength: 1,
  },
  scorecard: {
    workflowFile: 'scorecard.yml',
    job: 'analysis',
    matrixLength: 1,
  },
  stale: {
    workflowFile: 'stale.yml',
    job: 'stale',
    matrixLength: 1,
  },
}

/**
 * The job-outcome vocabulary the status leg accepts. GitHub's
 * `job.status` / `needs.<job>.result` expressions yield exactly these
 * five values; anything else is a caller bug (a mis-bound env var) and
 * must fail fast rather than ride the record as though it were measured
 * - the same fail-fast contract `LINT_JOB_STATUS` validation carries.
 */
export const JOB_STATUS_VOCABULARY = [
  'success',
  'failure',
  'cancelled',
  'skipped',
  'unknown',
]

/**
 * True when `value` is in {@link JOB_STATUS_VOCABULARY}.
 * @param {string} value
 * @returns {boolean}
 */
export function isJobStatusValue(value) {
  return JOB_STATUS_VOCABULARY.includes(value)
}

/**
 * Maps a job outcome onto the record's three-valued status vocabulary.
 *
 * `pass` means the job succeeded; `fail` covers every concrete
 * non-success outcome (`failure`, `cancelled`, `skipped`) because all
 * three leave the workflow's scanned surface unverified by that run -
 * a skipped check is not a clean window, it is no window at all. The
 * literal `unknown` (the caller's absent-value default) stays
 * `unknown` so a record whose status was never bound can never be
 * mistaken for a measured pass.
 *
 * @param {string} jobStatus - a value from JOB_STATUS_VOCABULARY
 * @returns {'pass'|'fail'|'unknown'} the record's status leg
 */
export function scanStatus(jobStatus) {
  if (jobStatus === 'success') return 'pass'
  if (jobStatus === 'unknown') return 'unknown'
  return 'fail'
}

/**
 * The scan job's bounded outcome record: the shape the CLI emits through
 * `log.summary` and the `$GITHUB_STEP_SUMMARY` table.
 *
 * Mirrors `lib/lint-summary.mjs`'s `buildLintSummaryRecord` (the
 * every-Scope-workflow-emits-one convention) with the scan workflows'
 * own vocabulary: `status` keys on the job OUTCOME, never on anything
 * the job's log happens to contain, because the log is exactly what
 * the gap leaves empty.
 *
 * @param {object} options
 * @param {string} options.jobStatus - the caller-supplied job outcome
 *        (`SCAN_JOB_STATUS` env), a value from JOB_STATUS_VOCABULARY
 * @param {string} [options.workflow] - the `SCAN_WORKFLOW` leg
 *        (codeql|scorecard|stale), a key of SCAN_WORKFLOW_JOBS
 * @param {string} [options.repository] - the `owner/name` the record
 *        describes; defaults to the literal "unknown" so a by-hand run
 *        without REPOSITORY bound still emits a complete record
 * @returns {Record<string, string|number>} the bounded record
 */
export function buildScanSummaryRecord({
  jobStatus,
  workflow = 'unknown',
  repository = 'unknown',
} = {}) {
  const entry = SCAN_WORKFLOW_JOBS[workflow]
  return {
    level: scanStatus(jobStatus) === 'pass' ? 'info' : 'error',
    status: scanStatus(jobStatus),
    workflow,
    job: entry ? entry.job : 'unknown',
    matrix: entry ? entry.matrixLength : 0,
    repository: String(repository),
  }
}

/**
 * The (record key, table label) pairs the CLI's step-summary table and
 * the `scan-summary` KNOWN_EVENTS entry render, in table order. Lives
 * beside the record builder (the `LINT_SUMMARY_ROWS` /
 * `CANARY_SUMMARY_ROWS` convention) so the in-process table the CLI
 * appends and the registry-driven table
 * `render-ci-step-summary.mjs` posts from a tee'd log cannot drift
 * apart.
 */
export const SCAN_SUMMARY_ROWS = [
  ['status', 'Status'],
  ['workflow', 'Workflow'],
  ['job', 'Job'],
  ['matrix', 'Matrix jobs'],
  ['repository', 'Repository'],
]

/**
 * True when `workflow` names one of the three workflows this record
 * describes (a key of {@link SCAN_WORKFLOW_JOBS}).
 * @param {string} workflow
 * @returns {boolean}
 */
export function isScanWorkflow(workflow) {
  return Object.hasOwn(SCAN_WORKFLOW_JOBS, workflow)
}

/**
 * Validates the CLI's two required env legs in one pass, returning
 * either the parsed pair or the caller-printable error.
 *
 * Lives here (not in the thin CLI) so the validation vocabulary is
 * unit-testable beside the builders it guards, and so the CLI file
 * keeps only the emit/exit wiring - the two summary CLIs
 * (`lint-summary.mjs` and `scan-summary.mjs`) must not share a
 * token-clone of validation boilerplate the jscpd ratchet counts
 * against the committed baseline.
 *
 * @param {object} env - the environment to read (process.env, or an
 *        injected fake in tests)
 * @returns {{error: string}|{jobStatus: string, workflow: string}} the
 *        validated pair, or the error string the CLI prints and
 *        exits 1 on before any emission (a mis-bound env var must not
 *        ride the record as though it were measured)
 */
export function validateScanCliEnv(env) {
  const jobStatus = env.SCAN_JOB_STATUS
  if (!jobStatus) {
    return { error: 'scan-summary.mjs: missing required env var SCAN_JOB_STATUS' }
  }
  if (!isJobStatusValue(jobStatus)) {
    return {
      error:
        `scan-summary.mjs: SCAN_JOB_STATUS '${jobStatus}' is not in the job-outcome vocabulary ` +
        '(success|failure|cancelled|skipped|unknown)',
    }
  }
  const workflow = env.SCAN_WORKFLOW
  if (!workflow) {
    return { error: 'scan-summary.mjs: missing required env var SCAN_WORKFLOW' }
  }
  if (!isScanWorkflow(workflow)) {
    return {
      error:
        `scan-summary.mjs: SCAN_WORKFLOW '${workflow}' is not one of the three workflows this ` +
        `record describes (${Object.keys(SCAN_WORKFLOW_JOBS).join('|')})`,
    }
  }
  return { jobStatus, workflow }
}
