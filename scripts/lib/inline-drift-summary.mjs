/**
 * inline-drift-summary.mjs (lib half)
 *
 * Pure record-building helpers for the CI-observability summary of the
 * "scripts/ workflow inline-drift gate" check
 * (`.github/workflows/scripts-tests.yml`'s `workflow-inline-drift` job,
 * the `python3 scripts/check_workflow_inline_drift.py` gate for
 * issue #4156), the CLI-facing half of the two-half split this
 * repository's convention establishes for every repo-local gate job
 * (the #4023 gate-summaries ruling, applied to the one gate job the
 * convention never reached: issue #4432).
 *
 * The gap: the `workflow-inline-drift` job is the last job in
 * `scripts-tests.yml` - and the last repo-local gate job of any kind -
 * whose runs leave no structured record: no `*_SUMMARY:` line in the
 * step log, no `$GITHUB_STEP_SUMMARY` entry, no scanned counts
 * (verified live on run 51490387124, the newest `Scripts Tests` run on
 * master at the finding: zero `{"event":"...-summary"}` matches in the
 * downloaded job log, while the same run's three sibling jobs - the
 * test job, the duplication ratchet, the exec-site ledger - each emit
 * theirs). The job landed with the #4156 rewiring one week after
 * issue #4023 closed the class for its two sibling ratchet jobs, the
 * exact "the two newest gates landed after that convention" shape
 * #4023 filed for.
 *
 * It is also the one gate in the file whose exit contract is a
 * one-release warning-only ratchet (`WARNING_ONLY = True` in
 * `scripts/check_workflow_inline_drift.py`, pinned by its own python
 * suite): a drifted-copy tree and a clean one both conclude green,
 * with the drifted-pair count living only in `::warning::` annotation
 * lines the Actions UI collapses by default. So a green run cannot
 * distinguish, from its Summary tab, three states: the gate ran and
 * measured a clean window (0 pairs), the gate ran and measured
 * drifted pairs suppressed to warnings (still green), or the gate's
 * python3 invocation failed to parse any workflow file and read 0 run
 * blocks as an empty universe (a silent no-op window reading
 * identically clean). The record's derived counts and the gate's own
 * published pair count separate them.
 *
 * The `run_block_count` is the derived input universe exactly the way
 * `file_count` is for `actionlint-summary` (the homebrew-tap #810
 * lesson: a pasted count reads as coverage of files the job never
 * looked at; a derived count proves the walk happened). The live tree
 * measures 28 workflow files / 86 run blocks / 0 drifted pairs; the
 * record derives all of its counts at run time, never pastes them.
 *
 * The status leg keys on the job OUTCOME the caller supplies
 * (`GATE_JOB_STATUS`, bound from `${{ job.status }}` in the workflow
 * half) plus the gate's own published pair measurement, never on
 * anything parsed from the job's log, because the log is exactly what
 * the gap leaves empty. `warn` is the gate DETECTING drifted copies
 * its warning-only ceiling held green - info level, exit 0, the same
 * polarity `stale` carries in the canary record and `burst` in the
 * patrol's; `fail` covers failure/cancelled/skipped job outcomes
 * alike because all three leave the workflows directory
 * un-drift-verified by that run - a skipped check is no window at
 * all, not a clean one; a missing or out-of-vocabulary value is a
 * caller bug and fails fast BEFORE any emission, so a mis-bound env
 * var cannot ride the record as though it were measured.
 *
 * This file mirrors the lib-module-plus-thin-CLI convention
 * `lib/lint-summary.mjs` established: the pure functions are
 * unit-testable in-process (the #3398 class) while the thin CLI in
 * `scripts/inline-drift-summary.mjs` holds the process plumbing.
 *
 * No exporter, metrics backend, or off-box data flow: the caller prints
 * stdout / appends to `$GITHUB_STEP_SUMMARY` only, and every field is
 * a bounded vocabulary word or a directory-derived count.
 */
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

/**
 * The workflows directory the gate scans, relative to the repository
 * root - the same directory `check_workflow_inline_drift.py`'s
 * `WORKFLOW_DIR` constant names (the record's counts must be derived
 * from the directory the gate itself walks, the #810 derivation rule).
 */
export const WORKFLOWS_DIR_NAME = '.github/workflows'

/**
 * The gate job the record describes: exported so tests and the runbook
 * spec can pin the job key `scripts-tests.yml` carries (a record
 * naming any other job would describe a check this repository does
 * not run - the same rule `LINT_WORKFLOW_FILE` carries for the lint
 * summary).
 */
export const INLINE_DRIFT_JOB = 'workflow-inline-drift'

/**
 * The workflow file the gate's job lives in (the job's own file, not
 * the workflows directory the gate scans: the record describes the
 * check that runs in `scripts-tests.yml`).
 */
export const INLINE_DRIFT_WORKFLOW_FILE = 'scripts-tests.yml'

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
 * Maps a job outcome onto the record's four-valued status vocabulary.
 *
 * `pass` means the gate job succeeded over a measured-clean window
 * (no drifted pairs); `warn` is the gate DETECTING drifted copies its
 * warning-only ceiling (`WARNING_ONLY`, the #1200 one-release ruling
 * shape) held green - the detection working, not a failure, so it
 * never reddens an if: always() summary step; `fail` covers every
 * concrete non-success outcome (`failure`, `cancelled`, `skipped`)
 * because all three leave the tree's workflow run blocks un-verified
 * by that run - a skipped check is not a clean window, it is no
 * window at all (the polarity rule every detector record in this
 * repository carries). The literal `unknown` (the caller's
 * absent-value default) stays `unknown` so a record whose status was
 * never bound can never be mistaken for a measured pass.
 *
 * @param {string} jobStatus - a value from JOB_STATUS_VOCABULARY
 * @param {number|string} [driftedPairs] - the gate's own published
 *        pair count (from `DRIFTED_PAIRS`), or the literal 'unknown'
 *        when the caller could not read it
 * @returns {'pass'|'warn'|'fail'|'unknown'} the record's status leg
 */
export function inlineDriftStatus(jobStatus, driftedPairs) {
  if (jobStatus === 'unknown') return 'unknown'
  if (jobStatus !== 'success') return 'fail'
  if (driftedPairs === 'unknown') return 'unknown'
  return Number(driftedPairs) > 0 ? 'warn' : 'pass'
}

/**
 * Counts the `*.yml`/`*.yaml` files directly under `workflowsDir`
 * (excluding the gate's own `*.lock.yml` compiled artifacts, the same
 * exclusion `collect_copies` in the gate carries).
 *
 * Derived at run time from the same directory the gate scans (never a
 * pasted constant - the tap #810 `file_count: 0` instance is what a
 * pasted arm produces). A missing directory returns 0: the count leg
 * then reports the empty universe it measured, and the record's
 * `status` leg (from the job outcome) carries whatever the job's own
 * conclusion was.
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
  return names.filter(
    (name) =>
      (name.endsWith('.yml') || name.endsWith('.yaml')) &&
      !name.endsWith('.lock.yml'),
  ).length
}

/**
 * Matches a `run:` block opener exactly the way the gate's own
 * `_RUN_LINE_RE` does (`^\s*run:\s*[|>]?\s*$`): a `run:` key whose
 * value is a `|` or `>` block scalar, or empty. An inline
 * `run: node ...` one-liner is NOT matched here, because the gate's
 * `_iter_run_blocks` walker only yields block-form bodies (it reads
 * the block's indented body lines) - the count must measure the same
 * universe the gate compared, no more.
 */
const RUN_LINE_RE = /^\s*run:\s*[|>]?\s*$/

/**
 * Counts the `run:` blocks across the workflow files the gate scans,
 * with the gate's own walk shape: block-form `run:` lines only, the
 * same regex the gate's `_RUN_LINE_RE` carries.
 *
 * The count is the record's input-universe leg: it names how many run
 * blocks the drift comparison could have compared, so a window that
 * read an empty universe (a silently no-op walk) reads as 0 blocks
 * instead of riding the record as a clean pass.
 *
 * A missing directory returns 0 (the empty-universe report).
 *
 * @param {string} workflowsDir
 * @param {function(string): string} [readFile] - injectable file
 *        reader (tests inject fixtures; default readFileSync utf8)
 * @returns {number} the count of run blocks across the directory
 */
export function countRunBlocks(workflowsDir, readFile = (p) => readFileSync(p, 'utf8')) {
  let names
  try {
    names = readdirSync(workflowsDir)
  } catch {
    return 0
  }
  let blocks = 0
  for (const name of names.sort()) {
    if (!name.endsWith('.yml') && !name.endsWith('.yaml')) continue
    if (name.endsWith('.lock.yml')) continue
    let text
    try {
      text = readFile(join(workflowsDir, name))
    } catch {
      continue
    }
    for (const line of text.split('\n')) {
      if (RUN_LINE_RE.test(line)) blocks += 1
    }
  }
  return blocks
}

/**
 * Parses the gate's published pair count from the `DRIFTED_PAIRS`
 * caller value: a decimal digit string becomes a number, the empty
 * string or any non-numeric value becomes the literal 'unknown'
 * (never a coerced zero - an absent measurement must not read as a
 * measured clean window, the same default `pair_count`'s record leg
 * carries).
 *
 * @param {string|undefined} value - the raw `DRIFTED_PAIRS` env value
 * @returns {number|'unknown'} the parsed count, or 'unknown'
 */
export function parseDriftedPairs(value) {
  if (value === undefined || value === null || String(value).trim() === '') {
    return 'unknown'
  }
  const parsed = Number(String(value).trim())
  if (!Number.isInteger(parsed) || parsed < 0) {
    return 'unknown'
  }
  return parsed
}

/**
 * The gate job's bounded outcome record: the shape the CLI emits
 * through `log.summary` and the `$GITHUB_STEP_SUMMARY` table.
 *
 * Mirrors `lib/lint-summary.mjs`'s `buildLintSummaryRecord` (the
 * every-gate-job-emits-one convention) with the inline-drift gate's
 * own vocabulary: `status` keys on the job OUTCOME plus the gate's
 * published pair measurement, never on anything the job's log happens
 * to contain, because the log is exactly what the gap leaves empty.
 *
 * @param {object} options
 * @param {string} options.jobStatus - the caller-supplied job outcome
 *        (`GATE_JOB_STATUS` env), a value from JOB_STATUS_VOCABULARY
 * @param {number} [options.workflowCount] - the derived workflow-file
 *        count (countWorkflowFiles' output)
 * @param {number} [options.runBlockCount] - the derived run-block
 *        count (countRunBlocks' output)
 * @param {number|'unknown'} [options.driftedPairs] - the gate's own
 *        published pair count, or 'unknown' when unmeasured
 * @param {string} [options.repository] - the `owner/name` the record
 *        describes; defaults to the literal "unknown" so a by-hand run
 *        without REPOSITORY bound still emits a complete record
 * @returns {Record<string, string|number|boolean>} the bounded record
 */
export function buildInlineDriftSummaryRecord({
  jobStatus,
  workflowCount = 0,
  runBlockCount = 0,
  driftedPairs = 'unknown',
  repository = 'unknown',
} = {}) {
  const status = inlineDriftStatus(jobStatus, driftedPairs)
  return {
    level: status === 'pass' || status === 'warn' ? 'info' : 'error',
    status,
    job: INLINE_DRIFT_JOB,
    workflow_count: workflowCount,
    run_block_count: runBlockCount,
    pair_count: driftedPairs,
    warning_only: true,
    repository: String(repository),
  }
}

/**
 * The (record key, table label) pairs the CLI's step-summary table and
 * the `inline-drift-summary` KNOWN_EVENTS entry render, in table
 * order. Lives beside the record builder (the `LINT_SUMMARY_ROWS` /
 * `PATROL_SUMMARY_ROWS` convention) so the in-process table the CLI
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
 */
export function defaultWorkflowsDir(repoRoot) {
  return join(repoRoot, WORKFLOWS_DIR_NAME)
}

/**
 * Validates the CLI's required env leg, returning either the parsed
 * job status or the caller-printable error.
 *
 * Lives here (not in the thin CLI) so the validation vocabulary is
 * unit-testable beside the builders it guards, and so the CLI file
 * keeps only the emit/exit wiring - the summary CLIs
 * (`lint-summary.mjs`, `scan-summary.mjs` and this one) must not
 * share a token-clone of validation boilerplate the jscpd ratchet
 * counts against the committed baseline (the shape
 * `validateScanCliEnv` established).
 *
 * @param {object} env - the environment to read (process.env, or an
 *        injected fake in tests)
 * @returns {{error: string}|{jobStatus: string}} the validated job
 *        status, or the error string the CLI prints and exits 1 on
 *        before any emission (a mis-bound env var must not ride the
 *        record as though it were measured)
 */
export function validateInlineDriftCliEnv(env) {
  const jobStatus = env.GATE_JOB_STATUS
  if (!jobStatus) {
    return { error: 'inline-drift-summary.mjs: missing required env var GATE_JOB_STATUS' }
  }
  if (!isJobStatusValue(jobStatus)) {
    return {
      error:
        `inline-drift-summary.mjs: GATE_JOB_STATUS '${jobStatus}' is not in the ` +
        'job-outcome vocabulary (success|failure|cancelled|skipped|unknown)',
    }
  }
  return { jobStatus }
}
