/**
 * startup-failure-patrol-main.test.mjs
 *
 * Direct-import unit tests for `main()` in
 * scripts/startup-failure-patrol.mjs — the CLI half of the runbook's
 * spec 1 (runbooks/incident-response-scheduled-workflow-failure.md
 * "Prevention", origin issue #3980).
 *
 * Before this file, the CLI half was exercised only by
 * startup-failure-patrol.test.mjs, which spawns it as a child process
 * (`execFileSync(process.execPath, [CLI, ...args])`). v8/vitest
 * coverage instrumentation does not attribute code executed in a
 * spawned subprocess back to the file under test, so
 * scripts/startup-failure-patrol.mjs reported 0% coverage despite
 * those 79 passing tests (issue #3398's class; the patrol is the only
 * viable detector for the correlated pull_request_target
 * startup_failure burst class, and the unmeasured lines are its
 * exit-polarity wiring: the dead-query exit, the env validation, the
 * pagination walk with its MAX_PAGES cap, and the patrol-summary
 * if: always() exit contract).
 *
 * This file calls the exported `main(mode, env, stdout)` in-process,
 * following the sibling workflow-failure-notify-main.test.mjs
 * pattern: `vi.mock('node:child_process')` for fetchPage's
 * execFileSync, `vi.spyOn(process, 'exit')` for the failure paths,
 * and a captured stdout object for main's third parameter. The
 * existing spawn suite stays authoritative for what only a real
 * spawn can prove (argv shape, the 1 MiB buffer bound, exit codes
 * through the OS); this suite is what the coverage gate measures.
 *
 * stdin is read at fd 0 (`readFileSync(0, 'utf8')` in stdinText) and
 * is NOT injectable through main's parameters, so patrol-body's
 * piped-input path stays with the spawn suite; here the mocked
 * node:fs readFileSync covers the empty-stdin branch, and the
 * renderer output is asserted through clean-window-body (no stdin)
 * and list-runs/patrol-summary.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const execFileSyncMock = vi.fn()

vi.mock('node:child_process', () => ({
  execFileSync: (...args) => execFileSyncMock(...args),
}))

const readFileSyncMock = vi.fn()

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal()
  return {
    ...actual,
    // stdinText's readFileSync(0, 'utf8') throws EBADF in-process (no
    // piped stdin under vitest), which is exactly the branch it
    // guards; return '' so the mock records the call and the body
    // renderers see the empty-window shape. appendFileSync stays real
    // — appendStepSummaryTable no-ops unless GITHUB_STEP_SUMMARY is
    // set, and these tests never set it.
    readFileSync: (...args) => readFileSyncMock(...args),
  }
})

async function loadModule() {
  vi.resetModules()
  return await import('../startup-failure-patrol.mjs')
}

// main(mode, env, stdout) writes TSV/bodies to the injected stdout
// object; logger summary() lines also land there via process.stdout.
// The captured object records everything in order.
function capturedStdout() {
  const chunks = []
  return {
    chunks,
    stdout: { write: (s) => { chunks.push(String(s)); return true } },
    text: () => chunks.join(''),
  }
}

// A projected page the CLI's gh call returns (the RUNS_JQ shape: a
// `# page_runs <n>` marker line followed by one TSV line per
// pull_request_target run). Runs at 2026-12-06T06:00:00Z are inside
// the 26h window ending 2026-12-06T12:00:00Z (NOW in these tests).
const IN_WINDOW_RUN = '47110000001\tPR Verifier\t2026-12-06T06:00:00Z\thive/adopt-x'
const OUT_OF_WINDOW_RUN = '47100000002\tPR Verifier\t2026-12-01T06:00:00Z\thive/old'

function fullPage(runs) {
  return `# page_runs 100\n${runs.join('\n')}\n`
}

function partialPage(runs) {
  return `# page_runs ${runs.length}\n${runs.join('\n')}\n`
}

const BASE_ENV = {
  REPOSITORY: 'kubestellar/console-kb',
  GH: 'gh',
  LOOKBACK_HOURS: '26',
  NOW: '2026-12-06T12:00:00Z',
}

describe('startup-failure-patrol.mjs main() — list-runs', () => {
  let stderrSpy
  beforeEach(() => {
    execFileSyncMock.mockReset()
    readFileSyncMock.mockReset()
    readFileSyncMock.mockReturnValue('')
    stderrSpy = vi.spyOn(process.stderr, 'write').mockImplementation(() => true)
  })
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('aggregates pages, strips markers, and writes only the in-window run lines to stdout', async () => {
    // Two full pages then a partial third: the walk continues past
    // full pages (hasMorePages compares the RAW page count, including
    // out-of-window runs, against PER_PAGE) and stops on the partial
    // one — the tap #846 lesson, asserted here through main() itself.
    execFileSyncMock
      .mockReturnValueOnce(fullPage([IN_WINDOW_RUN, OUT_OF_WINDOW_RUN]))
      .mockReturnValueOnce(fullPage([]))
      .mockReturnValueOnce(partialPage([IN_WINDOW_RUN]))
    const cap = capturedStdout()
    const { main } = await loadModule()
    const code = main('list-runs', { ...BASE_ENV }, cap.stdout)

    expect(code).toBe(0)
    expect(execFileSyncMock).toHaveBeenCalledTimes(3)
    // Page 2 is requested with &page=2 (buildRunsUrl's page param).
    const secondCallArgs = execFileSyncMock.mock.calls[1]
    expect(String(secondCallArgs[1][1])).toContain('&page=2')
    // Markers never survive into the list-runs contract; the
    // out-of-window run is filtered client-side (clock-skew defense).
    expect(cap.text()).toBe(`${IN_WINDOW_RUN}\n${IN_WINDOW_RUN}\n`)
    expect(cap.text()).not.toContain('# page_runs')
  })

  it('writes nothing (exit 0) for a clean window', async () => {
    execFileSyncMock.mockReturnValueOnce(partialPage([OUT_OF_WINDOW_RUN]))
    const cap = capturedStdout()
    const { main } = await loadModule()
    const code = main('list-runs', { ...BASE_ENV }, cap.stdout)

    // An empty window is a clean window, not a failure.
    expect(code).toBe(0)
    expect(cap.text()).toBe('')
    expect(execFileSyncMock).toHaveBeenCalledTimes(1)
  })

  it('passes the windowed query to gh with the --jq projection and the raised maxBuffer', async () => {
    execFileSyncMock.mockReturnValueOnce(partialPage([IN_WINDOW_RUN]))
    const cap = capturedStdout()
    const { main } = await loadModule()
    main('list-runs', { ...BASE_ENV }, cap.stdout)

    expect(execFileSyncMock).toHaveBeenCalledTimes(1)
    const [ghBin, argv, options] = execFileSyncMock.mock.calls[0]
    expect(ghBin).toBe('gh')
    // The URL carries the status filter, the 26h window (NOW minus
    // LOOKBACK_HOURS) and the per-page bound; the --jq projection
    // rides in the same call (#4049).
    expect(argv[0]).toBe('api')
    expect(argv[1]).toBe(
      'repos/kubestellar/console-kb/actions/runs?status=startup_failure&created=2026-12-05T10:00:00Z..*&per_page=100',
    )
    expect(argv[2]).toBe('--jq')
    expect(String(argv[3])).toContain('page_runs')
    // 16 MiB, not execFileSync's 1 MiB default (the #4049 burst-day
    // ENOBUFS): the bound must survive any refactor of the call.
    expect(options.maxBuffer).toBe(16 * 1024 * 1024)
    expect(options.stdio).toEqual(['ignore', 'pipe', 'ignore'])
  })

  it('exits 1 on a dead query (a dead patrol must never report a false all-clear)', async () => {
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => undefined)
    execFileSyncMock.mockImplementation(() => {
      throw new Error('gh: Not Found')
    })
    const cap = capturedStdout()
    const { main } = await loadModule()
    main('list-runs', { ...BASE_ENV }, cap.stdout)

    expect(exitSpy).toHaveBeenCalledWith(1)
    // The structured error record names the repository and the page.
    const errText = stderrSpy.mock.calls.map(([chunk]) => String(chunk)).join('')
    expect(errText).toContain('gh api failed')
    expect(errText).toContain('kubestellar/console-kb')
    expect(cap.text()).toBe('')
  })

  it('stops the walk at MAX_PAGES full pages instead of looping forever', async () => {
    // Every page is full: the loop condition (page <= MAX_PAGES) is
    // the only backstop, so the walk must end after exactly 10
    // fetches with exit 0 — a scheduled job cannot spin on a
    // pathological listing (tap #846). The burst-tracker audit's loud
    // page-cap refusal is NOT this mode's contract; here the walk
    // audits what it read and returns.
    execFileSyncMock.mockReturnValue(fullPage([IN_WINDOW_RUN]))
    const cap = capturedStdout()
    const { main } = await loadModule()
    const code = main('list-runs', { ...BASE_ENV }, cap.stdout)

    expect(code).toBe(0)
    // MAX_PAGES is 10: exactly 10 fetches, no eleventh.
    expect(execFileSyncMock).toHaveBeenCalledTimes(10)
    // Ten in-window runs survive to stdout (the walk read them all).
    expect(cap.text()).toBe(`${IN_WINDOW_RUN}\n`.repeat(10))
  })

  it('exits 1 on a missing REPOSITORY', async () => {
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => undefined)
    const { main } = await loadModule()
    main('list-runs', { ...BASE_ENV, REPOSITORY: undefined }, capturedStdout().stdout)

    // The mocked process.exit returns undefined so execution would
    // continue past requireEnv; what matters in-process is that the
    // exit(1) was requested and the diagnostic printed (the spawn
    // suite already proves the real process never continues).
    expect(exitSpy).toHaveBeenCalledWith(1)
    const errText = stderrSpy.mock.calls.map(([chunk]) => String(chunk)).join('')
    expect(errText).toContain('missing required env var REPOSITORY')
  })

  it('defaults the window to 26h and the clock to the real now when neither is set', async () => {
    // lookbackHours/envNow default branches on the list-runs path:
    // the workflow sets only REPOSITORY; the query must still carry
    // the documented default window (a cutoff 26h before the real
    // clock), not crash or widen to everything.
    execFileSyncMock.mockReturnValueOnce(partialPage([]))
    const cap = capturedStdout()
    const { main } = await loadModule()
    const code = main('list-runs', { REPOSITORY: 'kubestellar/console-kb' }, cap.stdout)

    expect(code).toBe(0)
    expect(cap.text()).toBe('')
    const [, argv] = execFileSyncMock.mock.calls[0]
    // The window is `created=<cutoff>..*`: strip the range suffix
    // before parsing. The cutoff is 26h before the real now; assert
    // the window length, not the wall clock itself.
    const created = String(argv[1]).match(/created=([^&]*)&/)[1].replace(/\.\.\*$/, '')
    const cutoffMs = Date.parse(created)
    expect(Number.isFinite(cutoffMs)).toBe(true)
    const ageHours = (Date.now() - cutoffMs) / 3600_000
    expect(ageHours).toBeGreaterThan(25.9)
    expect(ageHours).toBeLessThan(26.1)
  })

  it('exits 1 on a malformed LOOKBACK_HOURS and NOW before any query runs', async () => {
    // The mocked process.exit returns undefined, so after the exit(1)
    // request lookbackHours/envNow return undefined and main would
    // continue into lookbackCutoff — where the real process has
    // already terminated. Assert the exit request plus the exact
    // diagnostic for each malformed value, and that no gh query was
    // made before it.
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => undefined)
    const { main } = await loadModule()
    // The mocked exit returns undefined, so the continuation into
    // lookbackCutoff throws RangeError on the NaN window; catch it —
    // the real process terminated at the exit(1) request before it.
    expect(() =>
      main('list-runs', { ...BASE_ENV, LOOKBACK_HOURS: 'NaN' }, capturedStdout().stdout),
    ).toThrow(RangeError)
    let errText = stderrSpy.mock.calls.map(([chunk]) => String(chunk)).join('')
    expect(exitSpy).toHaveBeenCalledWith(1)
    expect(errText).toContain("invalid LOOKBACK_HOURS 'NaN'")
    expect(execFileSyncMock).not.toHaveBeenCalled()

    exitSpy.mockClear()
    stderrSpy.mockClear()
    expect(() =>
      main('list-runs', { ...BASE_ENV, NOW: 'not-a-date' }, capturedStdout().stdout),
    ).toThrow(RangeError)
    errText = stderrSpy.mock.calls.map(([chunk]) => String(chunk)).join('')
    expect(exitSpy).toHaveBeenCalledWith(1)
    expect(errText).toContain("invalid NOW 'not-a-date'")
    expect(execFileSyncMock).not.toHaveBeenCalled()
  })
})

describe('startup-failure-patrol.mjs main() — clean-window-body', () => {
  let stderrSpy
  beforeEach(() => {
    execFileSyncMock.mockReset()
    readFileSyncMock.mockReset()
    readFileSyncMock.mockReturnValue('')
    stderrSpy = vi.spyOn(process.stderr, 'write').mockImplementation(() => true)
  })
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('renders the all-clear body a clean window posts on the open tracker', async () => {
    const cap = capturedStdout()
    const { main } = await loadModule()
    const code = main(
      'clean-window-body',
      { ...BASE_ENV, PATROL_RUN_URL: 'https://github.com/kubestellar/console-kb/actions/runs/123' },
      cap.stdout,
    )

    expect(code).toBe(0)
    const body = cap.text()
    // The heading the close-audit's classifyClose matches
    // (lib/burst-tracker-close-audit.mjs): a drift here breaks the
    // tracker's close condition in both directions.
    expect(body).toContain('## Clean window: pull_request_target startup_failure burst')
    expect(body).toContain('`kubestellar/console-kb`')
    expect(body).toContain('**zero**')
    expect(body).toContain('26 hours')
    expect(body).toContain('https://github.com/kubestellar/console-kb/actions/runs/123')
  })

  it('exits 1 on a missing REPOSITORY', async () => {
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => undefined)
    const { main } = await loadModule()
    main('clean-window-body', { ...BASE_ENV, REPOSITORY: undefined }, capturedStdout().stdout)

    expect(exitSpy).toHaveBeenCalledWith(1)
    const errText = stderrSpy.mock.calls.map(([chunk]) => String(chunk)).join('')
    expect(errText).toContain('missing required env var REPOSITORY')
  })

  it('defaults the lookback to 26h and the clock to the real now when neither is set', async () => {
    // lookbackHours/envNow default branches: a workflow that sets
    // only REPOSITORY still gets the documented default window and a
    // timestamp line from the real clock (not a crash or an empty
    // line).
    const cap = capturedStdout()
    const { main } = await loadModule()
    const code = main(
      'clean-window-body',
      { REPOSITORY: 'kubestellar/console-kb' },
      cap.stdout,
    )

    expect(code).toBe(0)
    const body = cap.text()
    expect(body).toContain('## Clean window: pull_request_target startup_failure burst')
    expect(body).toContain('26 hours')
    // The "Clean window reported" row carries a non-empty timestamp.
    expect(body).toMatch(/\| \*\*Clean window reported\*\* \| .+ \|/)
  })
})

describe('startup-failure-patrol.mjs main() — patrol-body', () => {
  let stderrSpy
  beforeEach(() => {
    execFileSyncMock.mockReset()
    readFileSyncMock.mockReset()
    // stdinText reads fd 0; under vitest there is no piped stdin, and
    // the mocked readFileSync returns '' (the empty-window branch of
    // the real readFileSync(0) try/catch). The piped-input path is
    // covered by the spawn suite, which can pipe.
    readFileSyncMock.mockReturnValue('')
    stderrSpy = vi.spyOn(process.stderr, 'write').mockImplementation(() => true)
  })
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('renders the burst body from the piped TSV (empty stdin: zero-run shape)', async () => {
    const cap = capturedStdout()
    const { main } = await loadModule()
    const code = main('patrol-body', { ...BASE_ENV }, cap.stdout)

    expect(code).toBe(0)
    const body = cap.text()
    expect(body).toContain('## pull_request_target startup_failure burst')
    expect(body).toContain('`kubestellar/console-kb`')
    // Empty stdin: no run table rows, only the header and the
    // runbook pointer.
    expect(body).not.toContain('run(s) across')
    expect(readFileSyncMock).toHaveBeenCalledWith(0, 'utf8')
  })

  it('exits 1 on a missing REPOSITORY', async () => {
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => undefined)
    const { main } = await loadModule()
    main('patrol-body', { ...BASE_ENV, REPOSITORY: undefined }, capturedStdout().stdout)

    expect(exitSpy).toHaveBeenCalledWith(1)
    const errText = stderrSpy.mock.calls.map(([chunk]) => String(chunk)).join('')
    expect(errText).toContain('missing required env var REPOSITORY')
  })

  it('renders the zero-run body when stdin is closed (stdinText catch branch)', async () => {
    // A missing or closed stdin renders the clean-window body, never
    // a crash: the patrol-body mode is also invoked with no stdin in
    // unit tests (the CLI's own doc contract on stdinText).
    readFileSyncMock.mockImplementation(() => {
      throw new Error('EBADF: bad file descriptor')
    })
    const cap = capturedStdout()
    const { main } = await loadModule()
    const code = main('patrol-body', { ...BASE_ENV }, cap.stdout)

    expect(code).toBe(0)
    expect(cap.text()).toContain('## pull_request_target startup_failure burst')
    expect(cap.text()).not.toContain('run(s) across')
  })
})

describe('startup-failure-patrol.mjs main() — patrol-summary', () => {
  let stderrSpy
  beforeEach(() => {
    execFileSyncMock.mockReset()
    readFileSyncMock.mockReset()
    readFileSyncMock.mockReturnValue('')
    stderrSpy = vi.spyOn(process.stderr, 'write').mockImplementation(() => true)
    // logger.summary() writes to the real process.stdout; capture it
    // so the record assertion does not depend on vitest's stream.
    vi.spyOn(process.stdout, 'write').mockImplementation(() => true)
  })
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('emits the pass record on stdout and returns 0', async () => {
    const cap = capturedStdout()
    const { main } = await loadModule()
    const code = main(
      'patrol-summary',
      { ...BASE_ENV, PATROL_STATUS: 'pass', RUN_COUNT: '0', PATROL_ACTION: 'clean_window' },
      cap.stdout,
    )

    expect(code).toBe(0)
    // The single structured outcome line: the event name stays a
    // literal in the CLI so the registry-drift scanner keeps finding
    // this emission site — assert the whole record shape.
    const stdoutCalls = process.stdout.write.mock.calls.map(([chunk]) => String(chunk))
    const recordLine = stdoutCalls.find((l) => l.includes('startup-failure-patrol-summary'))
    expect(recordLine).toBeDefined()
    const record = JSON.parse(recordLine)
    expect(record).toMatchObject({
      event: 'startup-failure-patrol-summary',
      level: 'info',
      status: 'pass',
      run_count: '0',
      lookback_hours: 26,
      action: 'clean_window',
    })
  })

  it('exits 1 for a query_error record (an if: always() step must still surface the failure)', async () => {
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => undefined)
    const { main } = await loadModule()
    main(
      'patrol-summary',
      { ...BASE_ENV, PATROL_STATUS: 'query_error', RUN_COUNT: 'unknown' },
      capturedStdout().stdout,
    )

    // The record is emitted first (error level, run_count unknown —
    // never a clean 0), then the exit status carries it.
    const stdoutCalls = process.stdout.write.mock.calls.map(([chunk]) => String(chunk))
    const recordLine = stdoutCalls.find((l) => l.includes('startup-failure-patrol-summary'))
    expect(recordLine).toBeDefined()
    const record = JSON.parse(recordLine)
    expect(record).toMatchObject({
      event: 'startup-failure-patrol-summary',
      level: 'error',
      status: 'query_error',
      run_count: 'unknown',
    })
    expect(exitSpy).toHaveBeenCalledWith(1)
  })

  it('exits 1 on an unexpected PATROL_STATUS value', async () => {
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => undefined)
    const { main } = await loadModule()
    main(
      'patrol-summary',
      { ...BASE_ENV, PATROL_STATUS: 'garbage', RUN_COUNT: '3' },
      capturedStdout().stdout,
    )

    expect(exitSpy).toHaveBeenCalledWith(1)
  })

  it('exits 1 on a missing PATROL_STATUS', async () => {
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => undefined)
    const { main } = await loadModule()
    main('patrol-summary', { ...BASE_ENV }, capturedStdout().stdout)

    expect(exitSpy).toHaveBeenCalledWith(1)
    const errText = stderrSpy.mock.calls.map(([chunk]) => String(chunk)).join('')
    expect(errText).toContain('missing required env var PATROL_STATUS')
  })
})

describe('startup-failure-patrol.mjs main() — unknown mode', () => {
  it('exits 1 and lists every mode', async () => {
    const stderrSpy = vi.spyOn(process.stderr, 'write').mockImplementation(() => true)
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => undefined)
    const { main } = await loadModule()
    main('nonsense', {}, capturedStdout().stdout)

    expect(exitSpy).toHaveBeenCalledWith(1)
    const errText = stderrSpy.mock.calls.map(([chunk]) => String(chunk)).join('')
    expect(errText).toContain("unknown mode 'nonsense'")
    expect(errText).toContain('list-runs')
    expect(errText).toContain('patrol-body')
    expect(errText).toContain('clean-window-body')
    expect(errText).toContain('patrol-summary')
  })
})
