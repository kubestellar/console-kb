/**
 * scan-summary.test.mjs
 *
 * In-process behavior tests for the three runbook-Scope workflows'
 * CI-observability record (issue #4282): the pure helpers in
 * `scripts/lib/scan-summary.mjs` (the job-outcome vocabulary and status
 * mapping, the per-workflow job legs, the bounded record builder) and
 * the wiring of the thin CLI in `scripts/scan-summary.mjs` through its
 * exported `runCli` seam (the #3398 in-process requirement - v8 does
 * not attribute spawned-subprocess coverage, and the per-file
 * `CLI_ENTRY_FLOORS` gate ratchets on the measured ratio).
 *
 * Mirrors `scripts/__tests__/lint-summary.test.mjs` (the
 * actionlint-summary record's suite) test for test: the same
 * fail-fast env validation, the same emit-before-exit contract, the
 * same polarity rule (a skipped or cancelled job is a `fail` window,
 * never a clean one; an unbound status is `unknown`, never a pass).
 *
 * Pure in-process calls: no network, no GitHub API, no process spawn.
 */
import { describe, it, expect, vi } from 'vitest'
import {
  buildScanSummaryRecord,
  isJobStatusValue,
  isScanWorkflow,
  JOB_STATUS_VOCABULARY,
  scanStatus,
  SCAN_SUMMARY_ROWS,
  SCAN_WORKFLOW_JOBS,
} from '../lib/scan-summary.mjs'
import { runCli } from '../scan-summary.mjs'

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

describe('scanStatus: the job-outcome polarity rule', () => {
  it('maps success to pass', () => {
    expect(scanStatus('success')).toBe('pass')
  })

  it('maps failure, cancelled and skipped to fail (each leaves the surface unverified)', () => {
    expect(scanStatus('failure')).toBe('fail')
    expect(scanStatus('cancelled')).toBe('fail')
    expect(scanStatus('skipped')).toBe('fail')
  })

  it('keeps the caller-absent unknown as unknown (never a clean window)', () => {
    expect(scanStatus('unknown')).toBe('unknown')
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

describe('SCAN_WORKFLOW_JOBS: the three workflows the record describes', () => {
  it('names exactly the three record-less Scope workflows', () => {
    expect(Object.keys(SCAN_WORKFLOW_JOBS).sort()).toEqual([
      'codeql',
      'scorecard',
      'stale',
    ])
  })

  it('each entry names the workflow file the record is emitted beside', () => {
    expect(SCAN_WORKFLOW_JOBS.codeql.workflowFile).toBe('codeql.yml')
    expect(SCAN_WORKFLOW_JOBS.scorecard.workflowFile).toBe('scorecard.yml')
    expect(SCAN_WORKFLOW_JOBS.stale.workflowFile).toBe('stale.yml')
  })

  it('isScanWorkflow accepts the three keys and rejects anything else', () => {
    expect(isScanWorkflow('codeql')).toBe(true)
    expect(isScanWorkflow('scorecard')).toBe(true)
    expect(isScanWorkflow('stale')).toBe(true)
    expect(isScanWorkflow('fuzz')).toBe(false)
    expect(isScanWorkflow('unknown')).toBe(false)
    expect(isScanWorkflow(undefined)).toBe(false)
  })
})

describe('buildScanSummaryRecord: the bounded record', () => {
  it('builds the pass shape with the workflow legs resolved', () => {
    const record = buildScanSummaryRecord({
      jobStatus: 'success',
      workflow: 'codeql',
      repository: 'kubestellar/console-kb',
    })
    expect(record).toEqual({
      level: 'info',
      status: 'pass',
      workflow: 'codeql',
      job: 'analyze-javascript',
      matrix: 1,
      repository: 'kubestellar/console-kb',
    })
  })

  it('builds the fail shape with level error (failure carries the red record)', () => {
    const record = buildScanSummaryRecord({
      jobStatus: 'failure',
      workflow: 'stale',
    })
    expect(record.status).toBe('fail')
    expect(record.level).toBe('error')
  })

  it('keeps an unbound workflow leg honest: unknown job, zero matrix (never a plausible leg)', () => {
    const record = buildScanSummaryRecord({ jobStatus: 'success' })
    expect(record.workflow).toBe('unknown')
    expect(record.job).toBe('unknown')
    expect(record.matrix).toBe(0)
  })

  it('defaults repository to the literal unknown (a by-hand run still emits a complete record)', () => {
    const record = buildScanSummaryRecord({
      jobStatus: 'success',
      workflow: 'scorecard',
    })
    expect(record.repository).toBe('unknown')
  })

  it('carries only bounded fields: no run URLs, workflow names from the tree, or error strings', () => {
    const record = buildScanSummaryRecord({
      jobStatus: 'failure',
      workflow: 'scorecard',
      repository: 'kubestellar/console-kb',
    })
    for (const value of Object.values(record)) {
      expect(['string', 'number'].includes(typeof value)).toBe(true)
    }
    expect(Object.keys(record).sort()).toEqual([
      'job',
      'level',
      'matrix',
      'repository',
      'status',
      'workflow',
    ])
  })
})

describe('SCAN_SUMMARY_ROWS: the table contract', () => {
  it('labels exactly the record legs, in table order', () => {
    expect(SCAN_SUMMARY_ROWS.map(([key]) => key)).toEqual([
      'status',
      'workflow',
      'job',
      'matrix',
      'repository',
    ])
  })
})

describe('runCli: the wiring', () => {
  it('emits the record on stdout and exits 0 on a measured pass', () => {
    const lines = []
    const errors = []
    const logger = summarySpy()
    const exit = runCli({
      env: {
        SCAN_JOB_STATUS: 'success',
        SCAN_WORKFLOW: 'stale',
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
    expect(lines[0]).toContain('stale.yml')
    expect(logger.calls).toHaveLength(1)
    expect(logger.calls[0].event).toBe('scan-summary')
    expect(logger.calls[0].fields).toEqual({
      level: 'info',
      status: 'pass',
      workflow: 'stale',
      job: 'stale',
      matrix: 1,
      repository: 'kubestellar/console-kb',
    })
  })

  it('emits the record BEFORE exiting 1 on a fail status (emit-before-exit)', () => {
    const lines = []
    const logger = summarySpy()
    const exit = runCli({
      env: { SCAN_JOB_STATUS: 'failure', SCAN_WORKFLOW: 'codeql' },
      stdout: (line) => lines.push(line),
      stderr: () => {},
      appendFile: () => {},
      logger,
    })
    expect(exit).toBe(1)
    expect(logger.calls).toHaveLength(1)
    expect(logger.calls[0].fields.status).toBe('fail')
    expect(logger.calls[0].fields.level).toBe('error')
  })

  it('exits 1 on unknown (an unmeasured leg must not read as green)', () => {
    const logger = summarySpy()
    const exit = runCli({
      env: { SCAN_JOB_STATUS: 'unknown', SCAN_WORKFLOW: 'codeql' },
      stdout: () => {},
      stderr: () => {},
      appendFile: () => {},
      logger,
    })
    expect(exit).toBe(1)
    expect(logger.calls[0].fields.status).toBe('unknown')
  })

  it('fails fast on a missing SCAN_JOB_STATUS before any emission', () => {
    const logger = summarySpy()
    const errors = []
    const exit = runCli({
      env: { SCAN_WORKFLOW: 'codeql' },
      stdout: () => {},
      stderr: (line) => errors.push(line),
      appendFile: () => {},
      logger,
    })
    expect(exit).toBe(1)
    expect(logger.calls).toHaveLength(0)
    expect(errors[0]).toContain('missing required env var SCAN_JOB_STATUS')
  })

  it('fails fast on an out-of-vocabulary SCAN_JOB_STATUS before any emission', () => {
    const logger = summarySpy()
    const errors = []
    const exit = runCli({
      env: { SCAN_JOB_STATUS: 'bogus', SCAN_WORKFLOW: 'codeql' },
      stdout: () => {},
      stderr: (line) => errors.push(line),
      appendFile: () => {},
      logger,
    })
    expect(exit).toBe(1)
    expect(logger.calls).toHaveLength(0)
    expect(errors[0]).toContain('not in the job-outcome vocabulary')
  })

  it('fails fast on a missing SCAN_WORKFLOW before any emission', () => {
    const logger = summarySpy()
    const exit = runCli({
      env: { SCAN_JOB_STATUS: 'success' },
      stdout: () => {},
      stderr: () => {},
      appendFile: () => {},
      logger,
    })
    expect(exit).toBe(1)
    expect(logger.calls).toHaveLength(0)
  })

  it('fails fast on an out-of-vocabulary SCAN_WORKFLOW (a record naming a workflow this repository does not run describes a check nobody can find)', () => {
    const logger = summarySpy()
    const errors = []
    const exit = runCli({
      env: { SCAN_JOB_STATUS: 'success', SCAN_WORKFLOW: 'fuzz' },
      stdout: () => {},
      stderr: (line) => errors.push(line),
      appendFile: () => {},
      logger,
    })
    expect(exit).toBe(1)
    expect(logger.calls).toHaveLength(0)
    expect(errors[0]).toContain('not one of the three workflows')
  })

  it('appends the step-summary table only when GITHUB_STEP_SUMMARY is set', () => {
    const writes = []
    const appendFile = (path, body) => writes.push({ path, body })
    runCli({
      env: {
        SCAN_JOB_STATUS: 'success',
        SCAN_WORKFLOW: 'scorecard',
        GITHUB_STEP_SUMMARY: '/tmp/does-not-matter.md',
      },
      stdout: () => {},
      stderr: () => {},
      appendFile,
      logger: summarySpy(),
    })
    expect(writes).toHaveLength(1)
    expect(writes[0].path).toBe('/tmp/does-not-matter.md')
    expect(writes[0].body).toContain('## Scan Workflows Summary (scorecard.yml)')
    expect(writes[0].body).toContain('| Status | pass |')

    const noWrites = []
    runCli({
      env: { SCAN_JOB_STATUS: 'success', SCAN_WORKFLOW: 'scorecard' },
      stdout: () => {},
      stderr: () => {},
      appendFile: (path, body) => noWrites.push({ path, body }),
      logger: summarySpy(),
    })
    expect(noWrites).toHaveLength(0)
  })

  it('the human stdout line names the workflow file and both statuses (the by-hand reader surface)', () => {
    const lines = []
    runCli({
      env: { SCAN_JOB_STATUS: 'cancelled', SCAN_WORKFLOW: 'stale' },
      stdout: (line) => lines.push(line),
      stderr: () => {},
      appendFile: () => {},
      logger: summarySpy(),
    })
    expect(lines[0]).toContain('stale.yml')
    expect(lines[0]).toContain('cancelled')
    expect(lines[0]).toContain('fail')
  })
})
