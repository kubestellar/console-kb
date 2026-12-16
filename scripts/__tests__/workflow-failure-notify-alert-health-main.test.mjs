/**
 * workflow-failure-notify-alert-health-main.test.mjs
 *
 * The in-process main() suite for the two alert-health modes of
 * scripts/workflow-failure-notify.mjs — `alert-canary-failure-count`
 * and `alert-canary-failure-body`, the script half of issue #4268
 * (the alert workflow's own job-level failure mode had no detector:
 * the liveness count is conclusions-free, so an alert stuck failing
 * reads run_count=100 and the canary's own record prints
 * status: pass while every protection it verifies is offline).
 *
 * In-process, not spawn-only, by requirement: v8 does not attribute a
 * spawned child's execution to the file under test (the #3398 class
 * this repository has closed repeatedly), so the per-file
 * CLI_ENTRY_FLOORS gate on workflow-failure-notify.mjs measures this
 * suite's driving of the new case block or the file drops below its
 * floor.
 *
 * Follows the workflow-failure-notify-patrol-canary-main.test.mjs
 * pattern exactly: vi.mock('node:child_process') replaces
 * execFileSync, main() is imported in-process per test via
 * vi.resetModules, and process.stdout/stderr/exit are spied so
 * exit-1 assertions observe the wiring rather than the process
 * actually dying. A spawn-based CLI contract is not duplicated here;
 * this suite is the measurement half.
 *
 * The contract under test (each guard exists because its failure mode
 * is a false all-clear for the alert fleet's only watchdog):
 *   1. the query scopes to the alert workflow's runs, reads
 *      createdAt AND conclusion, keeps the 100-run ceiling, and bakes
 *      the window boundary into the projection server-side;
 *   2. a healthy window (0 failures over any total) prints both
 *      lines and exits 0 - the alarm branch belongs to the caller;
 *   3. a detected window (failures > 0) STILL exits 0: the count is
 *      the detected state, not a query failure;
 *   4. an empty window (total 0) exits 0 here: zero runs at all is
 *      the LIVENESS step's alarm, and double-filing it with health
 *      wording would confuse the triage;
 *   5. a dead or unparsable query exits 1 with a structured error
 *      record and NO count lines (a dead query must never read as a
 *      healthy window);
 *   6. a missing REPOSITORY fails fast;
 *   7. a malformed WINDOW_HOURS fails fast rather than widening or
 *      narrowing the window;
 *   8. the body mode renders the running-but-not-filing alarm naming
 *      the counts, and fails fast on each missing required env var.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const execFileSyncMock = vi.fn()

vi.mock('node:child_process', () => ({
  execFileSync: (...args) => execFileSyncMock(...args),
}))

async function loadModule() {
  vi.resetModules()
  return await import('../workflow-failure-notify.mjs')
}

const COUNT_ENV = {
  REPOSITORY: 'kubestellar/console-kb',
}

const BODY_ENV = {
  REPOSITORY: 'kubestellar/console-kb',
  GITHUB_SERVER_URL: 'https://github.com',
  GITHUB_RUN_ID: '49482248959',
  FAILURE_COUNT: '2',
  TOTAL_RUNS: '100',
}

describe('workflow-failure-notify.mjs main() — alert-canary-failure-count', () => {
  let writeSpy
  let stderrSpy
  let exitSpy
  beforeEach(() => {
    writeSpy = vi.spyOn(process.stdout, 'write').mockImplementation(() => true)
    stderrSpy = vi.spyOn(process.stderr, 'write').mockImplementation(() => true)
    exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => undefined)
    execFileSyncMock.mockReset()
  })
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('prints the failure_count and total lines and returns 0 on a healthy window', async () => {
    execFileSyncMock.mockReturnValue('0/100\n')
    const { main } = await loadModule()
    const result = main('alert-canary-failure-count', { ...COUNT_ENV })
    expect(result).toBe(0)
    const output = writeSpy.mock.calls.map(([chunk]) => chunk).join('')
    expect(output).toBe('failure_count=0\ntotal=100\n')
    expect(exitSpy).not.toHaveBeenCalled()
  })

  it('keeps a DETECTED window (failures > 0) at exit 0: the alarm branch belongs to the caller', async () => {
    // The polarity rule every count mode in this file carries: a
    // non-zero count is the detected state, not a query failure -
    // the step that consumes this output owns the filing and the
    // exit 1.
    execFileSyncMock.mockReturnValue('3/100\n')
    const { main } = await loadModule()
    const result = main('alert-canary-failure-count', { ...COUNT_ENV })
    expect(result).toBe(0)
    const output = writeSpy.mock.calls.map(([chunk]) => chunk).join('')
    expect(output).toBe('failure_count=3\ntotal=100\n')
    expect(exitSpy).not.toHaveBeenCalled()
  })

  it('keeps an EMPTY window (total 0) at exit 0: zero runs at all is the liveness step\'s alarm', async () => {
    // The polarity split with canary-run-count: an empty window means
    // the trigger is dead, which the existing Check-alert-ran step
    // alarms on. This mode files nothing for it - double-filing that
    // tracker with health wording would confuse the triage.
    execFileSyncMock.mockReturnValue('0/0\n')
    const { main } = await loadModule()
    const result = main('alert-canary-failure-count', { ...COUNT_ENV })
    expect(result).toBe(0)
    const output = writeSpy.mock.calls.map(([chunk]) => chunk).join('')
    expect(output).toBe('failure_count=0\ntotal=0\n')
  })

  it('scopes the gh query to the alert workflow, reading both createdAt and conclusion with the window baked in', async () => {
    // The enforcement point of the #4268 shape: the query must read
    // the alert workflow's own runs, consume BOTH fields the
    // projection needs, keep the 100-run ceiling the liveness query
    // carries, and state the window server-side. The mock replaces
    // the gh binary entirely, so the argv shape itself is what is
    // pinned here, in-process.
    execFileSyncMock.mockReturnValue('0/5\n')
    const { main } = await loadModule()
    main('alert-canary-failure-count', { ...COUNT_ENV })
    expect(execFileSyncMock).toHaveBeenCalledTimes(1)
    const [bin, args] = execFileSyncMock.mock.calls[0]
    expect(bin).toBe('gh')
    expect(args).toEqual(
      expect.arrayContaining([
        'run',
        'list',
        '--repo',
        'kubestellar/console-kb',
        '--workflow',
        'scheduled-workflow-failure-issue.yml',
        '--limit',
        '100',
        '--json',
        'createdAt,conclusion',
      ]),
    )
    // The projection carries the window boundary (the #4077 rule) and
    // both conclusion words (a startup_failure keeps the liveness
    // count alive - the exact combination this mode exists for).
    const jq = args[args.length - 1]
    expect(jq).toMatch(/createdAt >= "\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z"/)
    expect(jq).toContain('.conclusion == "failure"')
    expect(jq).toContain('.conclusion == "startup_failure"')
  })

  it('exits 1 with the structured gh failure record and no count lines when the query fails', async () => {
    // The polarity rule: a dead query must red the canary step, never
    // read as a healthy or a failing window. The exit-1 call is the
    // enforcement; the structured log.error record lands on stderr
    // first. The exit spy throws the sentinel so execution provably
    // stops at the exit: no count line can follow it (the spy's
    // non-throwing default would let execution continue past the
    // exit into the pair.split, a property of process.exit in real
    // execution the spy cannot reproduce - the patrol-canary
    // suite's sentinel convention).
    exitSpy.mockImplementation((code) => {
      throw new Error(`__PROCESS_EXIT_${code}__`)
    })
    execFileSyncMock.mockImplementation(() => {
      throw new Error('gh: connection refused')
    })
    const { main } = await loadModule()
    expect(() => main('alert-canary-failure-count', { ...COUNT_ENV })).toThrow(
      '__PROCESS_EXIT_1__',
    )
    const output = writeSpy.mock.calls.map(([chunk]) => chunk).join('')
    expect(output).not.toContain('failure_count=')
    expect(output).not.toContain('total=')
    const stderrOutput = stderrSpy.mock.calls.map(([chunk]) => chunk).join('')
    expect(stderrOutput).toContain('gh run list failed')
    expect(stderrOutput).toContain('"level":"error"')
    expect(stderrOutput).toContain('"repository":"kubestellar/console-kb"')
  })

  it('exits 1 on non-numeric gh output rather than printing a bogus count', async () => {
    // A garbled projection (a rate-limit banner, an auth warning) must
    // not be printed as counts: the regex gate treats anything
    // outside <digits>/<digits> as a failed query, the same polarity
    // as a dead one. The sentinel exit spy keeps execution at the
    // exit, so no bogus count can be written after it.
    exitSpy.mockImplementation((code) => {
      throw new Error(`__PROCESS_EXIT_${code}__`)
    })
    execFileSyncMock.mockReturnValue('gh: warning rate limit\n')
    const { main } = await loadModule()
    expect(() => main('alert-canary-failure-count', { ...COUNT_ENV })).toThrow(
      '__PROCESS_EXIT_1__',
    )
    const output = writeSpy.mock.calls.map(([chunk]) => chunk).join('')
    expect(output).not.toContain('failure_count=')
    const stderrOutput = stderrSpy.mock.calls.map(([chunk]) => chunk).join('')
    expect(stderrOutput).toContain('unexpected gh output')
  })

  it('exits 1 when REPOSITORY is missing', async () => {
    exitSpy.mockImplementation((code) => {
      throw new Error(`__PROCESS_EXIT_${code}__`)
    })
    const { main } = await loadModule()
    expect(() => main('alert-canary-failure-count', {})).toThrow('__PROCESS_EXIT_1__')
    expect(stderrSpy).toHaveBeenCalledWith(
      expect.stringContaining('missing required env var REPOSITORY'),
    )
  })

  it('exits 1 on a malformed WINDOW_HOURS rather than widening or narrowing the window', async () => {
    // The same contract canary-run-count carries: a NaN window read as
    // "everything" would always pass; read as "nothing", always alarm.
    // The exit spy throws the sentinel so execution cannot flow past
    // the guard into windowCutoffIso(NaN).
    exitSpy.mockImplementation((code) => {
      throw new Error(`__PROCESS_EXIT_${code}__`)
    })
    const { main } = await loadModule()
    expect(() =>
      main('alert-canary-failure-count', {
        ...COUNT_ENV,
        WINDOW_HOURS: 'not-a-number',
      }),
    ).toThrow('__PROCESS_EXIT_1__')
    expect(stderrSpy).toHaveBeenCalledWith(
      expect.stringContaining("invalid WINDOW_HOURS 'not-a-number'"),
    )
    expect(execFileSyncMock).not.toHaveBeenCalled()
  })

  it('honors the GH override for the binary name', async () => {
    execFileSyncMock.mockReturnValue('0/2\n')
    const { main } = await loadModule()
    main('alert-canary-failure-count', { ...COUNT_ENV, GH: '/opt/pinned/gh' })
    expect(execFileSyncMock.mock.calls[0][0]).toBe('/opt/pinned/gh')
  })

  it('accepts the two new mode names in the unknown-mode error string', async () => {
    // The lockstep site the patrol-mode-registry drift shape guards:
    // a mode dispatchable but missing from the error string
    // misdocuments the CLI's contract. The two new modes must be
    // listed.
    const { main } = await loadModule()
    main('no-such-mode', {})
    const stderrOutput = stderrSpy.mock.calls.map(([chunk]) => chunk).join('')
    expect(stderrOutput).toContain('alert-canary-failure-count')
    expect(stderrOutput).toContain('alert-canary-failure-body')
  })
})

describe('workflow-failure-notify.mjs main() — alert-canary-failure-body', () => {
  let writeSpy
  let stderrSpy
  let exitSpy
  beforeEach(() => {
    writeSpy = vi.spyOn(process.stdout, 'write').mockImplementation(() => true)
    stderrSpy = vi.spyOn(process.stderr, 'write').mockImplementation(() => true)
    // The sentinel shape: every fail-fast exit in this mode's case
    // block precedes any stdout write, and the sentinel proves
    // execution stopped there.
    exitSpy = vi.spyOn(process, 'exit').mockImplementation((code) => {
      throw new Error(`__PROCESS_EXIT_${code}__`)
    })
  })
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('renders the running-but-not-filing alarm naming the counts, the workflow file and the canary run', async () => {
    const { main } = await loadModule()
    const result = main('alert-canary-failure-body', { ...BODY_ENV, WINDOW_HOURS: '24' })
    expect(result).toBe(0)
    const output = writeSpy.mock.calls.map(([chunk]) => chunk).join('')
    expect(output).toContain("2 of the alert workflow's last 100 run(s)")
    expect(output).toContain('last 24h')
    expect(output).toContain('running but NOT filing')
    expect(output).toContain('scheduled-workflow-failure-issue.yml')
    expect(output).toContain('https://github.com/kubestellar/console-kb/actions/runs/49482248959')
    expect(output).toContain('runbooks/incident-response-scheduled-workflow-failure.md')
  })

  it('fails fast on each missing required env var', async () => {
    const { main } = await loadModule()
    for (const key of ['REPOSITORY', 'GITHUB_SERVER_URL', 'GITHUB_RUN_ID', 'FAILURE_COUNT', 'TOTAL_RUNS']) {
      const env = { ...BODY_ENV }
      delete env[key]
      expect(() => main('alert-canary-failure-body', env), `missing ${key}`).toThrow(
        '__PROCESS_EXIT_1__',
      )
    }
  })
})
