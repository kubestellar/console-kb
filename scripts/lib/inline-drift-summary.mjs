/**
 * inline-drift-summary.mjs (lib half)
 *
 * Pure record-building helpers for the CI-observability summary of the
 * `scripts/` workflow inline-drift gate job (the `workflow-inline-drift`
 * job of `.github/workflows/scripts-tests.yml`, which runs
 * `python3 scripts/check_workflow_inline_drift.py` beside its python
 * unittest suite), the CLI-facing half of the two-half split this
 * repository's convention establishes for every repo-local gate job
 * (the #4023 gate-summaries ruling, applied to the one job in that
 * file the convention never reached: issue #4432, the fourth gate of
 * that workflow after the test job itself, the duplication ratchet
 * and the exec-site ledger).
 *
 * The gap: the job is the last in `scripts-tests.yml` whose runs leave
 * nothing machine-readable behind - no `*_SUMMARY:` line in the step
 * log, no `$GITHUB_STEP_SUMMARY` entry, no scanned counts (verified
 * live on run 51490387124: zero `{"event":"...-summary"}` matches in
 * the downloaded job log while all three sibling jobs of the same run
 * emit theirs). It is also the one gate in the file whose exit
 * contract is a one-release warning-only ratchet (`WARNING_ONLY` in
 * `scripts/check_workflow_inline_drift.py`, pinned by
 * `test_warning_only_is_set_on_landing`), so a drifted-copy tree and a
 * clean one both conclude green and the drifted-pair count lives only
 * in `::warning::` annotations the Actions UI collapses by default.
 *
 * The shape is the lint-summary one (`lib/lint-summary.mjs`, the
 * #4023/#4212 family): a status leg keyed on the caller-supplied job
 * outcome - never on anything the job's log happens to contain,
 * because the log is exactly what the gap leaves empty - plus the
 * derived input universe (`workflow_count`, `run_block_count`), the
 * gate's own measurement (`pair_count`, the drifted-copy pairs the
 * gate reports), and the `warning_only` marker so a reader can tell a
 * measured-clean window from a measured-drifted one suppressed to
 * warnings. Every count is DERIVED at run time from the same
 * directory and the same run-block line shape the gate scans - never
 * a pasted constant (the tap #810 lesson: a pasted `file_count: 0`
 * reads as coverage of files the job never looked at).
 *
 * This file mirrors the lib-module-plus-thin-CLI convention
 * `lib/lint-summary.mjs` established: the pure functions are
 * unit-testable in-process (the #3398 class) while the thin CLI in
 * `scripts/inline-drift-summary.mjs` holds the process plumbing.
 *
 * No exporter, metrics backend, or off-box data flow: the caller
 * prints stdout / appends to `$GITHUB_STEP_SUMMARY` only, and every
 * field is a bounded vocabulary word or a directory-derived count.
 */
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

/**
 * The workflow file the job's gate runs beside: exported so tests and
 * the docs can pin the one file the record describes (a record naming
 * any other workflow would describe a check this repository does not
 * run - the same rule `LINT_WORKFLOW_FILE` carries for the lint job).
 */
export const INLINE_DRIFT_WORKFLOW_FILE = 'scripts-tests.yml'

/**
 * The gate script the job runs. Exported so the drift suite can pin
 * the citation: the record describes the observability of THIS gate,
 * and a renamed gate means the record describes a check this
 * repository no longer runs.
 */
export const INLINE_DRIFT_GATE_SCRIPT = 'scripts/check_workflow_inline_drift.py'

/**
 * The directory the gate scans, relative to the repository root
 * (`WORKFLOW_DIR` in `scripts/check_workflow_inline_drift.py`): the
 * counts must be derived from that same directory so the record's
 * `workflow_count` names the input universe the job actually scanned.
 */
export const WORKFLOWS_DIR_NAME = '.github/workflows'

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
 * The record's status vocabulary: `pass` for a measured-clean window,
 * `warn` for a window the gate measured drifted pairs in but its
 * warning-only ceiling suppressed to warnings (the gate's exit
 * contract while `WARNING_ONLY` is true - the ratchet's one-release
 * window, a DETECTED state, not a gate failure), `fail` for every
 * concrete non-success job outcome (the gate enforcing, or the job's
 * python failing), and `unknown` for the caller's absent-value
 * default so an unbound status can never be mistaken for a measured
 * pass (the polarity rule every detector record in this repository
 * carries: an absent measurement must never read as a clean one).
 * @typedef {'pass'|'warn'|'fail'|'unknown'} InlineDriftStatus
 */

/**
 * Maps a job outcome and the gate's measured pair count onto the
 * record's status vocabulary.
 *
 * `status` keys on the job OUTCOME first (a failed or skipped job
 * measured nothing worth trusting as clean - `fail`), then on the
 * pair count (`warn` while the warning-only ceiling holds a detected
 * drift green), and only a green job with zero pairs reads `pass`.
 * A green job with pairs reads `warn`, never `pass`: the gate DID
 * detect its class, and a record that called that window clean would
 * be the false all-clear this family exists to close.
 *
 * @param {string} jobStatus - a value from JOB_STATUS_VOCABULARY
 * @param {number|null} pairCount - the drifted-copy pairs the gate
 *        reported, or null when the caller could not measure them
 *        (the absent-measurement default; never coerced to zero)
 * @returns {InlineDriftStatus}
 */
export function inlineDriftStatus(jobStatus, pairCount) {
  if (jobStatus === 'unknown') return 'unknown'
  if (jobStatus !== 'success') return 'fail'
  if (typeof pairCount === 'number' && pairCount > 0) return 'warn'
  return 'pass'
}

/**
 * The level rule for the record line: `info` for pass and warn (warn
 * is the gate DETECTING its class under its warning-only ceiling -
 * the same info-level rule `stale` carries in the canary record and
 * `burst` in the patrol's), `error` for fail and unknown.
 * @param {InlineDriftStatus} status
 * @returns {'info'|'error'}
 */
export function inlineDriftLevel(status) {
  return status === 'fail' || status === 'unknown' ? 'error' : 'info'
}

/**
 * The run-block line shape the walker below recognizes: the exact
 * mirror of the Python gate's `_RUN_LINE_RE`
 * (`^\s*run:\s*[|>]?\s*$` in `scripts/check_workflow_inline_drift.py`),
 * so `run_block_count` always equals the number of run-block lines
 * the gate's own `_iter_run_blocks` counts over the same directory -
 * the universe the record names is the universe the gate walked, quirk
 * included: the gate's regex matches a `defaults: run:` key
 * (fuzz.yml carries one) and yields it as a run block with an EMPTY
 * body, so the mirror counts it too and the two counts stay equal. A
 * plain `run: echo scalar` (content on the same line) matches
 * neither. A future change to the gate's regex must be mirrored
 * here; the behavior suite pins the mirroring by extracting the
 * gate's regex source and re-deriving the count with it (the
 * citation-rot guard shape), so a one-sided change fails CI.
 */
const RUN_LINE_RE = /^[ \t]*run:[ \t]*[|>]?[ \t]*$/

/**
 * The `*.lock.yml` compiled-artifact exclusion the Python gate
 * carries (`collect_copies` skips gh-aw compiled locks whose headers
 * forbid editing): the count must measure the same universe, so a
 * lock file never inflates `workflow_count` past what the gate
 * scanned.
 * @param {string} name
 * @returns {boolean}
 */
export function isScannedWorkflow(name) {
  return (name.endsWith('.yml') || name.endsWith('.yaml')) && !name.endsWith('.lock.yml')
}

/**
 * Counts the workflow files and run-block lines the gate's own walker
 * would see in `workflowsDir`: the derived input universe for the
 * record's `workflow_count` and `run_block_count` legs.
 *
 * This is a Node mirror of the gate's directory universe (the same
 * glob, the same lock-file exclusion, the same run-line regex), NOT a
 * re-implementation of its copy-identity comparison: the pair count
 * is the gate's own measurement and crosses to the wrapper through
 * the caller (the workflow step's env), never through this walk. A
 * missing directory returns 0/0: the count legs then report the empty
 * universe they measured, and the record's `status` leg (from the job
 * outcome) carries whatever the job's own conclusion was - a 0-count
 * with `status: "pass"` is a real, reportable state (an empty
 * workflows directory scans clean), not a broken one.
 *
 * @param {string} workflowsDir - absolute or repo-relative path to
 *        the workflows directory
 * @param {(p: string) => string} [readFile] - injectable file read
 * @param {(p: string) => string[]} [readDir] - injectable directory
 *        listing
 * @returns {{workflow_count: number, run_block_count: number}}
 */
export function countWorkflowsAndRunBlocks(
  workflowsDir,
  readFile = (p) => readFileSync(p, 'utf8'),
  readDir = (p) => readdirSync(p),
) {
  let names
  try {
    names = readDir(workflowsDir)
  } catch {
    return { workflow_count: 0, run_block_count: 0 }
  }
  const scanned = names.filter(isScannedWorkflow)
  let runBlocks = 0
  for (const name of scanned) {
    const text = readFile(join(workflowsDir, name))
    for (const line of text.split('\n')) {
      if (RUN_LINE_RE.test(line)) runBlocks += 1
    }
  }
  return { workflow_count: scanned.length, run_block_count: runBlocks }
}

/**
 * The gate job's bounded outcome record: the shape the CLI emits
 * through `log.summary` and the `$GITHUB_STEP_SUMMARY` table.
 *
 * Mirrors `lib/lint-summary.mjs`'s `buildLintSummaryRecord` with the
 * gate's own vocabulary: `status` keys on the job OUTCOME plus the
 * pair count, `pair_count` is the gate's measurement (the literal
 * `unknown` string when the caller could not bind it - never a
 * coerced zero, the same absent-measurement rule the canary record's
 * run_count carries), and `warning_only` records the gate's exit
 * ceiling so a `warn` window is readable as "detected, suppressed by
 * the ratchet" rather than "green".
 *
 * @param {object} options
 * @param {string} options.jobStatus - the caller-supplied job outcome
 *        (`GATE_JOB_STATUS` env), a value from JOB_STATUS_VOCABULARY
 * @param {number|null} [options.pairCount] - the drifted-copy pairs
 *        the gate reported; null (the default) means unmeasured
 * @param {number} [options.workflowCount] - the derived workflow-file
 *        count; defaults to 0 (the caller passes the walk's output)
 * @param {number} [options.runBlockCount] - the derived run-block
 *        count; defaults to 0
 * @param {boolean} [options.warningOnly] - the gate's warning-only
 *        ceiling state; defaults to true (the pinned landing state)
 * @param {string} [options.repository] - the `owner/name` the record
 *        describes; defaults to the literal "unknown"
 * @returns {Record<string, string|number|boolean>} the bounded record
 */
export function buildInlineDriftSummaryRecord({
  jobStatus,
  pairCount = null,
  workflowCount = 0,
  runBlockCount = 0,
  warningOnly = true,
  repository = 'unknown',
} = {}) {
  const status = inlineDriftStatus(jobStatus, pairCount)
  return {
    level: inlineDriftLevel(status),
    status,
    job: 'workflow-inline-drift',
    workflow_count: workflowCount,
    run_block_count: runBlockCount,
    pair_count: typeof pairCount === 'number' ? pairCount : 'unknown',
    warning_only: Boolean(warningOnly),
    repository: String(repository),
  }
}

/**
 * The (record key, table label) pairs the CLI's step-summary table and
 * the `inline-drift-summary` KNOWN_EVENTS entry render, in table
 * order. Lives beside the record builder (the `LINT_SUMMARY_ROWS` /
 * `CANARY_SUMMARY_ROWS` convention) so the in-process table the CLI
 * appends and the registry-driven table
 * `render-ci-step-summary.mjs` posts from a tee'd log cannot drift
 * apart.
 */
export const INLINE_DRIFT_SUMMARY_ROWS = [
  ['status', 'Status'],
  ['job', 'Job'],
  ['workflow_count', 'Workflows scanned'],
  ['run_block_count', 'Run blocks compared'],
  ['pair_count', 'Drifted pairs'],
  ['warning_only', 'Warning-only ceiling'],
  ['repository', 'Repository'],
]

/**
 * The repository root this module computes counts from, for callers
 * that do not override the directory (tests inject their own).
 * Package-private by convention: the CLI passes its own root.
 * @param {string} repoRoot
 * @returns {string}
 */
export function defaultWorkflowsDir(repoRoot) {
  return join(repoRoot, WORKFLOWS_DIR_NAME)
}
