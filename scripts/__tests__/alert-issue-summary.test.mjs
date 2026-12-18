/**
 * alert-issue-summary.test.mjs
 *
 * In-process behavior tests for the alert dispatch workflow's
 * CI-observability record (issue #4296's folded finding, the
 * homebrew-tap #1113 / console-marketplace #1428 class): the pure
 * helpers in `scripts/lib/alert-issue-summary.mjs` (the job-outcome
 * vocabulary and status mapping, the action vocabulary and coherence
 * rule, the derived watch-list count, the bounded record builder) and
 * the wiring of the thin CLI in `scripts/alert-issue-summary.mjs`
 * through its exported `runCli` seam (the #3398 in-process
 * requirement - v8 does not attribute spawned-subprocess coverage,
 * and the per-file `CLI_ENTRY_FLOORS` gate ratchets on the measured
 * ratio).
 *
 * Mirrors `scripts/__tests__/scan-summary.test.mjs` (the
 * scan-summary record's suite) test for test: the same fail-fast env
 * validation, the same emit-before-exit contract, with one deliberate
 * difference the record's own vocabulary carries: `skipped` maps to
 * `skip` (the job's correct, by-design state for a green source run)
 * rather than `fail` - the polarity the homebrew-tap sibling's
 * landed `alert_issue_summary.sh` established for this workflow.
 *
 * The contract under test (each guard exists because its failure mode
 * is a false all-clear or a false alarm for the workflow that files
 * every workflow-failure tracker):
 *   1. a successful job emits the alert-issue-summary record on
 *      stdout with info level, the measured action and the derived
 *      watch-list count, then returns 0;
 *   2. a skipped job is `skip` (the gate working as designed) at info
 *      level and exits 0 - never `fail`, never a red summary step on
 *      every by-design skip;
 *   3. failure and cancelled are `fail` and exit 1 AFTER emitting
 *      (emit-before-exit); `unknown` stays `unknown` (never a pass)
 *      and exits 1 after emitting;
 *   4. a missing or out-of-vocabulary ALERT_ISSUE_JOB_STATUS fails
 *      fast with exit 1 and NOTHING emitted;
 *   5. the action leg's absent default is the literal `unknown`,
 *      never `none` (a gated-out run and a measured did-nothing stay
 *      distinguishable), and an out-of-vocabulary action fails fast
 *      before any emission;
 *   6. the status/action coherence guard refuses a skipped status
 *      carrying a filing action (a shape a wired run can never
 *      produce) before any emission;
 *   7. watched_count is derived from the workflow's own watch list
 *      at run time (real file, second workflows: block, missing
 *      file), never a pasted constant;
 *   8. the $GITHUB_STEP_SUMMARY table is appended when that variable
 *      is set, using the shared appendStepSummaryTable helper;
 *   9. the record's shape is exactly the bounded key set;
 *   10. the ALERT_ISSUE_SUMMARY_ROWS table spec and the KNOWN_EVENTS
 *       registry entry render the same key set (the two tables cannot
 *       drift).
 *
 * Pure in-process calls: no network, no GitHub API, no process spawn.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import {
  ALERT_ISSUE_ACTION_VOCABULARY,
  ALERT_ISSUE_JOB,
  ALERT_ISSUE_SUMMARY_ROWS,
  ALERT_ISSUE_WORKFLOW_FILE,
  alertIssueActionCoheres,
  alertIssueStatus,
  buildAlertIssueSummaryRecord,
  countWatchedWorkflows,
  defaultWorkflowsDir,
  isAlertIssueActionValue,
  isJobStatusValue,
  JOB_STATUS_VOCABULARY,
  validateAlertIssueCliEnv,
} from '../lib/alert-issue-summary.mjs'
import { runCli } from '../alert-issue-summary.mjs'

const __dirname = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = join(__dirname, '..', '..')
const REAL_WORKFLOWS_DIR = join(REPO_ROOT, '.github', 'workflows')

/** A synthetic alert workflow file with a watch list of N entries. */
function syntheticWorkflow(n, extra = '') {
  const entries = Array.from(
    { length: n },
    (_, i) => `      - "Watched Workflow ${i + 1}"`,
  ).join('\n')
  return [
    'name: Open Issue on Scheduled Workflow Failure',
    '',
    'on:',
    '  workflow_run:',
    '    workflows:',
    entries,
    '    types:',
    '      - completed',
    '',
    'permissions: read-all',
    extra,
    'jobs:',
    '  open-issue:',
    '    runs-on: ubuntu-latest',
  ].join('\n')
}

describe('alertIssueStatus: the job-outcome polarity rule', () => {
  it('maps success to pass', () => {
    expect(alertIssueStatus('success')).toBe('pass')
  })

  it('maps skipped to skip (the gate working as designed, never a fail)', () => {
    expect(alertIssueStatus('skipped')).toBe('skip')
  })

  it('maps failure and cancelled to fail (both leave the filing duty unperformed)', () => {
    expect(alertIssueStatus('failure')).toBe('fail')
    expect(alertIssueStatus('cancelled')).toBe('fail')
  })

  it('keeps the caller-absent unknown as unknown (never a clean window)', () => {
    expect(alertIssueStatus('unknown')).toBe('unknown')
  })

  it('covers exactly the job-outcome vocabulary GitHub expressions yield', () => {
    expect(JOB_STATUS_VOCABULARY).toEqual([
      'success',
      'failure',
      'cancelled',
      'skipped',
      'unknown',
    ])
  })
})

describe('isJobStatusValue: the fail-fast vocabulary gate', () => {
  it('accepts every vocabulary word', () => {
    for (const value of JOB_STATUS_VOCABULARY) {
      expect(isJobStatusValue(value)).toBe(true)
    }
  })

  it('rejects out-of-vocabulary values (a mis-bound env var is a caller bug)', () => {
    expect(isJobStatusValue('bogus')).toBe(false)
    expect(isJobStatusValue('')).toBe(false)
    expect(isJobStatusValue('SUCCESS')).toBe(false)
  })
})

describe('the action vocabulary and its coherence rule', () => {
  it('carries exactly the four action words (comment|issue|none|unknown)', () => {
    expect(ALERT_ISSUE_ACTION_VOCABULARY).toEqual(['comment', 'issue', 'none', 'unknown'])
  })

  it('isAlertIssueActionValue accepts the vocabulary and rejects anything else', () => {
    for (const value of ALERT_ISSUE_ACTION_VOCABULARY) {
      expect(isAlertIssueActionValue(value)).toBe(true)
    }
    expect(isAlertIssueActionValue('filed')).toBe(false)
    expect(isAlertIssueActionValue('')).toBe(false)
    expect(isAlertIssueActionValue('none ')).toBe(false)
  })

  it('a skip status only coheres with unknown or none (a skipped run never reached its filing arm)', () => {
    expect(alertIssueActionCoheres({ status: 'skip', action: 'unknown' })).toBe(true)
    expect(alertIssueActionCoheres({ status: 'skip', action: 'none' })).toBe(true)
    expect(alertIssueActionCoheres({ status: 'skip', action: 'comment' })).toBe(false)
    expect(alertIssueActionCoheres({ status: 'skip', action: 'issue' })).toBe(false)
  })

  it('every other status keeps the one-sided rule (an unbound action is unmeasured, never wrong)', () => {
    for (const status of ['pass', 'fail', 'unknown']) {
      for (const action of ALERT_ISSUE_ACTION_VOCABULARY) {
        expect(alertIssueActionCoheres({ status, action })).toBe(true)
      }
    }
  })
})

describe('countWatchedWorkflows: the derived watch list', () => {
  it('counts the real alert workflow\'s watch list (never a pasted constant)', () => {
    const counted = countWatchedWorkflows(REAL_WORKFLOWS_DIR)
    const text = readFileSync(join(REAL_WORKFLOWS_DIR, ALERT_ISSUE_WORKFLOW_FILE), 'utf8')
    const expected = (text.match(/^\s*-\s*"/gm) ?? []).length
    expect(counted).toBe(expected)
    expect(counted).toBeGreaterThan(0)
  })

  it('counts a synthetic watch list of any size (a watch-list edit flows in with no script edit)', () => {
    const dir = mkdtempSync(join(tmpdir(), 'alert-issue-watch-'))
    writeFileSync(join(dir, ALERT_ISSUE_WORKFLOW_FILE), syntheticWorkflow(7))
    expect(countWatchedWorkflows(dir)).toBe(7)
    writeFileSync(join(dir, ALERT_ISSUE_WORKFLOW_FILE), syntheticWorkflow(2))
    expect(countWatchedWorkflows(dir)).toBe(2)
    rmSync(dir, { recursive: true, force: true })
  })

  it('returns 0 when the workflow file is missing (the honest-unreadable fallback)', () => {
    const dir = mkdtempSync(join(tmpdir(), 'alert-issue-absent-'))
    expect(countWatchedWorkflows(dir)).toBe(0)
    rmSync(dir, { recursive: true, force: true })
  })

  it('a second workflows: block outside workflow_run: is not double-counted', () => {
    const dir = mkdtempSync(join(tmpdir(), 'alert-issue-double-'))
    const text = syntheticWorkflow(3).replace(
      'permissions: read-all',
      [
        'permissions: read-all',
        '',
        '# a second workflows: key elsewhere in the file',
        'other_block:',
        '  workflows:',
        '    - "Not A Watched Workflow"',
      ].join('\n'),
    )
    writeFileSync(join(dir, ALERT_ISSUE_WORKFLOW_FILE), text)
    expect(countWatchedWorkflows(dir)).toBe(3)
    rmSync(dir, { recursive: true, force: true })
  })

  it('derives the default workflows dir under the repo root', () => {
    expect(defaultWorkflowsDir(REPO_ROOT)).toBe(REAL_WORKFLOWS_DIR)
  })
})

describe('buildAlertIssueSummaryRecord: the bounded record', () => {
  it('builds the pass shape with the measured action and derived count', () => {
    const record = buildAlertIssueSummaryRecord({
      jobStatus: 'success',
      action: 'comment',
      repository: 'kubestellar/console-kb',
      watchedCount: 18,
    })
    expect(record).toEqual({
      level: 'info',
      status: 'pass',
      job: 'open-issue',
      action: 'comment',
      watched_count: 18,
      repository: 'kubestellar/console-kb',
    })
  })

  it('builds the skip shape at info level (the gate working as designed)', () => {
    const record = buildAlertIssueSummaryRecord({ jobStatus: 'skipped' })
    expect(record.status).toBe('skip')
    expect(record.level).toBe('info')
  })

  it('marks fail and unknown records at the error level', () => {
    expect(buildAlertIssueSummaryRecord({ jobStatus: 'failure' }).level).toBe('error')
    expect(buildAlertIssueSummaryRecord({ jobStatus: 'cancelled' }).level).toBe('error')
    expect(buildAlertIssueSummaryRecord({ jobStatus: 'unknown' }).level).toBe('error')
  })

  it('defaults the action to the literal unknown, never none (the absent-measurement polarity)', () => {
    const record = buildAlertIssueSummaryRecord({ jobStatus: 'success' })
    expect(record.action).toBe('unknown')
  })

  it('defaults repository and watchedCount without inventing measurements', () => {
    const record = buildAlertIssueSummaryRecord({ jobStatus: 'success' })
    expect(record.repository).toBe('unknown')
    expect(record.watched_count).toBe(0)
  })

  it('keeps the key set bounded (no free-text fields)', () => {
    const record = buildAlertIssueSummaryRecord({ jobStatus: 'success' })
    expect(Object.keys(record).sort()).toEqual(
      ['action', 'job', 'level', 'repository', 'status', 'watched_count'].sort(),
    )
  })

  it('pins the workflow file, the job and the table-row spec the record renders through', () => {
    expect(ALERT_ISSUE_WORKFLOW_FILE).toBe('scheduled-workflow-failure-issue.yml')
    expect(ALERT_ISSUE_JOB).toBe('open-issue')
    expect(ALERT_ISSUE_SUMMARY_ROWS.map(([key]) => key)).toEqual([
      'status',
      'job',
      'action',
      'watched_count',
      'repository',
    ])
  })
})

describe('validateAlertIssueCliEnv: the fail-fast env validation', () => {
  it('parses a complete env pair', () => {
    expect(
      validateAlertIssueCliEnv({ ALERT_ISSUE_JOB_STATUS: 'success', ALERT_ISSUE_ACTION: 'issue' }),
    ).toEqual({ jobStatus: 'success', action: 'issue' })
  })

  it('defaults an absent action to the literal unknown (never none)', () => {
    expect(validateAlertIssueCliEnv({ ALERT_ISSUE_JOB_STATUS: 'success' })).toEqual({
      jobStatus: 'success',
      action: 'unknown',
    })
    expect(validateAlertIssueCliEnv({ ALERT_ISSUE_JOB_STATUS: 'success', ALERT_ISSUE_ACTION: '' })).toEqual({
      jobStatus: 'success',
      action: 'unknown',
    })
  })

  it('rejects a missing job status before anything else', () => {
    expect(validateAlertIssueCliEnv({}).error).toContain(
      'missing required env var ALERT_ISSUE_JOB_STATUS',
    )
  })

  it('rejects an out-of-vocabulary job status', () => {
    expect(
      validateAlertIssueCliEnv({ ALERT_ISSUE_JOB_STATUS: 'green' }).error,
    ).toContain("'green' is not in the job-outcome vocabulary")
  })

  it('rejects an out-of-vocabulary action', () => {
    expect(
      validateAlertIssueCliEnv({ ALERT_ISSUE_JOB_STATUS: 'success', ALERT_ISSUE_ACTION: 'filed' }).error,
    ).toContain("'filed' is not in the action vocabulary")
  })

  it('rejects the crossed pair: a skipped status carrying a filing action', () => {
    const result = validateAlertIssueCliEnv({
      ALERT_ISSUE_JOB_STATUS: 'skipped',
      ALERT_ISSUE_ACTION: 'comment',
    })
    expect(result.error).toContain("cannot describe a 'skipped' job")
  })

  it('accepts the documented none action on a skipped status (a future measured did-nothing)', () => {
    expect(
      validateAlertIssueCliEnv({ ALERT_ISSUE_JOB_STATUS: 'skipped', ALERT_ISSUE_ACTION: 'none' }),
    ).toEqual({ jobStatus: 'skipped', action: 'none' })
  })
})

describe('runCli: the in-process wiring of scripts/alert-issue-summary.mjs', () => {
  let stdout
  let stderr
  let summaryLines
  let fakeLogger

  function loadModule() {
    vi.resetModules()
    return import('../alert-issue-summary.mjs')
  }

  beforeEach(() => {
    stdout = []
    stderr = []
    summaryLines = []
    fakeLogger = {
      summary: (event, fields) => summaryLines.push({ event, ...fields }),
    }
  })

  const BASE_ENV = {
    ALERT_ISSUE_JOB_STATUS: 'success',
    ALERT_ISSUE_ACTION: 'comment',
    REPOSITORY: 'kubestellar/console-kb',
    WORKFLOWS_DIR: REAL_WORKFLOWS_DIR,
  }

  function emittedRecord() {
    expect(summaryLines.length).toBe(1)
    expect(summaryLines[0].event).toBe('alert-issue-summary')
    return summaryLines[0]
  }

  it('emits the pass record on stdout and returns 0', async () => {
    const { runCli } = await loadModule()
    const code = runCli({
      env: { ...BASE_ENV },
      stdout: (l) => stdout.push(l),
      stderr: (l) => stderr.push(l),
      logger: fakeLogger,
    })
    expect(code).toBe(0)
    const record = emittedRecord()
    expect(record).toMatchObject({
      level: 'info',
      status: 'pass',
      job: 'open-issue',
      action: 'comment',
      repository: 'kubestellar/console-kb',
    })
    expect(record.watched_count).toBeGreaterThan(0)
    expect(stdout.join('')).toContain('Alert dispatch record')
  })

  it('maps skipped to skip at info level and returns 0 (the by-design state, never reddened)', async () => {
    const { runCli } = await loadModule()
    const code = runCli({
      env: { ...BASE_ENV, ALERT_ISSUE_JOB_STATUS: 'skipped', ALERT_ISSUE_ACTION: undefined },
      stdout: (l) => stdout.push(l),
      stderr: () => {},
      logger: fakeLogger,
    })
    expect(code).toBe(0)
    const record = emittedRecord()
    expect(record.status).toBe('skip')
    expect(record.level).toBe('info')
    expect(record.action).toBe('unknown')
  })

  it('accepts the skipped value only a summary-job binding produces (the #4336 needs-result arm)', async () => {
    // The summary-job wiring (Prevention spec 19's corrected form,
    // issue #4336) binds ALERT_ISSUE_JOB_STATUS to
    // needs.open-issue.result, whose value on a gate-skipped needed
    // job is `skipped` - the one binding shape that reaches the
    // ~99% run class. This arm pins that the mode treats exactly
    // that value as the by-design skip, with no action bound (the
    // job-output lift falls through to `unknown` on a gated-out
    // run, both filing steps having never run).
    const { runCli } = await loadModule()
    const code = runCli({
      env: {
        ...BASE_ENV,
        // The summary job's shape: needs.open-issue.result on a
        // gate-skipped run, with the action lift's fall-through.
        ALERT_ISSUE_JOB_STATUS: 'skipped',
        ALERT_ISSUE_ACTION: undefined,
      },
      stdout: (l) => stdout.push(l),
      stderr: () => {},
      logger: fakeLogger,
    })
    expect(code).toBe(0)
    const record = emittedRecord()
    expect(record.status).toBe('skip')
    expect(record.action).toBe('unknown')
    expect(record.level).toBe('info')
    // And the coherence guard stays armed for this value: a summary
    // job on a gate-skipped run can never have a filing action, and
    // a mis-bound lift must fail fast rather than ride the record.
    expect(
      validateAlertIssueCliEnv({
        ALERT_ISSUE_JOB_STATUS: 'skipped',
        ALERT_ISSUE_ACTION: 'comment',
      }).error,
    ).toContain("cannot describe a 'skipped' job")
  })

  it('maps failure and cancelled to fail, emitting first and exiting 1 (emit-before-exit)', async () => {
    const { runCli } = await loadModule()
    for (const outcome of ['failure', 'cancelled']) {
      summaryLines = []
      const code = runCli({
        env: { ...BASE_ENV, ALERT_ISSUE_JOB_STATUS: outcome },
        stdout: () => {},
        stderr: () => {},
        logger: fakeLogger,
      })
      expect(code, `outcome ${outcome} must exit 1`).toBe(1)
      const record = emittedRecord()
      expect(record.status).toBe('fail')
      expect(record.level).toBe('error')
    }
  })

  it('keeps the absent-value unknown at status unknown (never pass) and exits 1 after emitting', async () => {
    const { runCli } = await loadModule()
    const code = runCli({
      env: { ...BASE_ENV, ALERT_ISSUE_JOB_STATUS: 'unknown' },
      stdout: () => {},
      stderr: () => {},
      logger: fakeLogger,
    })
    expect(code).toBe(1)
    const record = emittedRecord()
    expect(record.status).toBe('unknown')
    expect(record.level).toBe('error')
  })

  it('fails fast with exit 1 and nothing emitted when ALERT_ISSUE_JOB_STATUS is missing', async () => {
    const { runCli } = await loadModule()
    const code = runCli({
      env: { REPOSITORY: 'kubestellar/console-kb' },
      stdout: (l) => stdout.push(l),
      stderr: (l) => stderr.push(l),
      logger: fakeLogger,
    })
    expect(code).toBe(1)
    expect(summaryLines.length).toBe(0)
    expect(stderr.join('')).toContain('missing required env var ALERT_ISSUE_JOB_STATUS')
  })

  it('fails fast on an out-of-vocabulary status before any emission', async () => {
    const { runCli } = await loadModule()
    const code = runCli({
      env: { ...BASE_ENV, ALERT_ISSUE_JOB_STATUS: 'green' },
      stdout: (l) => stdout.push(l),
      stderr: (l) => stderr.push(l),
      logger: fakeLogger,
    })
    expect(code).toBe(1)
    expect(summaryLines.length).toBe(0)
    expect(stderr.join('')).toContain("'green' is not in the job-outcome vocabulary")
  })

  it('fails fast on an out-of-vocabulary action before any emission', async () => {
    const { runCli } = await loadModule()
    const code = runCli({
      env: { ...BASE_ENV, ALERT_ISSUE_ACTION: 'filed' },
      stdout: (l) => stdout.push(l),
      stderr: (l) => stderr.push(l),
      logger: fakeLogger,
    })
    expect(code).toBe(1)
    expect(summaryLines.length).toBe(0)
    expect(stderr.join('')).toContain("'filed' is not in the action vocabulary")
  })

  it('fails fast on the crossed pair (a skipped status carrying a filing action) before any emission', async () => {
    const { runCli } = await loadModule()
    const code = runCli({
      env: { ...BASE_ENV, ALERT_ISSUE_JOB_STATUS: 'skipped', ALERT_ISSUE_ACTION: 'issue' },
      stdout: (l) => stdout.push(l),
      stderr: (l) => stderr.push(l),
      logger: fakeLogger,
    })
    expect(code).toBe(1)
    expect(summaryLines.length).toBe(0)
    expect(stderr.join('')).toContain("cannot describe a 'skipped' job")
  })

  it('derives watched_count from WORKFLOWS_DIR at run time (the tap #810 pasted-arm guard)', async () => {
    const { runCli } = await loadModule()
    const dir = mkdtempSync(join(tmpdir(), 'alert-issue-cli-'))
    writeFileSync(join(dir, ALERT_ISSUE_WORKFLOW_FILE), syntheticWorkflow(5))
    runCli({
      env: { ...BASE_ENV, WORKFLOWS_DIR: dir },
      stdout: () => {},
      stderr: () => {},
      logger: fakeLogger,
    })
    expect(emittedRecord().watched_count).toBe(5)
    rmSync(dir, { recursive: true, force: true })
  })

  it('reports 0 for a missing workflows directory without inventing a measurement', async () => {
    const { runCli } = await loadModule()
    runCli({
      env: { ...BASE_ENV, WORKFLOWS_DIR: join(tmpdir(), 'alert-issue-absent-xyz') },
      stdout: () => {},
      stderr: () => {},
      logger: fakeLogger,
    })
    expect(emittedRecord().watched_count).toBe(0)
    // The status leg is the job outcome, independent of the count: a
    // pass with a 0 count is a real (unreadable-list) state, and a
    // fail with any count stays a fail.
    expect(emittedRecord().status).toBe('pass')
  })

  it('appends the step-summary table through the shared helper when GITHUB_STEP_SUMMARY is set', async () => {
    const { runCli } = await loadModule()
    const summaryPath = join(tmpdir(), `alert-issue-step-${process.pid}.md`)
    rmSync(summaryPath, { force: true })
    const code = runCli({
      env: { ...BASE_ENV, GITHUB_STEP_SUMMARY: summaryPath },
      stdout: () => {},
      stderr: () => {},
      logger: fakeLogger,
      appendFile: (p, content) => appendFileSync(p, content),
    })
    expect(code).toBe(0)
    const table = readFileSync(summaryPath, 'utf-8')
    expect(table).toContain('## Alert Dispatch Summary')
    expect(table).toContain('| Filing action |')
    // Every row label the shared spec declares lands in the table.
    for (const [, label] of ALERT_ISSUE_SUMMARY_ROWS) {
      expect(table).toContain(`| ${label} |`)
    }
    rmSync(summaryPath, { force: true })
  })

  it('writes nothing to any file when GITHUB_STEP_SUMMARY is unset', async () => {
    const { runCli } = await loadModule()
    let appendCalls = 0
    const code = runCli({
      env: { ...BASE_ENV },
      stdout: () => {},
      stderr: () => {},
      logger: fakeLogger,
      appendFile: () => {
        appendCalls += 1
      },
    })
    expect(code).toBe(0)
    expect(appendCalls).toBe(0)
  })
})

describe('the KNOWN_EVENTS registry entry renders the same rows', () => {
  it('registers alert-issue-summary with the lib row spec and a pass/skip/fail/unknown result arm', async () => {
    const { KNOWN_EVENTS } = await import('../render-ci-step-summary.mjs')
    const entry = KNOWN_EVENTS['alert-issue-summary']
    expect(entry).toBeDefined()
    expect(entry.fields).toEqual(ALERT_ISSUE_SUMMARY_ROWS)
    expect(entry.result({ status: 'pass' })).toContain('pass')
    expect(entry.result({ status: 'skip' })).toContain('skip')
    expect(entry.result({ status: 'fail' })).toContain('fail')
    expect(entry.result({ status: 'unknown' })).toContain('unknown')
    // A query-less record class: the result arm must never upgrade an
    // absent status to a pass.
    expect(entry.result({})).not.toContain('✅')
  })
})
