/**
 * alert-issue-summary.mjs (lib half)
 *
 * Pure record-building helpers for the CI-observability summary of the
 * alert layer's dispatch workflow (`.github/workflows/
 * scheduled-workflow-failure-issue.yml`, "Open Issue on Scheduled
 * Workflow Failure"), the CLI-facing half of the two-half split this
 * repository's convention establishes for every alerting-layer
 * surface (the #4023 gate-summaries ruling, applied to the one
 * workflow in that layer the convention never reached: issue #4296's
 * folded finding, the homebrew-tap #1113 / console-marketplace #1428
 * class both siblings closed for the same workflow).
 *
 * The gap: the dispatch workflow is the only automated detector for a
 * job-level `failure` of every workflow in the runbook's Scope table
 * and the only filer of every `Workflow failure:` tracker, but its
 * own runs leave NOTHING machine-readable behind - no `*_SUMMARY:`
 * line in any step log, no `$GITHUB_STEP_SUMMARY` entry. Verified
 * live 2026-12-18 on firing run 49734672045 (concluded `success`
 * after commenting on tracker #4278): zero `SUMMARY` record matches
 * in the whole log, the only evidence of what the run did being the
 * echoed `gh issue comment` block and the resulting issue-URL line.
 * The skipped majority is worse: 5351 lifetime runs with the newest
 * 100 all `skipped` (the `if:` gate correctly rejecting green watched
 * completions), and a skipped run produces zero log lines at all, so
 * "the alert saw a green run and correctly did nothing" and "the
 * alert's gate drifted so far it never admits anything" read
 * identically from the Actions tab. The canary's liveness leg
 * (`canary-run-count`) covers the never-triggers direction and its
 * health leg (`alert-canary-failure-count`) the failing direction,
 * but neither says what a single run DID; only a per-run record with
 * an `action` leg can.
 *
 * The shape is the homebrew-tap sibling's landed one
 * (`scripts/alert_issue_summary.sh`, its #1113/#1115 family) ported
 * to this repository's lib-module-plus-thin-CLI convention
 * (`lib/lint-summary.mjs` / `lib/scan-summary.mjs`).
 *
 * The `action` leg names what the filing arms did: `comment` and
 * `issue` are the two filing words, `none` a measured did-nothing,
 * and the literal `unknown` the absent-measurement default - never
 * `none`, so a gated-out run and a measured did-nothing stay
 * distinguishable (the checked-nothing polarity every record in this
 * family carries). `watched_count` is DERIVED at run time from the
 * workflow's own `on.workflow_run.workflows:` watch list, never a
 * pasted constant (the tap #810 lesson: a pasted count reports a
 * stale number forever).
 *
 * No exporter, metrics backend, or off-box data flow: the caller
 * prints stdout / appends to `$GITHUB_STEP_SUMMARY` only, and every
 * field is a bounded vocabulary word or a derived count.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

/**
 * The workflow file this record describes: exported so tests, the
 * runbook spec and the wiring doc-drift suite can pin the one file
 * the record is emitted beside (a record naming any other workflow
 * would describe a check this repository does not run - the same rule
 * `ALERT_WORKFLOW_FILE` carries for the alert canary).
 */
export const ALERT_ISSUE_WORKFLOW_FILE = 'scheduled-workflow-failure-issue.yml'

/**
 * The job name this record describes: the workflow's single job. A
 * `JOB` value other than this one is a caller bug and fails fast
 * rather than riding the record as though it were measured.
 */
export const ALERT_ISSUE_JOB = 'open-issue'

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
 * `pass` means the job ran and every step passed; `skip` is the job's
 * correct, by-design state for a green source run (the `if:` gate
 * correctly rejected it - the record exists to name that state, not
 * to fail it); `fail` covers `failure` and `cancelled` because both
 * leave the alert's filing duty unperformed by that run. The literal
 * `unknown` (the caller's absent-value default) stays `unknown` so a
 * record whose status was never bound can never be mistaken for a
 * measured pass.
 *
 * This three-valued shape differs deliberately from the
 * lint/scan records' two-valued one: for those, a skipped check is no
 * window at all (the scanned surface is unverified); for THIS
 * workflow, a skipped run IS the healthy gate outcome - the alert saw
 * a green completion and correctly filed nothing - so mapping
 * `skipped` to `fail` would redden every by-design skip the record
 * exists to name. The homebrew-tap sibling's landed script
 * (`alert_issue_summary.sh`) exits 0 on `skipped` for exactly this
 * reason.
 *
 * @param {string} jobStatus - a value from JOB_STATUS_VOCABULARY
 * @returns {'pass'|'skip'|'fail'|'unknown'} the record's status leg
 */
export function alertIssueStatus(jobStatus) {
  if (jobStatus === 'success') return 'pass'
  if (jobStatus === 'skipped') return 'skip'
  if (jobStatus === 'unknown') return 'unknown'
  return 'fail'
}

/**
 * The action leg's vocabulary: what the filing arms did on this run.
 * `comment` and `issue` are the two filing words (the write-ahead
 * `alert_issue_action=` outputs the workflow's filing steps will
 * publish when the workflow half lands); `none` is a measured
 * did-nothing; the literal `unknown` is the absent-measurement
 * default - never `none`, so a gated-out run and a measured
 * did-nothing stay distinguishable (the checked-nothing rule, the
 * same polarity PATROL_ACTION / STUCK_ACTION / CANARY_ACTION carry).
 */
export const ALERT_ISSUE_ACTION_VOCABULARY = [
  'comment',
  'issue',
  'none',
  'unknown',
]

/**
 * True when `value` is in {@link ALERT_ISSUE_ACTION_VOCABULARY}.
 * @param {string} value
 * @returns {boolean}
 */
export function isAlertIssueActionValue(value) {
  return ALERT_ISSUE_ACTION_VOCABULARY.includes(value)
}

/**
 * The status/action coherence rule: the pairs a wired run can never
 * produce (the same crossed-binding class the patrol-summary and
 * canary-summary coherence guards reject).
 *
 * One-sided by design (the caller that binds no action is unmeasured,
 * never wrong), EXCEPT the one shape that cannot be true: a `skip`
 * status never reached its filing arms, so only `unknown` - or the
 * documented `none`, for a future wiring that measures a did-nothing
 * before the gate - can describe it; a skipped run claiming a filing
 * action it never could have performed is a broken binding and must
 * fail fast before any emission.
 *
 * @param {{status: string, action: string}} pair - the record's
 *        status and action legs
 * @returns {boolean} true when the pair can occur on a wired run
 */
export function alertIssueActionCoheres({ status, action }) {
  if (status === 'skip') {
    return action === 'unknown' || action === 'none'
  }
  return true
}

/**
 * Counts the watched workflows in the alert workflow's own
 * `on.workflow_run.workflows:` watch list, derived at run time from
 * the file on disk (never a pasted constant - the tap #810 lesson).
 *
 * The walk reads the `workflows:` entries inside the `workflow_run:`
 * trigger block - the quoted `- "Name"` lines before the next key at
 * the same or lower indent (`types:`) - and stops at the first
 * non-entry line after them, so a second `workflows:` key elsewhere
 * in the file is not double-counted. An unreadable or absent workflow
 * file maps to 0 with the status leg carrying the outcome (the
 * honest-unreadable fallback the scan-summary family established):
 * never a clean-looking 0-and-pass pair standing in for a missing
 * read.
 *
 * @param {string} workflowsDir - the `.github/workflows` directory
 *        holding the alert workflow file
 * @param {Function} readFile - injectable file reader (tests pass a
 *        fake; the default reads from disk)
 * @returns {number} the watch-list entry count (0 when unreadable)
 */
export function countWatchedWorkflows(
  workflowsDir,
  readFile = (p) => readFileSync(p, 'utf8'),
) {
  let text
  try {
    text = readFile(join(workflowsDir, ALERT_ISSUE_WORKFLOW_FILE))
  } catch {
    return 0
  }
  let inRun = false
  let inList = false
  let count = 0
  for (const line of text.split('\n')) {
    if (/^  workflow_run:/.test(line)) {
      inRun = true
      continue
    }
    if (inRun && /^  [A-Za-z]/.test(line) && !/^  workflow_run:/.test(line)) {
      inRun = false
    }
    if (inRun && /^\s*workflows:/.test(line)) {
      inList = true
      continue
    }
    if (!inList) continue
    if (/^\s*#/.test(line)) continue
    if (/^\s*$/.test(line)) continue
    if (/-\s*"/.test(line)) {
      count += 1
      continue
    }
    inList = false
  }
  return count
}

/**
 * The dispatch job's bounded outcome record: the shape the CLI emits
 * through `log.summary` and the `$GITHUB_STEP_SUMMARY` table.
 *
 * Mirrors `lib/lint-summary.mjs`'s `buildLintSummaryRecord` (the
 * every-alerting-surface-emits-one convention) with the dispatch
 * workflow's own vocabulary: `status` keys on the job OUTCOME, never
 * on anything the job's log happens to contain, because the log is
 * exactly what the gap leaves empty.
 *
 * @param {object} options
 * @param {string} options.jobStatus - the caller-supplied job outcome
 *        (`ALERT_ISSUE_JOB_STATUS` env), a value from
 *        JOB_STATUS_VOCABULARY
 * @param {string} [options.action] - the filing arm's measured action
 *        (`ALERT_ISSUE_ACTION` env), a value from
 *        ALERT_ISSUE_ACTION_VOCABULARY; defaults to the literal
 *        "unknown" (never "none", the absent-measurement default)
 * @param {string} [options.repository] - the `owner/name` the record
 *        describes; defaults to the literal "unknown" so a by-hand run
 *        without REPOSITORY bound still emits a complete record
 * @param {number} [options.watchedCount] - the derived watch-list
 *        count; defaults to 0 (the caller passes
 *        countWatchedWorkflows' output)
 * @returns {Record<string, string|number>} the bounded record
 */
export function buildAlertIssueSummaryRecord({
  jobStatus,
  action = 'unknown',
  repository = 'unknown',
  watchedCount = 0,
} = {}) {
  const status = alertIssueStatus(jobStatus)
  return {
    level: status === 'pass' || status === 'skip' ? 'info' : 'error',
    status,
    job: ALERT_ISSUE_JOB,
    action: String(action),
    watched_count: watchedCount,
    repository: String(repository),
  }
}

/**
 * The (record key, table label) pairs the CLI's step-summary table and
 * the `alert-issue-summary` KNOWN_EVENTS entry render, in table order.
 * Lives beside the record builder (the `LINT_SUMMARY_ROWS` /
 * `CANARY_SUMMARY_ROWS` convention) so the in-process table the CLI
 * appends and the registry-driven table
 * `render-ci-step-summary.mjs` posts from a tee'd log cannot drift
 * apart.
 */
export const ALERT_ISSUE_SUMMARY_ROWS = [
  ['status', 'Status'],
  ['job', 'Job'],
  ['action', 'Filing action'],
  ['watched_count', 'Workflows watched'],
  ['repository', 'Repository'],
]

/**
 * The repository root's workflows directory this module derives the
 * watch-list count from, for callers that do not override it (tests
 * inject their own). Package-private by convention: the CLI passes
 * its own root.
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
 * `validateScanCliEnv` established for the scan-summary CLI.
 *
 * The action leg is validated AND coherence-checked here, before any
 * emission: a mis-bound env var or a crossed status/action pair must
 * not ride the record as though it were measured (the fail-fast
 * contract every record family in this repository carries).
 *
 * @param {object} env - the environment to read (process.env, or an
 *        injected fake in tests)
 * @returns {{error: string}|{jobStatus: string, action: string}} the
 *        validated pair, or the error string the CLI prints and
 *        exits 1 on before any emission
 */
export function validateAlertIssueCliEnv(env) {
  const jobStatus = env.ALERT_ISSUE_JOB_STATUS
  if (!jobStatus) {
    return { error: 'alert-issue-summary.mjs: missing required env var ALERT_ISSUE_JOB_STATUS' }
  }
  if (!isJobStatusValue(jobStatus)) {
    return {
      error:
        `alert-issue-summary.mjs: ALERT_ISSUE_JOB_STATUS '${jobStatus}' is not in the job-outcome vocabulary ` +
        '(success|failure|cancelled|skipped|unknown)',
    }
  }
  let action = env.ALERT_ISSUE_ACTION
  if (action === undefined || action === '') {
    action = 'unknown'
  }
  if (!isAlertIssueActionValue(action)) {
    return {
      error:
        `alert-issue-summary.mjs: ALERT_ISSUE_ACTION '${action}' is not in the action vocabulary ` +
        '(comment|issue|none|unknown)',
    }
  }
  if (!alertIssueActionCoheres({ status: alertIssueStatus(jobStatus), action })) {
    return {
      error:
        `alert-issue-summary.mjs: ALERT_ISSUE_ACTION '${action}' cannot describe a '${jobStatus}' job ` +
        '(a skipped run never reached its filing arm)',
    }
  }
  return { jobStatus, action }
}
