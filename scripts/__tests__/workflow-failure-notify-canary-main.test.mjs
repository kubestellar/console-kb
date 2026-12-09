/**
 * workflow-failure-notify-canary-main.test.mjs
 *
 * Direct-import unit tests for the two canary modes of
 * scripts/workflow-failure-notify.mjs's exported `main()`:
 * `canary-run-count` and `canary-body`.
 *
 * Before this file, the canary modes were exercised only by
 * workflow-failure-notify-canary-cli.test.mjs, which spawns the CLI
 * as a child process (and by the scheduled-workflow-failure-issue
 * liveness canary on its schedule). v8/vitest coverage instrumentation
 * does not attribute code executed in a spawned subprocess back to
 * the file under test, so `scripts/workflow-failure-notify.mjs`
 * reported 54.09% statements while every line of the canary modes
 * passed CI: the measured half stopped at the `switch` case they live
 * in (issue #3398's class, the same gap the sibling
 * startup-failure-patrol-main.test.mjs and
 * workflow-failure-notify-main.test.mjs files closed for their modes).
 *
 * What that hid: the canary-run-count dead-query `process.exit(1)` is
 * the #4077 windowed-count fix's enforcement point - a dead query must
 * red the canary step, never read as a clean or stale window - and it
 * sat in the unmeasured half. The in-process assertions below pin the
 * same contracts the spawn suite pins (one `run_count=<N>` line, exit
 * 1 with no count line on a failed or malformed query, zero at exit 0,
 * the alarm body's watched file and runbook), so the coverage gate now
 * measures them.
 *
 * The spawn suite stays authoritative for what only a real spawn can
 * prove (exit codes through the OS, a stub `gh` on PATH evaluating the
 * real --jq window comparison against a 100-run page); this suite is
 * what the coverage gate measures, following the
 * workflow-failure-notify-main.test.mjs pattern: `vi.mock(
 * 'node:child_process')` for the canary's execFileSync, a captured
 * stdout, a spied process.stderr and process.exit for the failure
 * paths.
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

// main() writes the run_count line and the alarm body to the real
// process.stdout (the mode has no stdout parameter); capture it so the
// assertions do not depend on vitest's stream, the same trick
// workflow-failure-notify-main.test.mjs uses for the render modes.
function captureStdout() {
  const calls = []
  return {
    calls,
    writeSpy: vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
      calls.push(String(chunk))
      return true
    }),
    text: () => calls.join(''),
  }
}

// The failure paths under test call process.exit(1) directly. A
// returning mock makes execution continue past the exit (the sibling
// startup-failure-patrol-main.test.mjs caveat), which would reach the
// run_count line and weaken the polarity assertion this file exists
// for; throwing keeps the in-process run faithful to what the real
// process does, and the sentinel is identifiable so an unexpected
// throw cannot pass vacuously. The spawn suite
// (workflow-failure-notify-canary-cli.test.mjs) already proves the
// exit codes through the OS; this mock only shapes the in-process
// continuation.
const EXIT_SENTINEL = Symbol('process.exit(1) requested')
function throwingExitSpy() {
  return vi.spyOn(process, 'exit').mockImplementation(() => {
    throw EXIT_SENTINEL
  })
}

const BASE_ENV = {
  REPOSITORY: 'kubestellar/console-kb',
}

describe('workflow-failure-notify.mjs main() — canary-run-count', () => {
  let stdout
  let stderrSpy
  beforeEach(() => {
    execFileSyncMock.mockReset()
    stdout = captureStdout()
    stderrSpy = vi.spyOn(process.stderr, 'write').mockImplementation(() => true)
  })
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('prints one run_count line and returns 0 on a successful query', async () => {
    execFileSyncMock.mockReturnValue('100\n')
    const { main } = await loadModule()
    const code = main('canary-run-count', { ...BASE_ENV })

    expect(code).toBe(0)
    expect(stdout.text()).toBe('run_count=100\n')
  })

  it('keeps a zero-run window at exit 0 with a well-formed run_count=0 line', async () => {
    // An empty window is the alarm branch's input (the detected
    // state), not a query failure: only a dead query exits 1 (#4077's
    // polarity, asserted in-process here so the exit wiring itself is
    // measured).
    execFileSyncMock.mockReturnValue('0\n')
    const { main } = await loadModule()
    const code = main('canary-run-count', { ...BASE_ENV })

    expect(code).toBe(0)
    expect(stdout.text()).toBe('run_count=0\n')
  })

  it('queries gh with the windowed count projection scoped to the alert workflow', async () => {
    // buildCountArgv builds the full argv (gh + run list + repo +
    // workflow + limit + json + the #4077 windowed --jq projection);
    // the CLI strips argv[0] for the binary, which env.GH overrides.
    execFileSyncMock.mockReturnValue('7\n')
    const { main } = await loadModule()
    main('canary-run-count', { ...BASE_ENV, GH: '/path/to/gh', WINDOW_HOURS: '12' })

    expect(execFileSyncMock).toHaveBeenCalledTimes(1)
    const [ghBin, ghArgs] = execFileSyncMock.mock.calls[0]
    expect(ghBin).toBe('/path/to/gh')
    expect(ghArgs).toEqual([
      'run',
      'list',
      '--repo',
      'kubestellar/console-kb',
      '--workflow',
      'scheduled-workflow-failure-issue.yml',
      '--limit',
      '100',
      '--json',
      'createdAt',
      '--jq',
      expect.stringMatching(
        /^\[\.\[\] \| select\(\.createdAt >= "\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z"\)\] \| length$/,
      ),
    ])
  })

  it('bakes the WINDOW_HOURS cutoff into the projection', async () => {
    // The window comparison is load-bearing (#4077): a run older than
    // the cutoff does not count. Freeze the clock by asserting the
    // cutoff in the --jq expression sits 12h before the test's own
    // run, within a tolerance that no wall clock can break.
    execFileSyncMock.mockReturnValue('0\n')
    const before = Date.now()
    const { main } = await loadModule()
    main('canary-run-count', { ...BASE_ENV, WINDOW_HOURS: '12' })
    const after = Date.now()

    const [, ghArgs] = execFileSyncMock.mock.calls[0]
    const sinceIso = String(ghArgs[ghArgs.length - 1]).match(
      /select\(\.createdAt >= "([^"]+)"\)/,
    )[1]
    const sinceMs = Date.parse(sinceIso)
    expect(Number.isFinite(sinceMs)).toBe(true)
    const ageHoursBefore = (before - sinceMs) / 3_600_000
    const ageHoursAfter = (after - sinceMs) / 3_600_000
    expect(ageHoursBefore).toBeGreaterThanOrEqual(11.9)
    expect(ageHoursBefore).toBeLessThanOrEqual(12.1)
    expect(ageHoursAfter).toBeGreaterThanOrEqual(11.9)
    expect(ageHoursAfter).toBeLessThanOrEqual(12.1)
  })

  it('exits 1 with the structured error record and no count line when the gh query fails', async () => {
    // The dead-query enforcement point (#4077): a failed query must
    // red the canary step, never read as a clean or stale window. The
    // diagnostic is a structured log.error line naming the repository
    // and the watched workflow, and stdout carries no count line.
    const exitSpy = throwingExitSpy()
    execFileSyncMock.mockImplementation(() => {
      throw new Error('gh: Not Found')
    })
    const { main } = await loadModule()
    expect(() => main('canary-run-count', { ...BASE_ENV })).toThrow(EXIT_SENTINEL)

    expect(exitSpy).toHaveBeenCalledWith(1)
    const errText = stderrSpy.mock.calls.map(([chunk]) => String(chunk)).join('')
    expect(errText).toContain('gh run list failed')
    expect(errText).toContain('kubestellar/console-kb')
    expect(errText).toContain('scheduled-workflow-failure-issue.yml')
    expect(stdout.text()).toBe('')
  })

  it('exits 1 when gh succeeds but its stdout is not a bare count', async () => {
    // The count projection's output shape is load-bearing: a warning
    // line or an empty result from a broken projection is a query
    // error, not a zero (the lib's runCountStatus rule, enforced here
    // before the count line is ever written).
    const exitSpy = throwingExitSpy()
    execFileSyncMock.mockReturnValue('gh: warning rate limit\n')
    const { main } = await loadModule()
    expect(() => main('canary-run-count', { ...BASE_ENV })).toThrow(EXIT_SENTINEL)

    expect(exitSpy).toHaveBeenCalledWith(1)
    const errText = stderrSpy.mock.calls.map(([chunk]) => String(chunk)).join('')
    expect(errText).toContain('unexpected gh output')
    expect(stdout.text()).toBe('')
  })

  it('exits 1 on a missing REPOSITORY before any query runs', async () => {
    const exitSpy = throwingExitSpy()
    const { main } = await loadModule()
    expect(() => main('canary-run-count', {})).toThrow(EXIT_SENTINEL)

    expect(exitSpy).toHaveBeenCalledWith(1)
    const errText = stderrSpy.mock.calls.map(([chunk]) => String(chunk)).join('')
    expect(errText).toContain('missing required env var REPOSITORY')
    expect(execFileSyncMock).not.toHaveBeenCalled()
  })

  it('exits 1 on a malformed WINDOW_HOURS rather than widening or narrowing the window', async () => {
    const exitSpy = throwingExitSpy()
    const { main } = await loadModule()
    expect(() => main('canary-run-count', { ...BASE_ENV, WINDOW_HOURS: 'not-a-number' })).toThrow(
      EXIT_SENTINEL,
    )

    expect(exitSpy).toHaveBeenCalledWith(1)
    const errText = stderrSpy.mock.calls.map(([chunk]) => String(chunk)).join('')
    expect(errText).toContain("invalid WINDOW_HOURS 'not-a-number'")
    expect(execFileSyncMock).not.toHaveBeenCalled()
  })
})

describe('workflow-failure-notify.mjs main() — canary-body', () => {
  let stdout
  let stderrSpy
  beforeEach(() => {
    execFileSyncMock.mockReset()
    stdout = captureStdout()
    stderrSpy = vi.spyOn(process.stderr, 'write').mockImplementation(() => true)
  })
  afterEach(() => {
    vi.restoreAllMocks()
  })

  const BODY_ENV = {
    REPOSITORY: 'kubestellar/console-kb',
    GITHUB_SERVER_URL: 'https://github.com',
    GITHUB_RUN_ID: '47618887175',
    WINDOW_HOURS: '24',
  }

  it('renders the single-line alarm body naming the watched file and the runbook', async () => {
    const { main } = await loadModule()
    const code = main('canary-body', { ...BODY_ENV })

    expect(code).toBe(0)
    expect(stdout.text()).toContain('`scheduled-workflow-failure-issue.yml`')
    expect(stdout.text()).toContain('last 24h')
    expect(stdout.text()).toContain(
      'https://github.com/kubestellar/console-kb/actions/workflows/scheduled-workflow-failure-issue.yml',
    )
    expect(stdout.text()).toContain('runbooks/incident-response-scheduled-workflow-failure.md')
    expect(stdout.text()).toContain(
      'https://github.com/kubestellar/console-kb/actions/runs/47618887175',
    )
    // Single line: the alarm branch uses plain --body, not --body-file.
    expect(stdout.text().trim()).not.toContain('\n')
  })

  it('exits 1 on each missing required env var', async () => {
    for (const missing of ['REPOSITORY', 'GITHUB_SERVER_URL', 'GITHUB_RUN_ID']) {
      const exitSpy = throwingExitSpy()
      const stderrCalls = []
      const stderrCapture = vi
        .spyOn(process.stderr, 'write')
        .mockImplementation((chunk) => {
          stderrCalls.push(String(chunk))
          return true
        })
      const env = { ...BODY_ENV }
      delete env[missing]
      const { main } = await loadModule()
      expect(() => main('canary-body', env), `missing ${missing}`).toThrow(EXIT_SENTINEL)

      expect(exitSpy, `missing ${missing}`).toHaveBeenCalledWith(1)
      const errText = stderrCalls.join('')
      expect(errText, `missing ${missing}`).toContain(
        `missing required env var ${missing}`,
      )
      stderrCapture.mockRestore()
      exitSpy.mockRestore()
    }
  })
})
