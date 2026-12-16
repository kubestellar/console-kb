/**
 * workflow-failure-notify-scheduled-staleness-summary-main.test.mjs
 *
 * The in-process main() suite for the `scheduled-staleness-summary`
 * mode of scripts/workflow-failure-notify.mjs (issue #4299): the
 * staleness window's own outcome record, the emitter the lib's
 * SCHEDULED_STALENESS_ROWS has described since #4256 with no mode
 * producing it. Without this mode the window's only surviving record
 * was the canary record's `scheduled_staleness` verdict leg - a bare
 * step outcome with no magnitude - and the step's published
 * late_count died in the step log.
 *
 * In-process per the CLI entry coverage floor (the #3398 class: v8
 * does not attribute a spawned child's execution to the file under
 * test, so a spawn-only suite would leave the case block
 * un-instrumented and breach the file's per-file floor).
 *
 * The mode performs no query of its own: its inputs are the count
 * step's outputs (STALENESS_STATUS / LATE_COUNT / optional WATCHED),
 * so no child_process mock is needed - only the stdout/stderr/exit
 * spies the sibling summary suites use.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

async function loadModule() {
  vi.resetModules()
  return await import('../workflow-failure-notify.mjs')
}

const SUMMARY_ENV = {
  REPOSITORY: 'kubestellar/console-kb',
  STALENESS_STATUS: 'pass',
  LATE_COUNT: '0',
}

function recordLine(writeSpy) {
  return writeSpy.mock.calls
    .map(([chunk]) => String(chunk))
    .join('')
    .split('\n')
    .find((l) => l.includes('scheduled-staleness-summary'))
}

describe('workflow-failure-notify.mjs main() — scheduled-staleness-summary', () => {
  let writeSpy
  let stderrSpy
  let exitSpy
  beforeEach(() => {
    writeSpy = vi.spyOn(process.stdout, 'write').mockImplementation(() => true)
    stderrSpy = vi.spyOn(process.stderr, 'write').mockImplementation(() => true)
    exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => undefined)
  })
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('emits the pass record with the table default watched leg and returns 0', async () => {
    const { main } = await loadModule()
    const result = main('scheduled-staleness-summary', { ...SUMMARY_ENV })
    expect(result).toBe(0)
    expect(exitSpy).not.toHaveBeenCalled()
    const line = recordLine(writeSpy)
    expect(line).toBeDefined()
    const record = JSON.parse(line)
    expect(record).toMatchObject({
      event: 'scheduled-staleness-summary',
      level: 'info',
      status: 'pass',
      late_count: '0',
      // The watched leg defaults to the lib-pinned watch table's own
      // length, so a by-hand run cannot paste a stale count.
      watched: 11,
    })
  })

  it('keeps late_count textual: the detected state carries its magnitude, not a verdict alone', async () => {
    // The window DETECTING its class (an overdue scheduled workflow):
    // info level and exit 0 here - the alarm exit belongs to the
    // count step that filed, the same polarity the canary record's
    // own "stale" status carries.
    const { main } = await loadModule()
    const result = main('scheduled-staleness-summary', {
      ...SUMMARY_ENV,
      STALENESS_STATUS: 'late',
      LATE_COUNT: '3',
    })
    expect(result).toBe(0)
    expect(exitSpy).not.toHaveBeenCalled()
    const record = JSON.parse(recordLine(writeSpy))
    expect(record).toMatchObject({
      status: 'late',
      late_count: '3',
      level: 'info',
    })
    // And it stays a string: the count must keep its textual form so
    // nothing parsing the record numerically can misread it.
    expect(typeof record.late_count).toBe('string')
  })

  it('emits the query_error record first and then exits 1 (late_count is the literal unknown, never zero)', async () => {
    // The polarity rule: a dead count query must never read as a
    // clean window. The record is emitted first so the failure stays
    // grep-able, then the exit carries it to the job conclusion for
    // an if: always() step - it must not wash the count step's red.
    const { main } = await loadModule()
    main('scheduled-staleness-summary', {
      ...SUMMARY_ENV,
      STALENESS_STATUS: 'query_error',
      LATE_COUNT: 'unknown',
    })
    const line = recordLine(writeSpy)
    expect(line).toBeDefined()
    const record = JSON.parse(line)
    expect(record).toMatchObject({
      level: 'error',
      status: 'query_error',
      late_count: 'unknown',
    })
    expect(exitSpy).toHaveBeenCalledWith(1)
  })

  it('fails fast on an out-of-vocabulary STALENESS_STATUS, nothing emitted', async () => {
    // A mis-bound env var must not ride the record as though it were
    // measured: the guard fires BEFORE the emission (a partial record
    // is worse than none - it reads as a run that happened).
    const { main } = await loadModule()
    exitSpy.mockImplementation((code) => {
      throw new Error(`__PROCESS_EXIT_${code}__`)
    })
    expect(() =>
      main('scheduled-staleness-summary', {
        ...SUMMARY_ENV,
        STALENESS_STATUS: 'stale',
      }),
    ).toThrow('__PROCESS_EXIT_1__')
    expect(stderrSpy).toHaveBeenCalledWith(
      expect.stringContaining("STALENESS_STATUS 'stale' is not in the staleness vocabulary (pass|late|query_error)"),
    )
    expect(recordLine(writeSpy)).toBeUndefined()
  })

  it('fails fast on each missing required env var, nothing emitted', async () => {
    const { main } = await loadModule()
    exitSpy.mockImplementation((code) => {
      throw new Error(`__PROCESS_EXIT_${code}__`)
    })
    for (const missing of ['REPOSITORY', 'STALENESS_STATUS']) {
      const env = { ...SUMMARY_ENV }
      delete env[missing]
      stderrSpy.mockClear()
      writeSpy.mockClear()
      expect(() => main('scheduled-staleness-summary', env), `missing ${missing}`).toThrow(
        '__PROCESS_EXIT_1__',
      )
      expect(stderrSpy, `missing ${missing}`).toHaveBeenCalledWith(
        expect.stringContaining(`missing required env var ${missing}`),
      )
      expect(recordLine(writeSpy)).toBeUndefined()
    }
  })

  it('refuses a pass status riding a non-zero count (the crossed-binding pair)', async () => {
    // pass is the measured-clean arm and pairs with late_count=0 -
    // the shape the step's -eq 0 guard publishes. A non-zero count
    // under a pass status is a broken binding the step cannot
    // produce, and a partial record would read as a clean window
    // that measured a late workflow.
    const { main } = await loadModule()
    exitSpy.mockImplementation((code) => {
      throw new Error(`__PROCESS_EXIT_${code}__`)
    })
    expect(() =>
      main('scheduled-staleness-summary', {
        ...SUMMARY_ENV,
        LATE_COUNT: '2',
      }),
    ).toThrow('__PROCESS_EXIT_1__')
    expect(stderrSpy).toHaveBeenCalledWith(
      expect.stringContaining("LATE_COUNT '2' does not match STALENESS_STATUS 'pass' (expected 0)"),
    )
    expect(recordLine(writeSpy)).toBeUndefined()
  })

  it('refuses a late status riding a zero count', async () => {
    // late is the detected arm and pairs with a positive integer -
    // the shape the step's alarm branch publishes before exit 1.
    const { main } = await loadModule()
    exitSpy.mockImplementation((code) => {
      throw new Error(`__PROCESS_EXIT_${code}__`)
    })
    expect(() =>
      main('scheduled-staleness-summary', {
        ...SUMMARY_ENV,
        STALENESS_STATUS: 'late',
        LATE_COUNT: '0',
      }),
    ).toThrow('__PROCESS_EXIT_1__')
    expect(stderrSpy).toHaveBeenCalledWith(
      expect.stringContaining("LATE_COUNT '0' does not match STALENESS_STATUS 'late' (expected a positive integer)"),
    )
  })

  it('refuses a query_error status riding a numeric count', async () => {
    // Only the fallback pair query_error/unknown reads as the absent
    // measurement; a dead query exits before any count write, so a
    // numeric count under query_error is a mixed verdict.
    const { main } = await loadModule()
    exitSpy.mockImplementation((code) => {
      throw new Error(`__PROCESS_EXIT_${code}__`)
    })
    expect(() =>
      main('scheduled-staleness-summary', {
        ...SUMMARY_ENV,
        STALENESS_STATUS: 'query_error',
        LATE_COUNT: '1',
      }),
    ).toThrow('__PROCESS_EXIT_1__')
    expect(stderrSpy).toHaveBeenCalledWith(
      expect.stringContaining("LATE_COUNT '1' does not match STALENESS_STATUS 'query_error' (expected unknown)"),
    )
  })

  it('refuses a fractional LATE_COUNT under any status (a broken capture, not a measurement)', async () => {
    const { main } = await loadModule()
    exitSpy.mockImplementation((code) => {
      throw new Error(`__PROCESS_EXIT_${code}__`)
    })
    expect(() =>
      main('scheduled-staleness-summary', {
        ...SUMMARY_ENV,
        LATE_COUNT: '1.5',
      }),
    ).toThrow('__PROCESS_EXIT_1__')
    expect(stderrSpy).toHaveBeenCalledWith(
      expect.stringContaining("LATE_COUNT '1.5' does not match STALENESS_STATUS 'pass' (expected 0)"),
    )
  })

  it('carries a bound WATCHED override into the record, and refuses a non-numeric one', async () => {
    // The workflow half will bind the count step's queried= output
    // (the workflows that actually answered, not the table's size);
    // by-hand runs fall back to the table's own length.
    const { main } = await loadModule()
    const result = main('scheduled-staleness-summary', {
      ...SUMMARY_ENV,
      WATCHED: '9',
    })
    expect(result).toBe(0)
    expect(JSON.parse(recordLine(writeSpy)).watched).toBe(9)

    exitSpy.mockImplementation((code) => {
      throw new Error(`__PROCESS_EXIT_${code}__`)
    })
    expect(() =>
      main('scheduled-staleness-summary', {
        ...SUMMARY_ENV,
        WATCHED: 'many',
      }),
    ).toThrow('__PROCESS_EXIT_1__')
    expect(stderrSpy).toHaveBeenCalledWith(
      expect.stringContaining("WATCHED 'many' is not a non-negative integer"),
    )
  })

  it('appends the step-summary table when GITHUB_STEP_SUMMARY is set', async () => {
    const { mkdtempSync, readFileSync } = await import('node:fs')
    const { tmpdir } = await import('node:os')
    const { join } = await import('node:path')
    const tmp = mkdtempSync(join(tmpdir(), 'staleness-summary-'))
    const summaryPath = join(tmp, 'step-summary.md')
    const { main } = await loadModule()
    main('scheduled-staleness-summary', {
      ...SUMMARY_ENV,
      GITHUB_STEP_SUMMARY: summaryPath,
    })
    const appended = readFileSync(summaryPath, 'utf8')
    expect(appended).toContain('## Scheduled-Set Staleness')
    expect(appended).toContain('| Staleness verdict | pass |')
    expect(appended).toContain('| Overdue workflows | 0 |')
    expect(appended).toContain('| Scheduled workflows watched | 11 |')
  })

  it('names scheduled-staleness-summary in the unknown-mode message', async () => {
    const stderrSpy = vi.spyOn(process.stderr, 'write').mockImplementation(() => true)
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => undefined)
    vi.spyOn(process.stdout, 'write').mockImplementation(() => true)
    const { main } = await loadModule()
    main('nonsense', {})
    expect(exitSpy).toHaveBeenCalledWith(1)
    const errText = stderrSpy.mock.calls.map(([chunk]) => String(chunk)).join('')
    expect(errText).toContain("unknown mode 'nonsense'")
    expect(errText).toContain('scheduled-staleness-summary')
    vi.restoreAllMocks()
  })
})
