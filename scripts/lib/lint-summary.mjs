/**
 * lint-summary.mjs (lib half)
 *
 * Pure record-building helpers for the CI-observability summary of the
 * "Lint Workflows" check (`.github/workflows/actionlint.yml`), the
 * CLI-facing half of the two-half split this repository's convention
 * establishes for every repo-local check workflow (the #4023
 * gate-summaries ruling, applied to the one check the convention
 * never reached: issue #<tracker>).
 *
 * The gap: `actionlint.yml` is a PR-gated check (see
 * `docs/BRANCH_PROTECTION.md`'s required-status-checks row, which
 * deliberately excludes it because its path filter means it does not
 * report on every PR) whose green
 * runs leave NOTHING machine-readable behind - no `*_SUMMARY:` line in
 * the step log, no `$GITHUB_STEP_SUMMARY` entry, no scanned-file count.
 * A green run's downloaded log contains only the runner's docker-build
 * noise around the `rhysd/actionlint` container invocation (verified
 * live on run 49391372236: exactly one line between the docker-run
 * command and the post-job cleanup, both runner plumbing). Every other
 * repo-local check workflow already emits a structured record
 * (`scripts-test-summary`, `jscpd-ratchet-summary`,
 * `exec-sites-ledger-summary`, `schema-validation-summary`,
 * `kb-quality-ci-summary`, `mission-safety-scan-summary`,
 * `mission-content-validation-summary`, `mission-freshness-audit-summary`,
 * `startup-failure-patrol-summary`, `alert-canary-summary`,
 * `burst-tracker-close-audit-summary`, `build-index-summary`,
 * `mission-scan-summary`, `mission-auto-merge-summary`); the
 * `Lint Workflows` job is the last one without one. And because the job
 * is `pull_request`-triggered (not `schedule`), the
 * `workflow_run`-watched alert (`scheduled-workflow-failure-issue.yml`)
 * never fires for it either: a red run's only observable is the red
 * check icon on the PR itself.
 *
 * The shape is the homebrew-tap sibling's landed one
 * (`scripts/actionlint_summary.sh`, its #712/#810 family): one
 * `ACTIONLINT_SUMMARY`-class record with a status leg from the
 * caller-supplied job outcome and a `file_count` leg DERIVED from the
 * same directory the job scans at run time - never a pasted constant
 * (the tap's #810 instance: a `JOB_NAME` arm with no file-counter
 * reported `file_count: 0` on every run until a maintainer noticed).
 *
 * This file mirrors the lib-module-plus-thin-CLI convention
 * `lib/alert-canary.mjs` established: the pure functions are
 * unit-testable in-process (the #3398 class) while the thin CLI in
 * `scripts/lint-summary.mjs` holds the process plumbing.
 *
 * No exporter, metrics backend, or off-box data flow: the caller prints
 * stdout / appends to `$GITHUB_STEP_SUMMARY` only, and every field is
 * a bounded vocabulary word or a directory-derived count.
 */
import { readdirSync } from 'node:fs'
import { join } from 'node:path'

/**
 * The workflow file the check runs: exported so tests and the runbook
 * spec can pin the one file the summary describes (a record naming any
 * other workflow would describe a check this repository does not run -
 * the same rule `ALERT_WORKFLOW_FILE` carries for the alert canary).
 */
export const LINT_WORKFLOW_FILE = 'actionlint.yml'

/**
 * The directory the job's actionlint half scans, relative to the
 * repository root. `rhysd/actionlint` walks `.github/workflows/`
 * by default; the count must be derived from that same directory so
 * the record's `file_count` names the input universe the job actually
 * linted (the tap #810 lesson: a pasted or mis-derived count reads as
 * coverage of files the job never looked at).
 */
export const WORKFLOWS_DIR_NAME = '.github/workflows'

/**
 * The job-outcome vocabulary the status leg accepts. GitHub's
 * `job.status` expression yields exactly these five values; anything
 * else is a caller bug (a mis-bound env var) and must fail fast
 * rather than ride the record as though it were measured - the same
 * fail-fast contract `PATROL_LIVENESS` validation carries.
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
 * Maps a job outcome onto the record's two-valued status vocabulary.
 *
 * `pass` means the lint job succeeded; `fail` covers every concrete
 * non-success outcome (`failure`, `cancelled`, `skipped`) because all
 * three leave the tree's workflow files UNLINTED by that run - a
 * skipped check is not a clean window, it is no window at all (the
 * polarity rule every detector record in this repository carries:
 * an absent measurement must never read as a clean one).
 *
 * `unknown` (the caller's absent-value default) stays `unknown` so a
 * record whose status was never bound can never be mistaken for a
 * measured pass.
 *
 * @param {string} jobStatus - a value from JOB_STATUS_VOCABULARY
 * @returns {'pass'|'fail'|'unknown'} the record's status leg
 */
export function lintStatus(jobStatus) {
  if (jobStatus === 'success') return 'pass'
  if (jobStatus === 'unknown') return 'unknown'
  return 'fail'
}

/**
 * Counts the `*.yml`/`*.yaml` files directly under `workflowsDir`.
 *
 * Derived at run time from the same directory the job scans (never a
 * pasted constant - the tap #810 `file_count: 0` instance is what a
 * pasted arm produces). A missing directory returns 0: the count leg
 * then reports the empty universe it measured, and the record's
 * `status` leg (from the job outcome) carries whatever the job's own
 * conclusion was - a 0-count with `status: "pass"` is a real,
 * reportable state (an empty workflows directory lints clean), not a
 * broken one; the drift suite pins the derivation, not the number.
 *
 * Non-recursive by design: `rhysd/actionlint` reads the workflows
 * directory's own files; nothing in `.github/workflows/` nests.
 *
 * @param {string} workflowsDir - absolute or repo-relative path to the
 *        workflows directory
 * @returns {number} the count of yml/yaml files there (0 when absent)
 */
export function countWorkflowFiles(workflowsDir) {
  let names
  try {
    names = readdirSync(workflowsDir)
  } catch {
    return 0
  }
  return names.filter((name) => name.endsWith('.yml') || name.endsWith('.yaml')).length
}

/**
 * The lint job's bounded outcome record: the shape the CLI emits
 * through `log.summary` and the `$GITHUB_STEP_SUMMARY` table.
 *
 * Mirrors `lib/alert-canary.mjs`'s `buildCanarySummaryRecord` (the
 * every-scheduled-detector-emits-one convention) with the lint job's
 * own vocabulary: `status` keys on the job OUTCOME, never on anything
 * the job's log happens to contain, because the log is exactly what
 * the gap leaves empty.
 *
 * @param {object} options
 * @param {string} options.jobStatus - the caller-supplied job outcome
 *        (`JOB_STATUS` env), a value from JOB_STATUS_VOCABULARY
 * @param {string} [options.repository] - the `owner/name` the record
 *        describes; defaults to the literal "unknown" so a by-hand run
 *        without REPOSITORY bound still emits a complete record
 * @param {number} [options.fileCount] - the derived workflow-file
 *        count; defaults to 0 (the caller passes countWorkflowFiles')
 *        output)
 * @returns {Record<string, string|number>} the bounded record
 */
export function buildLintSummaryRecord({
  jobStatus,
  repository = 'unknown',
  fileCount = 0,
} = {}) {
  return {
    level: lintStatus(jobStatus) === 'pass' ? 'info' : 'error',
    status: lintStatus(jobStatus),
    job: 'actionlint',
    file_count: fileCount,
    repository: String(repository),
  }
}

/**
 * The (record key, table label) pairs the CLI's step-summary table and
 * the `actionlint-summary` KNOWN_EVENTS entry render, in table order.
 * Lives beside the record builder (the `PATROL_SUMMARY_ROWS` /
 * `CANARY_SUMMARY_ROWS` convention) so the in-process table the CLI
 * appends and the registry-driven table
 * `render-ci-step-summary.mjs` posts from a tee'd log cannot drift
 * apart.
 */
export const LINT_SUMMARY_ROWS = [
  ['status', 'Status'],
  ['job', 'Job'],
  ['file_count', 'Workflow files linted'],
  ['repository', 'Repository'],
]

/**
 * The repository root this module computes counts from, for callers
 * that do not override the directory (tests inject their own).
 * Package-private by convention: the CLI passes its own root.
 */
export function defaultWorkflowsDir(repoRoot) {
  return join(repoRoot, WORKFLOWS_DIR_NAME)
}
