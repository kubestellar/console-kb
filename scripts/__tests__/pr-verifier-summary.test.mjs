/**
 * pr-verifier-summary.test.mjs
 *
 * In-process behavior tests for the PR Verifier check's
 * CI-observability record: the pure helpers in
 * `scripts/lib/pr-verifier-summary.mjs` (the job-outcome vocabulary
 * and status mapping, the checked vocabulary and coherence rule, the
 * bounded record builder) and the wiring of the thin CLI in
 * `scripts/pr-verifier-summary.mjs` through its exported `runCli`
 * seam (the #3398 in-process requirement - v8 does not attribute
 * spawned-subprocess coverage, and the per-file `CLI_ENTRY_FLOORS`
 * gate ratchets on the measured ratio).
 *
 * Mirrors `scripts/__tests__/alert-issue-summary.test.mjs` (the
 * alert dispatch record's suite) test for test: the same fail-fast
 * env validation, the same emit-before-exit contract, the same
 * skipped-is-by-design polarity (a fork PR the job-level `if:` gate
 * correctly rejects), with one vocabulary difference this record
 * carries: the measured leg is `checked` (what the title/body check
 * step measured) where the alert's is `action` (what its filing arm
 * did).
 *
 * The contract under test (each guard exists because its failure mode
 * is a false all-clear or a false alarm for the check that gates
 * every PR's verify feedback):
 *   1. a successful job emits the pr-verifier-summary record on
 *      stdout with info level and the measured check outcome, then
 *      returns 0;
 *   2. a skipped job is `skip` (the fork-PR gate working as designed)
 *      at info level and exits 0 - never `fail`, never a red summary
 *      job on every by-design fork-PR skip;
 *   3. failure and cancelled are `fail` and exit 1 AFTER emitting
 *      (emit-before-exit); `unknown` stays `unknown` (never a pass)
 *      and exits 1 after emitting;
 *   4. a missing or out-of-vocabulary PR_VERIFIER_JOB_STATUS fails
 *      fast with exit 1 and NOTHING emitted;
 *   5. the checked leg's absent default is the literal `unknown`,
 *      never `none` (a gated-out run and a measured no-check stay
 *      distinguishable), and an out-of-vocabulary checked value
 *      fails fast before any emission;
 *   6. the status/checked coherence guard refuses a skipped status
 *      carrying a check outcome and a passing status carrying a
 *      measured failing check (shapes a wired run can never produce)
 *      before any emission;
 *   7. the $GITHUB_STEP_SUMMARY table is appended when that variable
 *      is set, using the shared appendStepSummaryTable helper;
 *   8. the record's shape is exactly the bounded key set;
 *   9. the PR_VERIFIER_SUMMARY_ROWS table spec and the KNOWN_EVENTS
 *      registry entry render the same key set (the two tables cannot
 *      drift).
 *
 * Pure in-process calls: no network, no GitHub API, no process spawn.
 */
import { describe, it, expect } from 'vitest'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import {
  buildPrVerifierSummaryRecord,
  isJobStatusValue,
  isPrVerifierCheckedValue,
  JOB_STATUS_VOCABULARY,
  PR_VERIFIER_CHECKED_VOCABULARY,
  PR_VERIFIER_JOB,
  PR_VERIFIER_SUMMARY_ROWS,
  PR_VERIFIER_WORKFLOW_FILE,
  prVerifierCheckedCoheres,
  prVerifierStatus,
  validatePrVerifierCliEnv,
} from '../lib/pr-verifier-summary.mjs'
import { runCli } from '../pr-verifier-summary.mjs'
import { KNOWN_EVENTS } from '../render-ci-step-summary.mjs'

const __dirname = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = join(__dirname, '..', '..')

/**
 * Captures a logger's summary calls: returns a spy whose calls carry
 * (event, fields), the shape `createLogger().summary` emits.
 */
function summarySpy() {
  const calls = []
  return {
    calls,
    summary: (event, fields) => calls.push({ event, fields }),
  }
}

describe('prVerifierStatus: the job-outcome polarity rule', () => {
  it('maps success to pass', () => {
    expect(prVerifierStatus('success')).toBe('pass')
  })

  it('maps skipped to skip (the fork-PR gate working as designed, never a fail)', () => {
    // 3 of the newest 100 PR Verifier runs are skipped (fork PRs the
    // job-level if: gate correctly rejects); each is the gate doing
    // its job, not a verify failure.
    expect(prVerifierStatus('skipped')).toBe('skip')
  })

  it('maps failure and cancelled to fail (both leave the verify duty unperformed)', () => {
    expect(prVerifierStatus('failure')).toBe('fail')
    expect(prVerifierStatus('cancelled')).toBe('fail')
  })

  it('keeps the caller-absent unknown as unknown (never a clean window)', () => {
    expect(prVerifierStatus('unknown')).toBe('unknown')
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
    expect(isJobStatusValue(undefined)).toBe(false)
    expect(isJobStatusValue('SUCCESS')).toBe(false) // case-sensitive on purpose
  })
})

describe('prVerifierCheckedCoheres: the crossed-binding guard', () => {
  it('accepts the pairs a wired run produces', () => {
    expect(prVerifierCheckedCoheres({ status: 'pass', checked: 'both' })).toBe(true)
    expect(prVerifierCheckedCoheres({ status: 'pass', checked: 'unknown' })).toBe(true)
    expect(prVerifierCheckedCoheres({ status: 'pass', checked: 'none' })).toBe(true)
    expect(prVerifierCheckedCoheres({ status: 'fail', checked: 'fail' })).toBe(true)
    expect(prVerifierCheckedCoheres({ status: 'fail', checked: 'unknown' })).toBe(true)
    expect(prVerifierCheckedCoheres({ status: 'skip', checked: 'unknown' })).toBe(true)
    expect(prVerifierCheckedCoheres({ status: 'skip', checked: 'none' })).toBe(true)
  })

  it('refuses a skipped run claiming a check outcome it never could have performed', () => {
    expect(prVerifierCheckedCoheres({ status: 'skip', checked: 'both' })).toBe(false)
    expect(prVerifierCheckedCoheres({ status: 'skip', checked: 'fail' })).toBe(false)
  })

  it('refuses a passing job claiming a measured failing check', () => {
    // The step-level check exits 1 on a rejection, so the job cannot
    // conclude success while the check measured `fail`: that pair is a
    // crossed binding and must fail fast, not ride the record.
    expect(prVerifierCheckedCoheres({ status: 'pass', checked: 'fail' })).toBe(false)
  })

  it('is one-sided for fail and unknown statuses (the caller that binds no check is unmeasured, never wrong)', () => {
    expect(prVerifierCheckedCoheres({ status: 'fail', checked: 'both' })).toBe(true)
    expect(prVerifierCheckedCoheres({ status: 'unknown', checked: 'both' })).toBe(true)
  })
})

describe('buildPrVerifierSummaryRecord: the bounded record', () => {
  it('builds the pass shape with the measured check leg', () => {
    const record = buildPrVerifierSummaryRecord({
      jobStatus: 'success',
      checked: 'both',
      repository: 'kubestellar/console-kb',
    })
    expect(record).toEqual({
      level: 'info',
      status: 'pass',
      job: 'verify',
      checked: 'both',
      repository: 'kubestellar/console-kb',
    })
  })

  it('builds the skip shape at info level (the fork-PR gate is the healthy outcome)', () => {
    const record = buildPrVerifierSummaryRecord({
      jobStatus: 'skipped',
      repository: 'kubestellar/console-kb',
    })
    expect(record.status).toBe('skip')
    expect(record.level).toBe('info')
    expect(record.checked).toBe('unknown')
  })

  it('builds the fail shape with level error (failure carries the red record)', () => {
    const record = buildPrVerifierSummaryRecord({
      jobStatus: 'failure',
      checked: 'fail',
    })
    expect(record.status).toBe('fail')
    expect(record.level).toBe('error')
  })

  it('defaults repository to the literal unknown (a by-hand run still emits a complete record)', () => {
    const record = buildPrVerifierSummaryRecord({ jobStatus: 'success' })
    expect(record.repository).toBe('unknown')
  })

  it('carries only bounded fields: no PR titles, bodies, URLs or error strings', () => {
    // The PR title and body are unbounded caller-controlled text; the
    // record must never carry them, only the bounded vocabulary that
    // names what the check measured.
    const record = buildPrVerifierSummaryRecord({
      jobStatus: 'failure',
      checked: 'fail',
      repository: 'kubestellar/console-kb',
    })
    for (const value of Object.values(record)) {
      expect(['string', 'number'].includes(typeof value)).toBe(true)
    }
    expect(Object.keys(record).sort()).toEqual([
      'checked',
      'job',
      'level',
      'repository',
      'status',
    ])
  })
})

describe('PR_VERIFIER_SUMMARY_ROWS: the table contract', () => {
  it('labels exactly the record legs, in table order', () => {
    expect(PR_VERIFIER_SUMMARY_ROWS.map(([key]) => key)).toEqual([
      'status',
      'job',
      'checked',
      'repository',
    ])
  })

  it('renders the same key set as the KNOWN_EVENTS registry entry (the two tables cannot drift)', () => {
    const entry = KNOWN_EVENTS['pr-verifier-summary']
    expect(entry).toBeDefined()
    expect(entry.fields.map(([key]) => key)).toEqual(
      PR_VERIFIER_SUMMARY_ROWS.map(([key]) => key),
    )
  })
})

describe('validatePrVerifierCliEnv: the fail-fast gate', () => {
  it('validates the pass pair', () => {
    expect(
      validatePrVerifierCliEnv({
        PR_VERIFIER_JOB_STATUS: 'success',
        PR_VERIFIER_CHECKED: 'both',
      }),
    ).toEqual({ jobStatus: 'success', checked: 'both' })
  })

  it('maps an absent checked leg to the literal unknown (never none)', () => {
    expect(
      validatePrVerifierCliEnv({ PR_VERIFIER_JOB_STATUS: 'success' }),
    ).toEqual({ jobStatus: 'success', checked: 'unknown' })
    expect(
      validatePrVerifierCliEnv({
        PR_VERIFIER_JOB_STATUS: 'success',
        PR_VERIFIER_CHECKED: '',
      }),
    ).toEqual({ jobStatus: 'success', checked: 'unknown' })
  })

  it('rejects a missing job status before any emission', () => {
    expect(validatePrVerifierCliEnv({})).toEqual({
      error: 'pr-verifier-summary.mjs: missing required env var PR_VERIFIER_JOB_STATUS',
    })
  })

  it('rejects an out-of-vocabulary job status', () => {
    expect(
      validatePrVerifierCliEnv({ PR_VERIFIER_JOB_STATUS: 'green' }),
    ).toMatchObject({ error: expect.stringContaining('not in the job-outcome vocabulary') })
  })

  it('rejects an out-of-vocabulary checked value', () => {
    expect(
      validatePrVerifierCliEnv({
        PR_VERIFIER_JOB_STATUS: 'success',
        PR_VERIFIER_CHECKED: 'title-only',
      }),
    ).toMatchObject({ error: expect.stringContaining('not in the checked vocabulary') })
  })

  it('rejects the crossed pairs the coherence guard names (before any emission)', () => {
    expect(
      validatePrVerifierCliEnv({
        PR_VERIFIER_JOB_STATUS: 'skipped',
        PR_VERIFIER_CHECKED: 'both',
      }),
    ).toMatchObject({ error: expect.stringContaining('cannot describe') })
    expect(
      validatePrVerifierCliEnv({
        PR_VERIFIER_JOB_STATUS: 'success',
        PR_VERIFIER_CHECKED: 'fail',
      }),
    ).toMatchObject({ error: expect.stringContaining('cannot describe') })
  })
})

describe('runCli: the wiring', () => {
  it('emits the record on stdout and exits 0 on a measured pass', () => {
    const lines = []
    const errors = []
    const logger = summarySpy()
    const exit = runCli({
      env: {
        PR_VERIFIER_JOB_STATUS: 'success',
        PR_VERIFIER_CHECKED: 'both',
        REPOSITORY: 'kubestellar/console-kb',
      },
      stdout: (line) => lines.push(line),
      stderr: (line) => errors.push(line),
      appendFile: () => {},
      logger,
    })
    expect(exit).toBe(0)
    expect(errors).toEqual([])
    expect(lines).toHaveLength(1)
    expect(lines[0]).toContain('pr-verifier.yml')
    expect(logger.calls).toHaveLength(1)
    expect(logger.calls[0].event).toBe('pr-verifier-summary')
    expect(logger.calls[0].fields).toEqual({
      level: 'info',
      status: 'pass',
      job: 'verify',
      checked: 'both',
      repository: 'kubestellar/console-kb',
    })
  })

  it('emits the skip record at info level and exits 0 (a fork-PR skip is by design)', () => {
    const logger = summarySpy()
    const exit = runCli({
      env: {
        PR_VERIFIER_JOB_STATUS: 'skipped',
        REPOSITORY: 'kubestellar/console-kb',
      },
      stdout: () => {},
      stderr: () => {},
      appendFile: () => {},
      logger,
    })
    expect(exit).toBe(0)
    expect(logger.calls).toHaveLength(1)
    expect(logger.calls[0].fields.status).toBe('skip')
    expect(logger.calls[0].fields.level).toBe('info')
    expect(logger.calls[0].fields.checked).toBe('unknown')
  })

  it('emits the record BEFORE exiting 1 on a fail status (emit-before-exit)', () => {
    const lines = []
    const logger = summarySpy()
    const exit = runCli({
      env: {
        PR_VERIFIER_JOB_STATUS: 'failure',
        PR_VERIFIER_CHECKED: 'fail',
      },
      stdout: (line) => lines.push(line),
      stderr: () => {},
      appendFile: () => {},
      logger,
    })
    expect(exit).toBe(1)
    expect(lines).toHaveLength(1)
    expect(logger.calls).toHaveLength(1)
    expect(logger.calls[0].fields.status).toBe('fail')
    expect(logger.calls[0].fields.level).toBe('error')
  })

  it('exits 1 on unknown (an unmeasured leg must not read as green)', () => {
    const logger = summarySpy()
    const exit = runCli({
      env: { PR_VERIFIER_JOB_STATUS: 'unknown' },
      stdout: () => {},
      stderr: () => {},
      appendFile: () => {},
      logger,
    })
    expect(exit).toBe(1)
    expect(logger.calls).toHaveLength(1)
    expect(logger.calls[0].fields.status).toBe('unknown')
  })

  it('fails fast on a missing job status before any emission', () => {
    const logger = summarySpy()
    const errors = []
    const exit = runCli({
      env: {},
      stdout: () => {},
      stderr: (line) => errors.push(line),
      appendFile: () => {},
      logger,
    })
    expect(exit).toBe(1)
    expect(logger.calls).toHaveLength(0)
    expect(errors[0]).toContain('missing required env var PR_VERIFIER_JOB_STATUS')
  })

  it('fails fast on a crossed status/checked pair before any emission', () => {
    const logger = summarySpy()
    const errors = []
    const exit = runCli({
      env: {
        PR_VERIFIER_JOB_STATUS: 'success',
        PR_VERIFIER_CHECKED: 'fail',
      },
      stdout: () => {},
      stderr: (line) => errors.push(line),
      appendFile: () => {},
      logger,
    })
    expect(exit).toBe(1)
    expect(logger.calls).toHaveLength(0)
    expect(errors[0]).toContain('cannot describe')
  })

  it('appends the step-summary table when GITHUB_STEP_SUMMARY is set', () => {
    const dir = mkdtempSync(join(tmpdir(), 'pr-verifier-summary-'))
    const target = join(dir, 'summary.md')
    const logger = summarySpy()
    runCli({
      env: {
        PR_VERIFIER_JOB_STATUS: 'success',
        PR_VERIFIER_CHECKED: 'both',
        REPOSITORY: 'kubestellar/console-kb',
        GITHUB_STEP_SUMMARY: target,
      },
      stdout: () => {},
      stderr: () => {},
      logger,
    })
    const table = readFileSync(target, 'utf8')
    expect(table).toContain('## PR Verifier Summary')
    expect(table).toContain('| Status | pass |')
    expect(table).toContain('| Job | verify |')
    expect(table).toContain('| Check outcome | both |')
    expect(table).toContain('| Repository | kubestellar/console-kb |')
    rmSync(dir, { recursive: true, force: true })
  })

  it('does not touch the step summary when GITHUB_STEP_SUMMARY is unset', () => {
    const logger = summarySpy()
    let wrote = 0
    const exit = runCli({
      env: { PR_VERIFIER_JOB_STATUS: 'skipped' },
      stdout: () => {},
      stderr: () => {},
      appendFile: () => {
        wrote += 1
      },
      logger,
    })
    expect(exit).toBe(0)
    expect(wrote).toBe(0)
  })
})

describe('the record names the check it describes (no silent rename)', () => {
  it('pins the workflow file and job the record describes', () => {
    // PR_VERIFIER_WORKFLOW_FILE is the workflow whose runs the record
    // rides; PR_VERIFIER_JOB is the job key pr-verifier.yml carries.
    // A rename of either must fail here, not ride silently as a
    // record describing a check that does not run.
    expect(PR_VERIFIER_WORKFLOW_FILE).toBe('pr-verifier.yml')
    expect(PR_VERIFIER_JOB).toBe('verify')
    const workflow = readFileSync(
      join(REPO_ROOT, '.github', 'workflows', 'pr-verifier.yml'),
      'utf8',
    )
    expect(workflow).toContain('name: PR Verifier')
    expect(workflow).toContain('verify:')
  })

  it('covers exactly the checked vocabulary the lib defines', () => {
    expect(PR_VERIFIER_CHECKED_VOCABULARY).toEqual([
      'both',
      'fail',
      'none',
      'unknown',
    ])
    for (const value of PR_VERIFIER_CHECKED_VOCABULARY) {
      expect(isPrVerifierCheckedValue(value)).toBe(true)
    }
    expect(isPrVerifierCheckedValue('bogus')).toBe(false)
    expect(isPrVerifierCheckedValue('BOTH')).toBe(false)
    expect(isPrVerifierCheckedValue(undefined)).toBe(false)
  })
})
