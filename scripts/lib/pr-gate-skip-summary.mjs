/**
 * pr-gate-skip-summary.mjs (lib half)
 *
 * Pure record-building helpers for the CI-observability summary of the
 * three count-gated PR-mode mission gates' zero-scan runs (issue
 * #4574, the sixteenth gap of the record family docs/slo.md tracks),
 * the CLI-facing half of the two-half split this repository's
 * convention establishes for every gate surface (the #4023
 * gate-summaries ruling, applied to the one PR-mode arm the
 * convention never reached: the skip arm itself).
 *
 * The gap: `scan-missions.yml` ("Scan missions (PR — changed files
 * only)"), `validate-schema.yml` ("Validate schema (PR — changed
 * files only)") and `kb-quality-enforcement.yml` ("Run Quality
 * Scorer") each gate their scan step on the changed-files count
 * (`steps.changed.outputs.count != '0'` / `files_changed == 'true'`),
 * so a PR whose diff resolves the gate's pathspec to empty - the
 * runbooks/docs `.md` majority class - skips the scan step, and the
 * run leaves ZERO `{"event":"...-summary"}` lines anywhere. Every
 * gate's script already implements its own zero-scan record on the
 * empty-input path (verified on master: `scan-pr.mjs` with zero argv
 * emits `mission-scan-summary total:0`, `validate-schema.mjs` emits
 * `schema-validation-summary total:0`, `test-kb-quality-ci.mjs`
 * emits `kb-quality-ci-summary total:0`, all exit 0); the workflow's
 * step-level count gate is what keeps that arm from ever executing.
 * The other two PR-mode gates are NOT in scope: their scan steps are
 * ungated, so an empty FILES still runs the script and emits its
 * zero-scan record.
 *
 * The polarity at stake: during the #4508 direct-child pathspec
 * window the skip arm was the MAJORITY arm - runbooks-direct-child-
 * only PRs resolved count=0, the gates certified content no gate
 * read, and the run left zero records anywhere - so a future
 * pathspec regression of the same class reads green-with-zero-
 * evidence again, indistinguishable from "the gate ran and measured
 * a clean empty window". This record separates them: `skip` with
 * `changed_count=0` is the MEASURED zero-scan window (the gate's
 * detect step ran and published its count), info level, exit 0 - the
 * same polarity `alertIssueStatus` established for the alert
 * dispatch's gate-skipped majority and `prVerifierStatus` for the
 * fork-PR gate skip. `scan` is the gate's scan step having run (the
 * record exists for the skip arm; a scan-status run carries the
 * caller's own measurement). `fail` covers failure/cancelled job
 * outcomes alike (both leave the PR's gate duty unperformed by that
 * run); `unknown` must never read as a pass.
 *
 * The `status` leg keys on the gate JOB's own outcome the caller
 * supplies (`GATE_JOB_STATUS`, bound from `${{ job.status }}` or
 * `${{ needs.<job>.result }}` in the workflow half) plus the count
 * the gate's detect step already publishes (`GATE_CHANGED_COUNT`),
 * never on anything parsed from the job's log, because the log is
 * exactly what the gap leaves empty. A missing or out-of-vocabulary
 * job status is a caller bug and fails fast BEFORE any emission, so
 * a mis-bound env var cannot ride the record as though it were
 * measured - the same fail-fast contract every record family here
 * carries. The count leg maps unparseable input to the literal
 * `'unknown'`, never a coerced `0`, so an absent measurement cannot
 * read as a measured zero-scan window (the `checked`-leg rule
 * `PR_VERIFIER_CHECKED` established).
 *
 * This file mirrors the lib-module-plus-thin-CLI convention
 * `lib/pr-verifier-summary.mjs` established: the pure functions are
 * unit-testable in-process (the #3398 class) while the thin CLI in
 * `scripts/pr-gate-skip-summary.mjs` holds the process plumbing.
 *
 * No exporter, metrics backend, or off-box data flow: the caller
 * prints stdout / appends to `$GITHUB_STEP_SUMMARY` only, and every
 * field is a bounded vocabulary word, a gate name from the fixed
 * three-gate table, or a caller-published count.
 */
import { join } from 'node:path'

/**
 * The three count-gated PR-mode mission gates this record covers
 * (issue #4574's scope): each gate's workflow file, the job key that
 * owns the gated scan step, and the record's `gate` leg. Exported so
 * tests and the runbook spec can pin the exact set - a record naming
 * any other gate would describe a check whose skip arm is already
 * covered (mission-safety-scan and mission-content-validation run
 * their scan steps ungated), the same rule
 * `ALERT_ISSUE_WORKFLOW_FILE` carries for the alert dispatch record.
 */
export const PR_GATE_SKIP_GATES = [
  {
    gate: 'scan-missions',
    workflowFile: 'scan-missions.yml',
    job: 'scan',
  },
  {
    gate: 'validate-schema',
    workflowFile: 'validate-schema.yml',
    job: 'validate',
  },
  {
    gate: 'kb-quality-enforcement',
    workflowFile: 'kb-quality-enforcement.yml',
    job: 'quality-check',
  },
]

/** The `gate` leg's vocabulary: the three gates above. */
export const PR_GATE_SKIP_GATE_VOCABULARY = PR_GATE_SKIP_GATES.map(
  (entry) => entry.gate,
)

/**
 * True when `value` is one of {@link PR_GATE_SKIP_GATES}' gate legs.
 * @param {string} value
 * @returns {boolean}
 */
export function isPrGateSkipGateValue(value) {
  return PR_GATE_SKIP_GATE_VOCABULARY.includes(value)
}

/** The workflow file a gate leg names (null when unknown). */
export function prGateSkipWorkflowFile(gate) {
  const entry = PR_GATE_SKIP_GATES.find((candidate) => candidate.gate === gate)
  return entry ? entry.workflowFile : null
}

/** The job key a gate leg names (null when unknown). */
export function prGateSkipJob(gate) {
  const entry = PR_GATE_SKIP_GATES.find((candidate) => candidate.gate === gate)
  return entry ? entry.job : null
}

/**
 * The job-outcome vocabulary the status leg accepts. GitHub's
 * `job.status` / `needs.<job>.result` expressions yield exactly these
 * five values; anything else is a caller bug (a mis-bound env var)
 * and must fail fast rather than ride the record as though it were
 * measured - the same fail-fast contract `LINT_JOB_STATUS`
 * validation carries.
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
 * The scan-status vocabulary: whether the gate's scan step ran.
 * `scan` is the scan step having executed (its own script record
 * carries the window); `skip` is the count gate having skipped it -
 * the measured zero-scan window this record exists to name; the
 * literal `unknown` is the absent-measurement default, never `scan`,
 * so a caller that could not read the count cannot read as a scanned
 * window (the `checked`-leg rule, `never a coerced none`).
 */
export const SCAN_STATUS_VOCABULARY = ['scan', 'skip', 'unknown']

/**
 * True when `value` is in {@link SCAN_STATUS_VOCABULARY}.
 * @param {string} value
 * @returns {boolean}
 */
export function isScanStatusValue(value) {
  return SCAN_STATUS_VOCABULARY.includes(value)
}

/**
 * Parses the gate's detect-step count from the `GATE_CHANGED_COUNT`
 * caller value: a decimal digit string becomes a number, the empty
 * string or any non-numeric value becomes the literal `'unknown'`
 * (never a coerced zero - an absent measurement must not read as a
 * measured zero-scan window, the same default `parseDriftedPairs`
 * established for the inline-drift record's pair count).
 *
 * @param {string|undefined} value - the raw `GATE_CHANGED_COUNT` env
 * @returns {number|'unknown'} the parsed count, or 'unknown'
 */
export function parseChangedCount(value) {
  if (value == null) return 'unknown'
  const text = String(value).trim()
  if (text === '') return 'unknown'
  const parsed = Number(text)
  return Number.isInteger(parsed) && parsed >= 0 ? parsed : 'unknown'
}

/**
 * Derives the scan-status leg from the measured count: a measured 0
 * is the count gate's skip arm (`skip`), any measured positive count
 * is the scan step having had files to scan (`scan`), and an
 * unmeasured count stays `unknown`.
 *
 * @param {number|'unknown'} changedCount - parseChangedCount's output
 * @returns {'scan'|'skip'|'unknown'} the scan-status leg
 */
export function scanStatusForCount(changedCount) {
  if (changedCount === 'unknown') return 'unknown'
  return changedCount === 0 ? 'skip' : 'scan'
}

/**
 * Maps a job outcome onto the record's status vocabulary.
 *
 * `pass` means the gate job ran and concluded green whatever its
 * scan arm measured; `fail` covers `failure` and `cancelled` because
 * both leave the PR's gate duty unperformed by that run. The literal
 * `unknown` (the caller's absent-value default) stays `unknown` so a
 * record whose status was never bound can never be mistaken for a
 * measured pass. `skipped` maps to `skip` - a job-level skip is the
 * workflow's own trigger filter (the `on.pull_request.paths` gate)
 * working as designed, not a failure; mapping it to `fail` would
 * redden every by-design path-filtered skip the record exists to
 * name.
 *
 * @param {string} jobStatus - a value from JOB_STATUS_VOCABULARY
 * @returns {'pass'|'skip'|'fail'|'unknown'} the record's status leg
 */
export function prGateSkipStatus(jobStatus) {
  if (jobStatus === 'success') return 'pass'
  if (jobStatus === 'skipped') return 'skip'
  if (jobStatus === 'unknown') return 'unknown'
  return 'fail'
}

/**
 * The status/scan coherence rule: the pairs a wired run can never
 * produce (the same crossed-binding class the pr-verifier-summary
 * and patrol-summary coherence guards reject).
 *
 * The scan-status/count pair is the only crossed-binding class a
 * wired run can never produce: the count gate skips only a measured
 * zero and the scan step runs only on a measured positive count, so
 * a `skip` over a positive count or a `scan` over a zero is a
 * crossed binding (the job-outcome leg is independent: a failed job
 * whose scan step ran, and a green job whose count was never
 * published, are both legitimate shapes).
 *
 * @param {{scanStatus: string, changedCount: number|'unknown'}} legs
 * @returns {boolean} true when the pair can occur on a wired run
 */
export function prGateSkipCoheres({ scanStatus, changedCount }) {
  if (scanStatus === 'skip' && changedCount !== 'unknown' && changedCount > 0) {
    // The count gate skips only a measured zero; a positive measured
    // count with a skip scan-status is a crossed binding.
    return false
  }
  if (scanStatus === 'scan' && changedCount === 0) {
    // The scan step does not run on a measured zero count; a scan
    // scan-status over a measured zero is a crossed binding.
    return false
  }
  return true
}

/**
 * The gate run's bounded outcome record: the shape the CLI emits
 * through `log.summary` and the `$GITHUB_STEP_SUMMARY` table.
 *
 * Mirrors `lib/pr-verifier-summary.mjs`'s
 * `buildPrVerifierSummaryRecord` (the every-gate-emits-one
 * convention) with the zero-scan arm's own vocabulary: `status` keys
 * on the gate JOB's outcome, `scan_status` on the measured count,
 * never on anything the job's log happens to contain, because the
 * log is exactly what the gap leaves empty.
 *
 * @param {object} options
 * @param {string} options.gate - the gate this record describes, a
 *        value from PR_GATE_SKIP_GATE_VOCABULARY
 * @param {string} options.jobStatus - the caller-supplied job outcome
 *        (`GATE_JOB_STATUS` env), a value from JOB_STATUS_VOCABULARY
 * @param {number|'unknown'} [options.changedCount] - the gate's
 *        detect-step published count (`GATE_CHANGED_COUNT` env),
 *        parsed by parseChangedCount; defaults to 'unknown'
 * @param {string} [options.repository] - the `owner/name` the record
 *        describes; defaults to the literal "unknown" so a by-hand run
 *        without REPOSITORY bound still emits a complete record
 * @returns {Record<string, string|number>} the bounded record
 */
export function buildPrGateSkipSummaryRecord({
  gate,
  jobStatus,
  changedCount = 'unknown',
  repository = 'unknown',
} = {}) {
  const status = prGateSkipStatus(jobStatus)
  const scanStatus = scanStatusForCount(changedCount)
  return {
    level: status === 'pass' || status === 'skip' ? 'info' : 'error',
    status,
    gate,
    job: prGateSkipJob(gate),
    scan_status: scanStatus,
    changed_count: changedCount,
    repository: String(repository),
  }
}

/**
 * The (record key, table label) pairs the CLI's step-summary table and
 * the `pr-gate-skip-summary` KNOWN_EVENTS entry render, in table
 * order. Lives beside the record builder (the `PR_VERIFIER_SUMMARY_ROWS`
 * / `INLINE_DRIFT_SUMMARY_ROWS` convention) so the in-process table
 * the CLI appends and the registry-driven table
 * `render-ci-step-summary.mjs` posts from a tee'd log cannot drift
 * apart.
 */
export const PR_GATE_SKIP_SUMMARY_ROWS = [
  ['status', 'Status'],
  ['gate', 'Gate'],
  ['job', 'Job'],
  ['scan_status', 'Scan status'],
  ['changed_count', 'Changed files'],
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
 * `validatePrVerifierCliEnv` established (keeping the summary CLIs
 * structurally distinct for the duplication ratchet).
 *
 * The gate, job status and count legs are validated AND
 * coherence-checked here, before any emission: a mis-bound env var or
 * a crossed scan-status/count pair must not ride the record as though
 * it were measured (the fail-fast contract every record family in
 * this repository carries).
 *
 * @param {object} env - the environment to read (process.env, or an
 *        injected fake in tests)
 * @returns {{error: string}|{gate: string, jobStatus: string, changedCount: number|'unknown'}} the
 *         validated triple, or the error string the CLI prints and
 *         exits 1 on before any emission
 */
export function validatePrGateSkipCliEnv(env) {
  const gate = env.GATE
  if (!gate) {
    return { error: 'pr-gate-skip-summary.mjs: missing required env var GATE' }
  }
  if (!isPrGateSkipGateValue(gate)) {
    return {
      error:
        `pr-gate-skip-summary.mjs: GATE '${gate}' is not in the gate vocabulary ` +
        `(${PR_GATE_SKIP_GATE_VOCABULARY.join('|')})`,
    }
  }
  const jobStatus = env.GATE_JOB_STATUS
  if (!jobStatus) {
    return { error: 'pr-gate-skip-summary.mjs: missing required env var GATE_JOB_STATUS' }
  }
  if (!isJobStatusValue(jobStatus)) {
    return {
      error:
        `pr-gate-skip-summary.mjs: GATE_JOB_STATUS '${jobStatus}' is not in the job-outcome vocabulary ` +
        '(success|failure|cancelled|skipped|unknown)',
    }
  }
  const changedCount = parseChangedCount(env.GATE_CHANGED_COUNT)
  if (
    !prGateSkipCoheres({
      scanStatus: scanStatusForCount(changedCount),
      changedCount,
    })
  ) {
    return {
      error:
        `pr-gate-skip-summary.mjs: GATE_CHANGED_COUNT '${env.GATE_CHANGED_COUNT}' cannot describe ` +
        'the scan arm it names (the count gate skips only a measured zero, and the scan step ' +
        'runs only on a measured positive count)',
    }
  }
  return { gate, jobStatus, changedCount }
}
