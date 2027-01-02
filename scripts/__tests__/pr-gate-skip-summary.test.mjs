/**
 * pr-gate-skip-summary.test.mjs
 *
 * In-process behavior tests for the three count-gated PR-mode mission
 * gates' zero-scan record (issue #4574, the sixteenth gap of the
 * record family docs/slo.md tracks): the pure helpers in
 * `scripts/lib/pr-gate-skip-summary.mjs` (the gate and job-outcome
 * vocabularies, the count parser and scan-status derivation, the
 * crossed-binding coherence rule, the bounded record builder) and the
 * wiring of the thin CLI in `scripts/pr-gate-skip-summary.mjs`
 * through its exported `runCli` seam (the #3398 in-process
 * requirement - v8 does not attribute spawned-subprocess coverage,
 * and the per-file `CLI_ENTRY_FLOORS` gate ratchets on the measured
 * ratio).
 *
 * Mirrors `scripts/__tests__/pr-verifier-summary.test.mjs` (the PR
 * Verifier record's suite) test for test: the same fail-fast env
 * validation, the same emit-before-exit contract, the same
 * skipped-is-by-design polarity, with one vocabulary difference this
 * record carries: the measured leg is `scan_status` + `changed_count`
 * (what the gate's detect step measured) where the PR Verifier's is
 * `checked` (what its title/body check measured).
 *
 * The contract under test (each guard exists because its failure mode
 * is a false all-clear or a false alarm for the arm that made the
 * #4508 pathspec window invisible):
 *   1. a green gate job over a measured zero count emits the record
 *      with `scan_status=skip`, `changed_count=0`, info level, and
 *      returns 0 - the count gate working as designed, never a fail;
 *   2. a green gate job over a measured positive count emits
 *      `scan_status=scan` (the scan step had files to scan) and
 *      returns 0;
 *   3. an absent count maps to the literal `unknown`, never a coerced
 *      zero (a gated-out run and a measured zero-scan window stay
 *      distinguishable), and the `unknown` status exits 1 AFTER
 *      emitting;
 *   4. failure and cancelled job outcomes are `fail` and exit 1 AFTER
 *      emitting (emit-before-exit);
 *   5. a missing or out-of-vocabulary GATE / GATE_JOB_STATUS fails
 *      fast with exit 1 and NOTHING emitted;
 *   6. the coherence guard refuses a `skip` scan-status over a
 *      positive measured count and a `scan` scan-status over a
 *      measured zero (shapes a wired run can never produce) before
 *      any emission;
 *   7. the $GITHUB_STEP_SUMMARY table is appended when that variable
 *      is set, using the shared appendStepSummaryTable helper;
 *   8. the record's shape is exactly the bounded key set;
 *   9. the PR_GATE_SKIP_SUMMARY_ROWS table spec and the KNOWN_EVENTS
 *      registry entry render the same key set (the two tables cannot
 *      drift);
 *   10. the three gates the record names are exactly the three
 *       count-gated PR-mode gates whose scan steps carry a count
 *       condition in their workflow files (derived from the workflow
 *       YAML at test time, never a hand-maintained claim).
 *
 * Pure in-process calls plus filesystem reads: no network, no GitHub
 * API, no process spawn.
 */
import { describe, it, expect } from 'vitest'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import {
  buildPrGateSkipSummaryRecord,
  isJobStatusValue,
  isPrGateSkipGateValue,
  isScanStatusValue,
  JOB_STATUS_VOCABULARY,
  parseChangedCount,
  prGateSkipCoheres,
  PR_GATE_SKIP_GATES,
  PR_GATE_SKIP_GATE_VOCABULARY,
  PR_GATE_SKIP_SUMMARY_ROWS,
  prGateSkipJob,
  prGateSkipStatus,
  prGateSkipWorkflowFile,
  scanStatusForCount,
  SCAN_STATUS_VOCABULARY,
  validatePrGateSkipCliEnv,
} from '../lib/pr-gate-skip-summary.mjs'
import { runCli } from '../pr-gate-skip-summary.mjs'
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

describe('prGateSkipStatus: the job-outcome polarity rule', () => {
  it('maps success to pass', () => {
    expect(prGateSkipStatus('success')).toBe('pass')
  })

  it('maps a job-level skipped to skip (the on.paths filter working as designed, never a fail)', () => {
    // A job-level skip is the workflow's own trigger filter rejecting
    // the event shape (kb-quality-enforcement's on.pull_request.paths
    // gates the whole workflow); each is the gate doing its job.
    expect(prGateSkipStatus('skipped')).toBe('skip')
  })

  it('maps failure and cancelled to fail (both leave the gate duty unperformed)', () => {
    expect(prGateSkipStatus('failure')).toBe('fail')
    expect(prGateSkipStatus('cancelled')).toBe('fail')
  })

  it('keeps the caller-absent unknown as unknown (never a clean window)', () => {
    expect(prGateSkipStatus('unknown')).toBe('unknown')
  })

  it('covers exactly the job-outcome vocabulary GitHub expressions yield', () => {
    expect(JOB_STATUS_VOCABULARY).toEqual([
      'success',
      'failure',
      'cancelled',
      'skipped',
      'unknown',
    ])
    for (const value of JOB_STATUS_VOCABULARY) {
      expect(isJobStatusValue(value)).toBe(true)
    }
    expect(isJobStatusValue('bogus')).toBe(false)
    expect(isJobStatusValue('')).toBe(false)
    expect(isJobStatusValue('SUCCESS')).toBe(false) // case-sensitive on purpose
  })
})

describe('parseChangedCount and scanStatusForCount: the measured leg', () => {
  it('parses a decimal digit string to a number', () => {
    expect(parseChangedCount('0')).toBe(0)
    expect(parseChangedCount('3')).toBe(3)
    expect(parseChangedCount(' 74 ')).toBe(74)
  })

  it('maps absent, empty and non-numeric values to the literal unknown, never a coerced zero', () => {
    // The load-bearing default: an absent measurement must not read
    // as a measured zero-scan window - that is the exact polarity the
    // #4508 window needed (a pathspec that silently selects nothing
    // reads as a measured clean skip if absent coerces to 0).
    expect(parseChangedCount(undefined)).toBe('unknown')
    expect(parseChangedCount('')).toBe('unknown')
    expect(parseChangedCount('   ')).toBe('unknown')
    expect(parseChangedCount('abc')).toBe('unknown')
    expect(parseChangedCount('-1')).toBe('unknown')
    expect(parseChangedCount('1.5')).toBe('unknown')
  })

  it('derives skip from a measured zero, scan from a measured positive count', () => {
    expect(scanStatusForCount(0)).toBe('skip')
    expect(scanStatusForCount(1)).toBe('scan')
    expect(scanStatusForCount(74)).toBe('scan')
    expect(scanStatusForCount('unknown')).toBe('unknown')
  })

  it('covers exactly the scan-status vocabulary', () => {
    expect(SCAN_STATUS_VOCABULARY).toEqual(['scan', 'skip', 'unknown'])
    for (const value of SCAN_STATUS_VOCABULARY) {
      expect(isScanStatusValue(value)).toBe(true)
    }
    expect(isScanStatusValue('bogus')).toBe(false)
    expect(isScanStatusValue('SKIP')).toBe(false)
  })
})

describe('prGateSkipCoheres: the crossed-binding guard', () => {
  it('accepts the pairs a wired run produces', () => {
    expect(prGateSkipCoheres({ scanStatus: 'skip', changedCount: 0 })).toBe(true)
    expect(prGateSkipCoheres({ scanStatus: 'scan', changedCount: 3 })).toBe(true)
    expect(prGateSkipCoheres({ scanStatus: 'unknown', changedCount: 'unknown' })).toBe(true)
    // A green job whose caller bound no count is unmeasured, never wrong.
    expect(prGateSkipCoheres({ scanStatus: 'unknown', changedCount: 0 })).toBe(true)
  })

  it('refuses a skip scan-status over a positive measured count', () => {
    // The count gate skips only a measured zero; a positive measured
    // count with a skip scan-status is a crossed binding and must
    // fail fast, not ride the record as though it were measured.
    expect(prGateSkipCoheres({ scanStatus: 'skip', changedCount: 3 })).toBe(false)
  })

  it('refuses a scan scan-status over a measured zero', () => {
    // The scan step runs only on a measured positive count; a scan
    // scan-status over a measured zero is a crossed binding.
    expect(prGateSkipCoheres({ scanStatus: 'scan', changedCount: 0 })).toBe(false)
  })
})

describe('buildPrGateSkipSummaryRecord: the bounded record', () => {
  it('builds the measured zero-scan shape at info level (the count gate working as designed)', () => {
    const record = buildPrGateSkipSummaryRecord({
      gate: 'scan-missions',
      jobStatus: 'success',
      changedCount: 0,
      repository: 'kubestellar/console-kb',
    })
    expect(record).toEqual({
      level: 'info',
      status: 'pass',
      gate: 'scan-missions',
      job: 'scan',
      scan_status: 'skip',
      changed_count: 0,
      repository: 'kubestellar/console-kb',
    })
  })

  it('builds the scanned shape for a positive count', () => {
    const record = buildPrGateSkipSummaryRecord({
      gate: 'validate-schema',
      jobStatus: 'success',
      changedCount: 74,
    })
    expect(record.status).toBe('pass')
    expect(record.scan_status).toBe('scan')
    expect(record.changed_count).toBe(74)
  })

  it('defaults an unbound count to the literal unknown, never zero', () => {
    const record = buildPrGateSkipSummaryRecord({
      gate: 'kb-quality-enforcement',
      jobStatus: 'success',
    })
    expect(record.scan_status).toBe('unknown')
    expect(record.changed_count).toBe('unknown')
    expect(record.repository).toBe('unknown')
  })

  it('builds the fail shape with level error', () => {
    const record = buildPrGateSkipSummaryRecord({
      gate: 'scan-missions',
      jobStatus: 'failure',
      changedCount: 2,
    })
    expect(record.status).toBe('fail')
    expect(record.level).toBe('error')
  })

  it('carries only bounded fields: no file paths, PR titles or error strings', () => {
    // The changed-file list is unbounded caller-controlled content;
    // the record must never carry it, only the bounded vocabulary and
    // the count that name what the gate measured.
    const record = buildPrGateSkipSummaryRecord({
      gate: 'scan-missions',
      jobStatus: 'failure',
      changedCount: 2,
      repository: 'kubestellar/console-kb',
    })
    for (const value of Object.values(record)) {
      expect(['string', 'number'].includes(typeof value)).toBe(true)
    }
    expect(Object.keys(record).sort()).toEqual([
      'changed_count',
      'gate',
      'job',
      'level',
      'repository',
      'scan_status',
      'status',
    ])
  })
})

describe('PR_GATE_SKIP_SUMMARY_ROWS: the table contract', () => {
  it('labels exactly the record legs, in table order', () => {
    expect(PR_GATE_SKIP_SUMMARY_ROWS.map(([key]) => key)).toEqual([
      'status',
      'gate',
      'job',
      'scan_status',
      'changed_count',
      'repository',
    ])
  })

  it('renders the same key set as the KNOWN_EVENTS registry entry (the two tables cannot drift)', () => {
    const entry = KNOWN_EVENTS['pr-gate-skip-summary']
    expect(entry).toBeDefined()
    expect(entry.fields.map(([key]) => key)).toEqual(
      PR_GATE_SKIP_SUMMARY_ROWS.map(([key]) => key),
    )
  })
})

describe('validatePrGateSkipCliEnv: the fail-fast gate', () => {
  it('validates the measured zero-scan triple', () => {
    expect(
      validatePrGateSkipCliEnv({
        GATE: 'scan-missions',
        GATE_JOB_STATUS: 'success',
        GATE_CHANGED_COUNT: '0',
      }),
    ).toEqual({ gate: 'scan-missions', jobStatus: 'success', changedCount: 0 })
  })

  it('maps an absent count to the literal unknown (never zero)', () => {
    expect(
      validatePrGateSkipCliEnv({
        GATE: 'scan-missions',
        GATE_JOB_STATUS: 'success',
      }),
    ).toEqual({ gate: 'scan-missions', jobStatus: 'success', changedCount: 'unknown' })
  })

  it('rejects a missing gate before any emission', () => {
    expect(validatePrGateSkipCliEnv({})).toEqual({
      error: 'pr-gate-skip-summary.mjs: missing required env var GATE',
    })
  })

  it('rejects an out-of-vocabulary gate (a record must not describe a gate outside the scope)', () => {
    expect(
      validatePrGateSkipCliEnv({ GATE: 'mission-safety-scan', GATE_JOB_STATUS: 'success' }),
    ).toMatchObject({ error: expect.stringContaining('is not in the gate vocabulary') })
    expect(
      validatePrGateSkipCliEnv({ GATE: 'bogus', GATE_JOB_STATUS: 'success' }),
    ).toMatchObject({ error: expect.stringContaining('is not in the gate vocabulary') })
  })

  it('rejects a missing job status before any emission', () => {
    expect(validatePrGateSkipCliEnv({ GATE: 'scan-missions' })).toEqual({
      error: 'pr-gate-skip-summary.mjs: missing required env var GATE_JOB_STATUS',
    })
  })

  it('rejects an out-of-vocabulary job status', () => {
    expect(
      validatePrGateSkipCliEnv({ GATE: 'scan-missions', GATE_JOB_STATUS: 'green' }),
    ).toMatchObject({ error: expect.stringContaining('not in the job-outcome vocabulary') })
  })

  it('the env-derived scan-status can never cross the count (the derivation is the guard)', () => {
    // The scan-status leg is DERIVED from the count
    // (scanStatusForCount), never caller-supplied, so the crossed
    // pairs the coherence guard names (a skip over a positive count,
    // a scan over a zero) cannot enter through the env at all: a
    // positive count validates as a scan, a zero as a skip. This is
    // the load-bearing design difference from the PR Verifier's
    // caller-supplied checked leg - here the caller cannot claim a
    // skip the count contradicts.
    expect(
      validatePrGateSkipCliEnv({
        GATE: 'scan-missions',
        GATE_JOB_STATUS: 'success',
        GATE_CHANGED_COUNT: '3',
      }),
    ).toMatchObject({ changedCount: 3 })
    expect(scanStatusForCount(3)).toBe('scan')
    expect(scanStatusForCount(0)).toBe('skip')
  })
})

describe('runCli: the wiring', () => {
  it('emits the measured zero-scan record on stdout and exits 0', () => {
    const lines = []
    const errors = []
    const logger = summarySpy()
    const exit = runCli({
      env: {
        GATE: 'scan-missions',
        GATE_JOB_STATUS: 'success',
        GATE_CHANGED_COUNT: '0',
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
    expect(lines[0]).toContain('scan-missions.yml')
    expect(logger.calls).toHaveLength(1)
    expect(logger.calls[0].event).toBe('pr-gate-skip-summary')
    expect(logger.calls[0].fields).toEqual({
      level: 'info',
      status: 'pass',
      gate: 'scan-missions',
      job: 'scan',
      scan_status: 'skip',
      changed_count: 0,
      repository: 'kubestellar/console-kb',
    })
  })

  it('emits the scanned record for a positive count and exits 0', () => {
    const logger = summarySpy()
    const exit = runCli({
      env: {
        GATE: 'validate-schema',
        GATE_JOB_STATUS: 'success',
        GATE_CHANGED_COUNT: '74',
        REPOSITORY: 'kubestellar/console-kb',
      },
      stdout: () => {},
      stderr: () => {},
      appendFile: () => {},
      logger,
    })
    expect(exit).toBe(0)
    expect(logger.calls[0].fields.scan_status).toBe('scan')
    expect(logger.calls[0].fields.changed_count).toBe(74)
  })

  it('emits the record BEFORE exiting 1 on a fail status (emit-before-exit)', () => {
    const lines = []
    const logger = summarySpy()
    const exit = runCli({
      env: {
        GATE: 'kb-quality-enforcement',
        GATE_JOB_STATUS: 'failure',
        GATE_CHANGED_COUNT: '2',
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

  it('exits 1 on an unknown job status (an unmeasured leg must not read as green)', () => {
    const logger = summarySpy()
    const exit = runCli({
      env: { GATE: 'scan-missions', GATE_JOB_STATUS: 'unknown' },
      stdout: () => {},
      stderr: () => {},
      appendFile: () => {},
      logger,
    })
    expect(exit).toBe(1)
    expect(logger.calls).toHaveLength(1)
    expect(logger.calls[0].fields.status).toBe('unknown')
  })

  it('fails fast on a missing gate before any emission', () => {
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
    expect(errors[0]).toContain('missing required env var GATE')
  })

  it('appends the step-summary table when GITHUB_STEP_SUMMARY is set', () => {
    const dir = mkdtempSync(join(tmpdir(), 'pr-gate-skip-summary-'))
    const target = join(dir, 'summary.md')
    const logger = summarySpy()
    runCli({
      env: {
        GATE: 'scan-missions',
        GATE_JOB_STATUS: 'success',
        GATE_CHANGED_COUNT: '0',
        REPOSITORY: 'kubestellar/console-kb',
        GITHUB_STEP_SUMMARY: target,
      },
      stdout: () => {},
      stderr: () => {},
      logger,
    })
    const table = readFileSync(target, 'utf8')
    expect(table).toContain('## PR-Mode Gate Summary')
    expect(table).toContain('| Status | pass |')
    expect(table).toContain('| Gate | scan-missions |')
    expect(table).toContain('| Scan status | skip |')
    expect(table).toContain('| Changed files | 0 |')
    expect(table).toContain('| Repository | kubestellar/console-kb |')
    rmSync(dir, { recursive: true, force: true })
  })

  it('does not touch the step summary when GITHUB_STEP_SUMMARY is unset', () => {
    const logger = summarySpy()
    let wrote = 0
    const exit = runCli({
      env: { GATE: 'scan-missions', GATE_JOB_STATUS: 'success' },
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

describe('the record names the gates it describes (no silent rename, no scope creep)', () => {
  it('pins the three gates, their workflow files and job keys', () => {
    expect(PR_GATE_SKIP_GATES).toEqual([
      { gate: 'scan-missions', workflowFile: 'scan-missions.yml', job: 'scan' },
      { gate: 'validate-schema', workflowFile: 'validate-schema.yml', job: 'validate' },
      {
        gate: 'kb-quality-enforcement',
        workflowFile: 'kb-quality-enforcement.yml',
        job: 'quality-check',
      },
    ])
    expect(prGateSkipWorkflowFile('scan-missions')).toBe('scan-missions.yml')
    expect(prGateSkipJob('scan-missions')).toBe('scan')
    for (const value of PR_GATE_SKIP_GATE_VOCABULARY) {
      expect(isPrGateSkipGateValue(value)).toBe(true)
    }
    expect(isPrGateSkipGateValue('mission-safety-scan')).toBe(false)
    expect(isPrGateSkipGateValue('mission-content-validation')).toBe(false)
  })

  it('the three gates are exactly the PR-mode mission gates whose scan steps carry a count condition in their workflow files (derived, not hand-claimed)', () => {
    // Derivation guard (the ruling shape on kubestellar-mcp#1400):
    // read each of the five PR-mode mission gates' workflow YAML at
    // test time and check which scan steps carry a count/files-changed
    // condition. The three the record covers are exactly those; the
    // two whose scan steps are ungated (mission-safety-scan,
    // mission-content-validation) are exactly the ones outside the
    // vocabulary - so a future workflow edit that gates a fourth
    // scan step, or drops a gate from one of these three, fails here
    // instead of silently leaving the record's scope stale.
    const prModeGates = [
      { gate: 'scan-missions', workflowFile: 'scan-missions.yml' },
      { gate: 'validate-schema', workflowFile: 'validate-schema.yml' },
      { gate: 'mission-safety-scan', workflowFile: 'mission-safety-scan.yml' },
      { gate: 'mission-content-validation', workflowFile: 'mission-content-validation.yml' },
      { gate: 'kb-quality-enforcement', workflowFile: 'kb-quality-enforcement.yml' },
    ]
    const countGated = []
    for (const gate of prModeGates) {
      const body = readFileSync(
        join(REPO_ROOT, '.github', 'workflows', gate.workflowFile),
        'utf8',
      )
      const hasCountGate =
        body.includes("outputs.count != '0'") ||
        body.includes("outputs.files_changed == 'true'")
      if (hasCountGate) countGated.push(gate.gate)
    }
    expect(countGated.sort()).toEqual([...PR_GATE_SKIP_GATE_VOCABULARY].sort())
  })

  it('each named workflow file exists and carries its named job key', () => {
    for (const entry of PR_GATE_SKIP_GATES) {
      const body = readFileSync(
        join(REPO_ROOT, '.github', 'workflows', entry.workflowFile),
        'utf8',
      )
      expect(body).toContain(`  ${entry.job}:`)
    }
  })
})
