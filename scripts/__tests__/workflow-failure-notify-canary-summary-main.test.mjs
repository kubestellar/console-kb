/**
 * workflow-failure-notify-canary-summary-main.test.mjs
 *
 * The in-process main() suite for the canary-summary mode of
 * scripts/workflow-failure-notify.mjs — the canary run's outcome
 * record (the patrol-summary shape applied one workflow short: the
 * canary is the alerting layer's own watchdog, and without the mode
 * its green runs leave nothing grep-able behind).
 *
 * In-process, not spawn-only, by requirement: the per-file statement
 * floor CLI_ENTRY_FLOORS['workflow-failure-notify.mjs'] (issue #4149)
 * ratchets on v8's measured coverage, and v8 does not attribute a
 * spawned child's execution to the file under test — a spawn-only
 * suite for a new mode measures it as uncovered and drops the file
 * below its floor (the #3398 class, 13th+ instance). The pattern is
 * workflow-failure-notify-patrol-canary-main.test.mjs's (PR #4136's
 * measurement-gap lesson): main() is imported per test via
 * vi.resetModules, and process.stdout/exit are spied so exit-1
 * assertions observe the wiring rather than the process dying.
 *
 * The contract under test (each guard exists because its failure mode
 * is a false all-clear for the alerting layer's own watchdog):
 *   1. a pass window emits the alert-canary-summary record on stdout
 *      with info level and the measured count, then returns 0;
 *   2. a stale window is the canary DETECTING its class — info level,
 *      exit 0 — because the alarm branch belongs to the workflow's
 *      issue/comment steps (the same distinction patrol-summary draws
 *      for burst);
 *   3. a query_error emits the record FIRST (level error, run_count
 *      the literal "unknown", never zero) and then exits 1, so an
 *      if: always() step still surfaces the failure through the job
 *      conclusion;
 *   4. an unexpected CANARY_STATUS value passes through to the record
 *      but still exits 1, never read as a passing window (the tap's
 *      canary-summary contract);
 *   5. each required env var fails fast with exit 1 and nothing
 *      emitted;
 *   6. a malformed WINDOW_HOURS fails fast rather than widening or
 *      narrowing the recorded window;
 *   7. a custom WINDOW_HOURS and CANARY_ACTION are carried through;
 *   8. the $GITHUB_STEP_SUMMARY table is appended when that variable
 *      is set (the shared appendStepSummaryTable helper);
 *   9. the unknown-mode message names canary-summary;
 *  10. the patrol_liveness leg (the SECOND detector window a canary
 *      run measures, the tap #978 shape) defaults to the literal
 *      "unknown" - never "success" - when PATROL_LIVENESS is unbound,
 *      carries a measured step outcome through when bound, keeps a
 *      detected patrol window at info level and exit 0 (the alarm
 *      belongs to the step that filed it), and fails fast with exit 1
 *      and nothing emitted on an out-of-vocabulary value.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

async function loadModule() {
  vi.resetModules()
  return await import('../workflow-failure-notify.mjs')
}

const SUMMARY_ENV = {
  REPOSITORY: 'kubestellar/console-kb',
  CANARY_STATUS: 'pass',
  RUN_COUNT: '100',
}

function recordLine(writeSpy) {
  return writeSpy.mock.calls
    .map(([chunk]) => String(chunk))
    .join('')
    .split('\n')
    .find((l) => l.includes('alert-canary-summary'))
}

describe('workflow-failure-notify.mjs main() — canary-summary', () => {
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

  it('emits the pass record on stdout and returns 0', async () => {
    const { main } = await loadModule()
    const result = main('canary-summary', { ...SUMMARY_ENV })
    expect(result).toBe(0)
    expect(exitSpy).not.toHaveBeenCalled()
    const line = recordLine(writeSpy)
    expect(line).toBeDefined()
    const record = JSON.parse(line)
    expect(record).toMatchObject({
      event: 'alert-canary-summary',
      level: 'info',
      status: 'pass',
      run_count: '100',
      // The patrol_liveness leg's absent-measurement default (tap
      // #978's polarity): unbound reads as the literal "unknown",
      // never "success" - an absent measurement must not read as a
      // measured-clean patrol window.
      patrol_liveness: 'unknown',
      // The scheduled_staleness leg's absent-measurement default
      // (issue #4256, the third detector window): same polarity as
      // patrol_liveness - unbound reads as the literal "unknown",
      // never "success".
      scheduled_staleness: 'unknown',
      window_hours: 24,
      action: 'unknown',
    })
  })

  it('carries a measured PATROL_LIVENESS outcome into the record', async () => {
    // The dead hand-off regression (the tap #978 class): before the
    // leg existed, PATROL_LIVENESS could be bound and the record
    // ignored it - a reader could not tell whether the patrol-
    // liveness step ran, passed, failed or was skipped.
    const { main } = await loadModule()
    const result = main('canary-summary', {
      ...SUMMARY_ENV,
      PATROL_LIVENESS: 'success',
    })
    expect(result).toBe(0)
    const record = JSON.parse(recordLine(writeSpy))
    expect(record.patrol_liveness).toBe('success')
  })

  it('keeps a detected patrol window at info level and exit 0: the alarm belongs to the step that filed it', async () => {
    // A "failure" outcome is the patrol-liveness step DETECTING its
    // class (it files its tracker and exits 1 itself); the record
    // must carry it visibly without adding its own exit-1 arm - the
    // same distinction the record's own "stale" status carries for
    // the alert window.
    const { main } = await loadModule()
    const result = main('canary-summary', {
      ...SUMMARY_ENV,
      PATROL_LIVENESS: 'failure',
    })
    expect(result).toBe(0)
    expect(exitSpy).not.toHaveBeenCalled()
    const record = JSON.parse(recordLine(writeSpy))
    expect(record.level).toBe('info')
    expect(record.patrol_liveness).toBe('failure')
  })

  it('fails fast on an out-of-vocabulary PATROL_LIVENESS value, nothing emitted', async () => {
    // A mis-bound env var must not ride the record as though it were
    // measured: the guard fires BEFORE the emission, the same
    // fail-fast contract the required-env and WINDOW_HOURS guards
    // carry (a partial record is worse than none - it reads as a run
    // that happened).
    const { main } = await loadModule()
    exitSpy.mockImplementation((code) => {
      throw new Error(`__PROCESS_EXIT_${code}__`)
    })
    expect(() =>
      main('canary-summary', { ...SUMMARY_ENV, PATROL_LIVENESS: 'pass' }),
    ).toThrow('__PROCESS_EXIT_1__')
    expect(stderrSpy).toHaveBeenCalledWith(
      expect.stringContaining("PATROL_LIVENESS 'pass' is not in the step-outcome vocabulary"),
    )
    expect(recordLine(writeSpy)).toBeUndefined()
  })

  it('emits the stale record at info level and stays exit 0: the detected state, not a canary failure', async () => {
    // The alarm branch (filing or commenting on the liveness issue)
    // belongs to the workflow's steps; the record must not pre-judge
    // a stale window as an error, the same way patrol-summary keeps
    // burst at info level.
    const { main } = await loadModule()
    const result = main('canary-summary', {
      ...SUMMARY_ENV,
      CANARY_STATUS: 'stale',
      RUN_COUNT: '0',
      CANARY_ACTION: 'issue',
    })
    expect(result).toBe(0)
    expect(exitSpy).not.toHaveBeenCalled()
    const record = JSON.parse(recordLine(writeSpy))
    expect(record).toMatchObject({
      event: 'alert-canary-summary',
      level: 'info',
      status: 'stale',
      run_count: '0',
      action: 'issue',
    })
  })

  it('emits the query_error record first and then exits 1 (run_count is the literal unknown, never zero)', async () => {
    const { main } = await loadModule()
    main('canary-summary', {
      ...SUMMARY_ENV,
      CANARY_STATUS: 'query_error',
      RUN_COUNT: 'unknown',
      CANARY_ACTION: 'skipped',
    })
    const line = recordLine(writeSpy)
    expect(line).toBeDefined()
    const record = JSON.parse(line)
    expect(record).toMatchObject({
      event: 'alert-canary-summary',
      level: 'error',
      status: 'query_error',
      run_count: 'unknown',
      action: 'skipped',
    })
    expect(exitSpy).toHaveBeenCalledWith(1)
  })

  it('exits 1 on an unexpected CANARY_STATUS value, the record still emitted', async () => {
    // The sibling contract (the tap's canary-summary): the status
    // passes through to the record as given, and anything but pass or
    // stale exits 1 after the emission - an unexpected value is
    // treated as a canary failure, never read as a passing window.
    const { main } = await loadModule()
    main('canary-summary', { ...SUMMARY_ENV, CANARY_STATUS: 'garbage' })
    const line = recordLine(writeSpy)
    expect(line).toBeDefined()
    expect(JSON.parse(line).status).toBe('garbage')
    expect(exitSpy).toHaveBeenCalledWith(1)
  })

  it('fails fast on each missing required env var, nothing emitted', async () => {
    const { main } = await loadModule()
    // The exit spy throws the sentinel so execution provably stops at
    // the guard (the spy's non-throwing default would let execution
    // continue past exit(1) into the record emission - a property of
    // process.exit in real execution the spy cannot reproduce; the
    // same sentinel pattern the patrol-canary main suite uses).
    exitSpy.mockImplementation((code) => {
      throw new Error(`__PROCESS_EXIT_${code}__`)
    })
    for (const missing of ['REPOSITORY', 'CANARY_STATUS', 'RUN_COUNT']) {
      const env = { ...SUMMARY_ENV }
      delete env[missing]
      stderrSpy.mockClear()
      writeSpy.mockClear()
      expect(() => main('canary-summary', env), `missing ${missing}`).toThrow(
        '__PROCESS_EXIT_1__',
      )
      expect(stderrSpy, `missing ${missing}`).toHaveBeenCalledWith(
        expect.stringContaining(`missing required env var ${missing}`),
      )
      // Nothing may be emitted ahead of the loud failure: a partial
      // record is worse than none (it reads as a run that happened).
      expect(recordLine(writeSpy)).toBeUndefined()
    }
  })

  it('exits 1 on a malformed WINDOW_HOURS rather than recording a bogus window', async () => {
    const { main } = await loadModule()
    main('canary-summary', { ...SUMMARY_ENV, WINDOW_HOURS: 'nope' })
    expect(exitSpy).toHaveBeenCalledWith(1)
    expect(stderrSpy).toHaveBeenCalledWith(
      expect.stringContaining("invalid WINDOW_HOURS 'nope'"),
    )
  })

  it('carries a custom WINDOW_HOURS into the record', async () => {
    const { main } = await loadModule()
    main('canary-summary', { ...SUMMARY_ENV, WINDOW_HOURS: '12' })
    const record = JSON.parse(recordLine(writeSpy))
    expect(record.window_hours).toBe(12)
  })

  it('appends the step-summary table when GITHUB_STEP_SUMMARY is set', async () => {
    const tmp = mkdtempSync(join(tmpdir(), 'canary-summary-'))
    const summaryPath = join(tmp, 'step-summary.md')
    const { main } = await loadModule()
    main('canary-summary', { ...SUMMARY_ENV, GITHUB_STEP_SUMMARY: summaryPath })
    const appended = readFileSync(summaryPath, 'utf8')
    expect(appended).toContain('## Alert Workflow Canary')
    expect(appended).toContain('| Status | pass |')
    expect(appended).toContain('| Runs in window | 100 |')
    expect(appended).toContain('| Patrol liveness | unknown |')
    expect(appended).toContain('| Window (h) | 24 |')
    expect(appended).toContain('| Action | unknown |')
  })

  it('fails fast on an out-of-vocabulary CANARY_ACTION value, nothing emitted', async () => {
    // The run-wide action leg's vocabulary guard (issue #4249's fold,
    // the #4238 PATROL_ACTION class ported to the canary record -
    // the last unguarded leg): a typo'd binding must not ride the
    // record as though it were measured. Same fail-fast contract the
    // PATROL_LIVENESS guard carries in this mode: the guard fires
    // BEFORE the emission, because a partial record reads as a run
    // that happened.
    const { main } = await loadModule()
    exitSpy.mockImplementation((code) => {
      throw new Error(`__PROCESS_EXIT_${code}__`)
    })
    expect(() =>
      main('canary-summary', { ...SUMMARY_ENV, CANARY_ACTION: 'comet' }),
    ).toThrow('__PROCESS_EXIT_1__')
    expect(stderrSpy).toHaveBeenCalledWith(
      expect.stringContaining("CANARY_ACTION 'comet' is not in the action vocabulary"),
    )
    expect(recordLine(writeSpy)).toBeUndefined()
  })

  it('refuses the invisible-filing pair: a stale status never records action none', async () => {
    // The status/action coherence keyed on the workflow's own step
    // gating: a stale window's alarm branch always reached its write
    // (the write precedes the gh call it precedes), so stale+none
    // can only be a crossed binding - a canary that measured a dead
    // alert and did nothing about it, reading as an idle run in the
    // one grep-able line.
    const { main } = await loadModule()
    exitSpy.mockImplementation((code) => {
      throw new Error(`__PROCESS_EXIT_${code}__`)
    })
    expect(() =>
      main('canary-summary', {
        ...SUMMARY_ENV,
        CANARY_STATUS: 'stale',
        RUN_COUNT: '0',
        CANARY_ACTION: 'none',
      }),
    ).toThrow('__PROCESS_EXIT_1__')
    expect(stderrSpy).toHaveBeenCalledWith(
      expect.stringContaining("CANARY_ACTION 'none' does not cohere with CANARY_STATUS 'stale'"),
    )
    expect(recordLine(writeSpy)).toBeUndefined()
  })

  it('refuses a filing action on a pass status when the patrol window did not detect', async () => {
    // A filing on a pass status is coherent ONLY as the patrol
    // window's alarm (patrol_liveness failure); with any other
    // patrol_liveness it is a crossed binding.
    const { main } = await loadModule()
    exitSpy.mockImplementation((code) => {
      throw new Error(`__PROCESS_EXIT_${code}__`)
    })
    expect(() =>
      main('canary-summary', {
        ...SUMMARY_ENV,
        CANARY_ACTION: 'comment',
        PATROL_LIVENESS: 'success',
      }),
    ).toThrow('__PROCESS_EXIT_1__')
    expect(stderrSpy).toHaveBeenCalledWith(
      expect.stringContaining("CANARY_ACTION 'comment' does not cohere with CANARY_STATUS 'pass'"),
    )
  })

  it('accepts a filing action on a pass status when the patrol window detected (the second window\'s alarm)', async () => {
    // The one reachable writer of a filing action on a pass-status
    // run: the patrol-liveness step's alarm, read through the record
    // as patrol_liveness failure. The record emits at info level and
    // exit 0 - the alarm belongs to the step that filed it.
    const { main } = await loadModule()
    const result = main('canary-summary', {
      ...SUMMARY_ENV,
      CANARY_ACTION: 'comment',
      PATROL_LIVENESS: 'failure',
    })
    expect(result).toBe(0)
    expect(exitSpy).not.toHaveBeenCalled()
    const record = JSON.parse(recordLine(writeSpy))
    expect(record).toMatchObject({
      status: 'pass',
      action: 'comment',
      patrol_liveness: 'failure',
      level: 'info',
    })
  })

  it('accepts a filing action on a pass status when the scheduled-staleness window detected (the third window\'s alarm)', async () => {
    // The NEW reachable writer (issue #4256): the scheduled-staleness
    // step's alarm, read through the record as scheduled_staleness
    // failure. The record emits at info level and exit 0 - the alarm
    // belongs to the step that filed it.
    const { main } = await loadModule()
    const result = main('canary-summary', {
      ...SUMMARY_ENV,
      CANARY_ACTION: 'comment',
      PATROL_LIVENESS: 'success',
      SCHEDULED_STALENESS: 'failure',
    })
    expect(result).toBe(0)
    expect(exitSpy).not.toHaveBeenCalled()
    const record = JSON.parse(recordLine(writeSpy))
    expect(record).toMatchObject({
      status: 'pass',
      action: 'comment',
      patrol_liveness: 'success',
      scheduled_staleness: 'failure',
      level: 'info',
    })
  })

  it('accepts a filing action on a pass status when BOTH windows detected', async () => {
    // Both the patrol-liveness step and the scheduled-staleness step
    // filed; either one makes the filing coherent.
    const { main } = await loadModule()
    const result = main('canary-summary', {
      ...SUMMARY_ENV,
      CANARY_ACTION: 'comment',
      PATROL_LIVENESS: 'failure',
      SCHEDULED_STALENESS: 'failure',
    })
    expect(result).toBe(0)
    expect(exitSpy).not.toHaveBeenCalled()
    const record = JSON.parse(recordLine(writeSpy))
    expect(record).toMatchObject({
      status: 'pass',
      action: 'comment',
      patrol_liveness: 'failure',
      scheduled_staleness: 'failure',
      level: 'info',
    })
  })

  it('refuses a filing action on a pass status when NEITHER window detected', async () => {
    // A filing on a pass status is coherent ONLY as one of the two
    // windows' alarms; with both patrol_liveness and
    // scheduled_staleness not failure, it is a crossed binding.
    const { main } = await loadModule()
    exitSpy.mockImplementation((code) => {
      throw new Error(`__PROCESS_EXIT_${code}__`)
    })
    expect(() =>
      main('canary-summary', {
        ...SUMMARY_ENV,
        CANARY_ACTION: 'comment',
        PATROL_LIVENESS: 'success',
        SCHEDULED_STALENESS: 'success',
      }),
    ).toThrow('__PROCESS_EXIT_1__')
    expect(stderrSpy).toHaveBeenCalledWith(
      expect.stringContaining("CANARY_ACTION 'comment' does not cohere with CANARY_STATUS 'pass'"),
    )
    expect(stderrSpy).toHaveBeenCalledWith(
      expect.stringContaining("scheduled_staleness 'success'"),
    )
  })

  it('accepts the pass-arm none write the workflow half will land (vocabulary ships ahead of the write)', async () => {
    // Until the workflow half lands its pass-arm canary_action=none
    // write (specced in the fold comment on the tracker), every
    // green run reads the honest unknown; the day it lands, this is
    // the record it produces - and the guard already accepts it, the
    // tap #1029 sequence's rule.
    const { main } = await loadModule()
    const result = main('canary-summary', {
      ...SUMMARY_ENV,
      CANARY_ACTION: 'none',
      PATROL_LIVENESS: 'success',
    })
    expect(result).toBe(0)
    const record = JSON.parse(recordLine(writeSpy))
    expect(record.action).toBe('none')
  })
})

describe('workflow-failure-notify.mjs unknown-mode list — canary-summary', () => {
  it('names canary-summary in the unknown-mode message', async () => {
    const stderrSpy = vi.spyOn(process.stderr, 'write').mockImplementation(() => true)
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => undefined)
    vi.spyOn(process.stdout, 'write').mockImplementation(() => true)
    const { main } = await loadModule()
    main('nonsense', {})
    expect(exitSpy).toHaveBeenCalledWith(1)
    const errText = stderrSpy.mock.calls.map(([chunk]) => String(chunk)).join('')
    expect(errText).toContain("unknown mode 'nonsense'")
    expect(errText).toContain('canary-summary')
    vi.restoreAllMocks()
  })
})
