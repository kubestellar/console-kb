/**
 * pr-verifier-summary.mjs (lib half)
 *
 * Pure record-building helpers for the CI-observability summary of the
 * "PR Verifier" check (`.github/workflows/pr-verifier.yml`, the
 * self-contained title/body gate that replaced the #3336
 * reusable-caller), the CLI-facing half of the two-half split this
 * repository's convention establishes for every event-triggered
 * check workflow (the #4023 gate-summaries ruling, applied to the one
 * watch-listed workflow the convention never reached).
 *
 * The gap: `pr-verifier.yml` is on the alert's `workflow_run` watch
 * list (its `startup_failure` arm) and inside the runbook's
 * event-triggered caller section, but on a healthy run its own green
 * conclusion leaves NOTHING machine-readable behind - no
 * `*_SUMMARY:` record line, no `$GITHUB_STEP_SUMMARY` entry beyond one
 * free-text sentence, no counts. Verified live on run 51784591630
 * (the newest `PR Verifier` run on master, 2026-12-25): zero
 * `{"event":"...-summary"}` matches in the downloaded job log, the
 * only step-summary write being `echo "PR title and body are
 * present." >> "$GITHUB_STEP_SUMMARY"`. Every repo-local check that
 * runs a repo script already emits a structured record; this workflow
 * runs none, so the record has to come from a caller-side step keyed
 * on the job's own outcome expression. The skipped minority is the
 * worst case: a `skipped` run (the job-level `if:` gate rejecting a
 * fork PR, 3 of the newest 100 runs) produces a job with zero steps,
 * so "the gate correctly rejected a fork PR" and "the gate drifted so
 * far it never admits anything" read identically from the Actions
 * tab - the exact polarity the alert-issue-summary record family
 * (spec 19) was built for.
 *
 * The shape is the landed sibling one: the homebrew-tap's
 * `scripts/verify_pr_title.sh` emits a `VERIFY_PR_TITLE_SUMMARY`
 * record for the same check class (its #712 family), and this
 * repository's `lib/alert-issue-summary.mjs` / `lib/lint-summary.mjs`
 * carry the lib-module-plus-thin-CLI convention this module mirrors.
 *
 * The `status` leg keys on the job OUTCOME the caller supplies
 * (`PR_VERIFIER_JOB_STATUS`, bound from `${{ job.status }}` in the
 * workflow half), never on anything parsed from the job's log,
 * because the log is exactly what the gap leaves empty. `skipped`
 * maps to `skip` - the job-level `if:` gate rejecting a fork PR is
 * this job's correct, by-design state for that event shape (the same
 * polarity the alert-issue-summary record established for its
 * gate-skipped majority), NOT a failure; mapping it to `fail` would
 * redden every by-design fork-PR skip the record exists to name.
 * `failure` and `cancelled` map to `fail` because both leave the
 * PR's verify duty unperformed by that run; a missing or
 * out-of-vocabulary value is a caller bug and fails fast BEFORE any
 * emission, so a mis-bound env var cannot ride the record as though
 * it were measured.
 *
 * The `checked` leg names whether the job's title/body check step
 * ran: `both` (a measured pass), `fail` (a measured rejection), `none`
 * (the caller measured no check ran), and the literal `unknown` the
 * absent-measurement default - never `none`, so a gated-out run and a
 * measured no-check stay distinguishable (the checked-nothing
 * polarity PATROL_ACTION / STUCK_ACTION / CANARY_ACTION /
 * ALERT_ISSUE_ACTION carry). A `pass` status with a `fail` check is
 * a shape a wired run can never produce, and the coherence guard
 * rejects it before any emission.
 *
 * No exporter, metrics backend, or off-box data flow: the caller
 * prints stdout / appends to `$GITHUB_STEP_SUMMARY` only, and every
 * field is a bounded vocabulary word.
 */
import { join } from 'node:path'

/**
 * The workflow file this record describes: exported so tests and the
 * runbook spec can pin the one file the record is emitted beside (a
 * record naming any other workflow would describe a check this
 * repository does not run - the same rule `ALERT_ISSUE_WORKFLOW_FILE`
 * carries for the alert dispatch record).
 */
export const PR_VERIFIER_WORKFLOW_FILE = 'pr-verifier.yml'

/**
 * The job name this record describes: the workflow's single job. A
 * `JOB` value other than this one is a caller bug and fails fast
 * rather than riding the record as though it were measured.
 */
export const PR_VERIFIER_JOB = 'verify'

/**
 * The job-outcome vocabulary the status leg accepts. GitHub's
 * `job.status` expression yields exactly these five values; anything
 * else is a caller bug (a mis-bound env var) and must fail fast
 * rather than ride the record as though it were measured - the same
 * fail-fast contract `LINT_JOB_STATUS` validation carries.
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
 * Maps a job outcome onto the record's status vocabulary.
 *
 * `pass` means the verify job ran and passed; `skip` is the job's
 * correct, by-design state for a fork PR (the job-level `if:` gate
 * rejecting `head.repo.full_name != repository` - the record exists
 * to name that state, not to fail it); `fail` covers `failure` and
 * `cancelled` because both leave the PR's verify duty unperformed by
 * that run. The literal `unknown` (the caller's absent-value default)
 * stays `unknown` so a record whose status was never bound can never
 * be mistaken for a measured pass.
 *
 * This three-valued shape differs deliberately from the
 * lint/scan records' two-valued one: for those, a skipped check is no
 * window at all (the scanned surface is unverified); for THIS
 * workflow, a skipped run IS the healthy gate outcome for its event
 * shape, exactly the polarity `alertIssueStatus` established for the
 * alert dispatch's gate-skipped majority.
 *
 * @param {string} jobStatus - a value from JOB_STATUS_VOCABULARY
 * @returns {'pass'|'skip'|'fail'|'unknown'} the record's status leg
 */
export function prVerifierStatus(jobStatus) {
  if (jobStatus === 'success') return 'pass'
  if (jobStatus === 'skipped') return 'skip'
  if (jobStatus === 'unknown') return 'unknown'
  return 'fail'
}

/**
 * The checked leg's vocabulary: whether the job's title/body check
 * step ran and what it measured. `both` is a measured pass (title and
 * body both present), `fail` a measured rejection (either empty), and
 * `none` a measured no-check; the literal `unknown` is the
 * absent-measurement default - never `none`, so a gated-out run and a
 * measured did-nothing stay distinguishable (the checked-nothing
 * rule, the same polarity ALERT_ISSUE_ACTION carries).
 */
export const PR_VERIFIER_CHECKED_VOCABULARY = [
  'both',
  'fail',
  'none',
  'unknown',
]

/**
 * True when `value` is in {@link PR_VERIFIER_CHECKED_VOCABULARY}.
 * @param {string} value
 * @returns {boolean}
 */
export function isPrVerifierCheckedValue(value) {
  return PR_VERIFIER_CHECKED_VOCABULARY.includes(value)
}

/**
 * The status/checked coherence rule: the pairs a wired run can never
 * produce (the same crossed-binding class the alert-issue-summary and
 * patrol-summary coherence guards reject).
 *
 * A `skip` status never reached its check step, so only `unknown` -
 * or the documented `none`, for a future wiring that measures a
 * did-nothing before the gate - can describe it. A `pass` status is
 * the job succeeding, which the step-level check must have measured
 * as `both` when it ran at all, so `fail` cannot describe it.
 *
 * @param {{status: string, checked: string}} pair - the record's
 *        status and checked legs
 * @returns {boolean} true when the pair can occur on a wired run
 */
export function prVerifierCheckedCoheres({ status, checked }) {
  if (status === 'skip') {
    return checked === 'unknown' || checked === 'none'
  }
  if (status === 'pass') {
    return checked !== 'fail'
  }
  return true
}

/**
 * The verify job's bounded outcome record: the shape the CLI emits
 * through `log.summary` and the `$GITHUB_STEP_SUMMARY` table.
 *
 * Mirrors `lib/alert-issue-summary.mjs`'s
 * `buildAlertIssueSummaryRecord` (the every-event-triggered-check-
 * emits-one convention) with the verify job's own vocabulary:
 * `status` keys on the job OUTCOME, never on anything the job's log
 * happens to contain, because the log is exactly what the gap leaves
 * empty.
 *
 * @param {object} options
 * @param {string} options.jobStatus - the caller-supplied job outcome
 *        (`PR_VERIFIER_JOB_STATUS` env), a value from
 *        JOB_STATUS_VOCABULARY
 * @param {string} [options.checked] - the check step's measured
 *        outcome (`PR_VERIFIER_CHECKED` env), a value from
 *        PR_VERIFIER_CHECKED_VOCABULARY; defaults to the literal
 *        "unknown" (never "none", the absent-measurement default)
 * @param {string} [options.repository] - the `owner/name` the record
 *        describes; defaults to the literal "unknown" so a by-hand run
 *        without REPOSITORY bound still emits a complete record
 * @returns {Record<string, string|number>} the bounded record
 */
export function buildPrVerifierSummaryRecord({
  jobStatus,
  checked = 'unknown',
  repository = 'unknown',
} = {}) {
  const status = prVerifierStatus(jobStatus)
  return {
    level: status === 'pass' || status === 'skip' ? 'info' : 'error',
    status,
    job: PR_VERIFIER_JOB,
    checked: String(checked),
    repository: String(repository),
  }
}

/**
 * The (record key, table label) pairs the CLI's step-summary table and
 * the `pr-verifier-summary` KNOWN_EVENTS entry render, in table order.
 * Lives beside the record builder (the `ALERT_ISSUE_SUMMARY_ROWS` /
 * `LINT_SUMMARY_ROWS` convention) so the in-process table the CLI
 * appends and the registry-driven table
 * `render-ci-step-summary.mjs` posts from a tee'd log cannot drift
 * apart.
 */
export const PR_VERIFIER_SUMMARY_ROWS = [
  ['status', 'Status'],
  ['job', 'Job'],
  ['checked', 'Check outcome'],
  ['repository', 'Repository'],
]

/**
 * The repository root's workflows directory, for callers that need it
 * (kept for the CLI's default-root convention; this record derives no
 * counts from the tree, so tests need not inject a directory).
 * Package-private by convention: the CLI passes its own root.
 * @param {string} repoRoot
 * @returns {string}
 */
export function defaultWorkflowsDir(repoRoot) {
  return join(repoRoot, '.github', 'workflows')
}

/**
 * Validates the CLI's required env legs in one pass, returning either
 * the parsed values or the caller-printable error.
 *
 * Lives here (not in the thin CLI) so the validation vocabulary is
 * unit-testable beside the builders it guards, and so the CLI file
 * keeps only the emit/exit wiring - the same seam
 * `validateAlertIssueCliEnv` established for the alert-issue-summary
 * CLI (keeping the summary CLIs structurally distinct for the
 * duplication ratchet).
 *
 * The checked leg is validated AND coherence-checked here, before any
 * emission: a mis-bound env var or a crossed status/checked pair must
 * not ride the record as though it were measured (the fail-fast
 * contract every record family in this repository carries).
 *
 * @param {object} env - the environment to read (process.env, or an
 *        injected fake in tests)
 * @returns {{error: string}|{jobStatus: string, checked: string}} the
 *        validated pair, or the error string the CLI prints and
 *        exits 1 on before any emission
 */
export function validatePrVerifierCliEnv(env) {
  const jobStatus = env.PR_VERIFIER_JOB_STATUS
  if (!jobStatus) {
    return { error: 'pr-verifier-summary.mjs: missing required env var PR_VERIFIER_JOB_STATUS' }
  }
  if (!isJobStatusValue(jobStatus)) {
    return {
      error:
        `pr-verifier-summary.mjs: PR_VERIFIER_JOB_STATUS '${jobStatus}' is not in the job-outcome vocabulary ` +
        '(success|failure|cancelled|skipped|unknown)',
    }
  }
  let checked = env.PR_VERIFIER_CHECKED
  if (checked === undefined || checked === '') {
    checked = 'unknown'
  }
  if (!isPrVerifierCheckedValue(checked)) {
    return {
      error:
        `pr-verifier-summary.mjs: PR_VERIFIER_CHECKED '${checked}' is not in the checked vocabulary ` +
        '(both|fail|none|unknown)',
    }
  }
  if (!prVerifierCheckedCoheres({ status: prVerifierStatus(jobStatus), checked })) {
    return {
      error:
        `pr-verifier-summary.mjs: PR_VERIFIER_CHECKED '${checked}' cannot describe a '${jobStatus}' job ` +
        '(a skipped run never reached its check step, and a passing job never measured a failing check)',
    }
  }
  return { jobStatus, checked }
}
