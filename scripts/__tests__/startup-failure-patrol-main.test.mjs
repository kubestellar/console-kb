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
import { MAX_BUFFER_BYTES, EVENT_CALLER_MAX_PAGES } from '../lib/startup-failure-patrol.mjs'

const execFileSyncMock = vi.fn()
const policyApiMock = vi.fn()

vi.mock('node:child_process', () => ({
  execFileSync: (command, args, options) => {
    const apiMock = args[1].includes('/actions/policies') ? policyApiMock : execFileSyncMock
    return apiMock(command, args, options)
  },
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
  POLICY_CUTOFF: '1970-01-01T00:00:00Z',
}

const POLICY_ENV = { ...BASE_ENV, NOW: '2026-12-10T12:00:00Z', POLICY_CUTOFF: '' }
const PRE_POLICY_RUN = '10\tPR Verifier\t2026-12-09T15:01:24Z\tpre-policy'
const EARLY_POLICY_RUN = '11\tPR Verifier\t2026-12-09T15:15:00Z\tearly-policy'
const DEFAULT_POLICY_RUN = '12\tPR Verifier\t2026-12-09T15:27:20Z\tdefault-policy'

function policyDetail(id, created_at, enforcement = 'active', event = 'pull_request_target') {
  return { id, created_at, enforcement, rules: [{
    type: 'restrict_action_events', parameters: { allowed_events: [event] },
  }] }
}

function mockPolicies(details) {
  policyApiMock.mockImplementation((_command, [, url]) => JSON.stringify(
    url.endsWith('/policies')
      ? { policies: details.map(({ id }) => ({ id })) }
      : details.find(({ id }) => url.endsWith(`/${id}`)),
  ))
}

describe('startup-failure-patrol.mjs main() — list-runs', () => {
  let stderrSpy
  beforeEach(() => {
    execFileSyncMock.mockReset()
    policyApiMock.mockReset().mockImplementation(() => { throw new Error('HTTP 403') })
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

  it('uses the earliest active policy that allows the patrol event', async () => {
    mockPolicies([
      policyDetail(1, '2026-12-09T15:40:00Z'),
      policyDetail(2, '2026-12-09T15:15:00Z'),
      policyDetail(3, '2026-12-09T15:00:00Z', 'disabled'),
      policyDetail(4, '2026-12-09T15:00:00Z', 'active', 'issues'),
      policyDetail(5, 'not-a-date'),
    ])
    execFileSyncMock.mockReturnValueOnce(partialPage([PRE_POLICY_RUN, EARLY_POLICY_RUN]))
    const cap = capturedStdout()
    const { main } = await loadModule()

    expect(main('list-runs', { ...POLICY_ENV, POLICY_CUTOFF: '2026-12-09T16:00:00Z' }, cap.stdout)).toBe(0)
    expect(cap.text()).toBe(`${EARLY_POLICY_RUN}\n`)
    expect(policyApiMock).toHaveBeenCalledTimes(6)
    expect(policyApiMock.mock.invocationCallOrder[5]).toBeLessThan(execFileSyncMock.mock.invocationCallOrder[0])
    expect(stderrSpy).not.toHaveBeenCalled()
  })

  it('uses a configured cutoff with a warning when no policy allows the event', async () => {
    mockPolicies([policyDetail(1, '2026-12-09T15:00:00Z', 'active', 'issues')])
    execFileSyncMock.mockReturnValueOnce(partialPage([PRE_POLICY_RUN, EARLY_POLICY_RUN]))
    const cap = capturedStdout()
    const { main } = await loadModule()

    expect(main('list-runs', { ...POLICY_ENV, POLICY_CUTOFF: '2026-12-09T15:10:00Z' }, cap.stdout)).toBe(0)
    expect(cap.text()).toBe(`${EARLY_POLICY_RUN}\n`)
    expect(stderrSpy.mock.calls.flat().join('')).toContain('no active policy allows pull_request_target')
  })

  it.each([
    [[PRE_POLICY_RUN, EARLY_POLICY_RUN, DEFAULT_POLICY_RUN], `${DEFAULT_POLICY_RUN}\n`],
    [[PRE_POLICY_RUN, EARLY_POLICY_RUN], ''],
  ])('falls back to the recorded activation instant after a policy lookup failure (%j)', async (runs, expected) => {
    execFileSyncMock.mockReturnValueOnce(partialPage(runs))
    const cap = capturedStdout()
    const { main } = await loadModule()

    expect(main('list-runs', POLICY_ENV, cap.stdout)).toBe(0)
    expect(cap.text()).toBe(expected)
    const warnings = stderrSpy.mock.calls.flat().join('')
    expect(warnings).toContain('policy lookup failed')
    expect(warnings).toContain('2026-12-09T15:27:20Z')
  })

  it.each([{ items: [] }, { policies: [{ id: 'unknown' }] }])('falls back on an invalid policy list (%j)', async (response) => {
    policyApiMock.mockReturnValueOnce(JSON.stringify(response))
    execFileSyncMock.mockReturnValueOnce(partialPage([PRE_POLICY_RUN, DEFAULT_POLICY_RUN]))
    const cap = capturedStdout()
    const { main } = await loadModule()

    expect(main('list-runs', POLICY_ENV, cap.stdout)).toBe(0)
    expect(cap.text()).toBe(`${DEFAULT_POLICY_RUN}\n`)
    expect(policyApiMock).toHaveBeenCalledTimes(1)
    expect(stderrSpy.mock.calls.flat().join('')).toContain('policy lookup failed')
  })

  it('rejects malformed POLICY_CUTOFF before querying runs', async () => {
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => { throw new Error('exit requested') })
    const { main } = await loadModule()

    expect(() => main('list-runs', { ...POLICY_ENV, POLICY_CUTOFF: 'not-a-date' }, capturedStdout().stdout))
      .toThrow('exit requested')
    expect(exitSpy).toHaveBeenCalledWith(1)
    expect(stderrSpy.mock.calls.flat().join('')).toContain("invalid POLICY_CUTOFF 'not-a-date'")
    expect(execFileSyncMock).not.toHaveBeenCalled()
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
      // the absent-measurement defaults (issue #4188): unbound stuck
      // legs read unknown, never clean
      stuck_status: 'unknown',
      stuck_run_count: 'unknown',
      // and the stuck arm's action (issue #4197): unbound reads
      // unknown, never the measured did-nothing "none"
      stuck_action: 'unknown',
      // and the unvalidated arm's action (issue #4234): unbound
      // reads unknown, never the measured did-nothing "none"
      unvalidated_action: 'unknown',
      // and the fifth window's legs (issue #4532): unbound
      // stuck-inprogress legs read unknown, never clean
      stuck_inprogress_status: 'unknown',
      stuck_inprogress_run_count: 'unknown',
      stuck_inprogress_action: 'unknown',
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

  // ── the stuck legs, in-process (issue #4188; the spawn suite above
  // holds the same contracts through a real child process - these
  // are the lines the per-file coverage floor measures) ─────────────
  it('carries bound STUCK_STATUS/STUCK_RUN_COUNT legs in the record', async () => {
    const cap = capturedStdout()
    const { main } = await loadModule()
    const code = main(
      'patrol-summary',
      {
        ...BASE_ENV,
        PATROL_STATUS: 'pass',
        RUN_COUNT: '0',
        STUCK_STATUS: 'stuck',
        STUCK_RUN_COUNT: '3',
      },
      cap.stdout,
    )

    // a detection is an incident marker, not a patrol failure: exit 0
    expect(code).toBe(0)
    const stdoutCalls = process.stdout.write.mock.calls.map(([chunk]) => String(chunk))
    const recordLine = stdoutCalls.find((l) => l.includes('startup-failure-patrol-summary'))
    const record = JSON.parse(recordLine)
    expect(record).toMatchObject({
      stuck_status: 'stuck',
      stuck_run_count: '3',
      level: 'info',
    })
  })

  it('exits 1 for a stuck query_error leg even on a healthy burst window', async () => {
    // The summary step runs if: always(), so it is the step that can
    // wash the stuck step's own red out; the exit must not let it.
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => undefined)
    const { main } = await loadModule()
    main(
      'patrol-summary',
      {
        ...BASE_ENV,
        PATROL_STATUS: 'pass',
        RUN_COUNT: '0',
        STUCK_STATUS: 'query_error',
        STUCK_RUN_COUNT: 'unknown',
      },
      capturedStdout().stdout,
    )

    const stdoutCalls = process.stdout.write.mock.calls.map(([chunk]) => String(chunk))
    const recordLine = stdoutCalls.find((l) => l.includes('startup-failure-patrol-summary'))
    const record = JSON.parse(recordLine)
    expect(record).toMatchObject({
      stuck_status: 'query_error',
      level: 'error',
    })
    expect(exitSpy).toHaveBeenCalledWith(1)
  })

  it('exits 1 on an invalid STUCK_STATUS before any emission', async () => {
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => undefined)
    const { main } = await loadModule()
    main(
      'patrol-summary',
      {
        ...BASE_ENV,
        PATROL_STATUS: 'pass',
        RUN_COUNT: '0',
        STUCK_STATUS: 'green',
        STUCK_RUN_COUNT: '3',
      },
      capturedStdout().stdout,
    )

    expect(exitSpy).toHaveBeenCalledWith(1)
    const errText = stderrSpy.mock.calls.map(([chunk]) => String(chunk)).join('')
    expect(errText).toContain("invalid STUCK_STATUS 'green'")
  })

  it('exits 1 on a STUCK_RUN_COUNT that disagrees with STUCK_STATUS', async () => {
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => undefined)
    const { main } = await loadModule()
    main(
      'patrol-summary',
      {
        ...BASE_ENV,
        PATROL_STATUS: 'pass',
        RUN_COUNT: '0',
        STUCK_STATUS: 'clean',
        STUCK_RUN_COUNT: '7',
      },
      capturedStdout().stdout,
    )

    expect(exitSpy).toHaveBeenCalledWith(1)
    const errText = stderrSpy.mock.calls.map(([chunk]) => String(chunk)).join('')
    expect(errText).toContain("STUCK_RUN_COUNT '7' does not match STUCK_STATUS 'clean'")
  })

  it('exits 1 on an unknown STUCK_STATUS riding a numeric STUCK_RUN_COUNT', async () => {
    // The one pair the mode itself can never produce (a successful
    // stuck query prints status=clean|stuck, a dead query exits before
    // any output), so its only source is a broken binding - the same
    // class the fail-fast rule exists for. Only the fallback pair
    // unknown/unknown reads as the absent measurement.
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => undefined)
    const { main } = await loadModule()
    main(
      'patrol-summary',
      {
        ...BASE_ENV,
        PATROL_STATUS: 'pass',
        RUN_COUNT: '0',
        STUCK_STATUS: 'unknown',
        STUCK_RUN_COUNT: '3',
      },
      capturedStdout().stdout,
    )

    expect(exitSpy).toHaveBeenCalledWith(1)
    const errText = stderrSpy.mock.calls.map(([chunk]) => String(chunk)).join('')
    expect(errText).toContain("STUCK_RUN_COUNT '3' does not match STUCK_STATUS 'unknown' (expected unknown)")
    // (the spawn suite's twin arm proves the fail-fast is BEFORE any
    // emission; the mocked process.exit here returns, so this suite
    // cannot observe the stop itself)
  })

  it('exits 1 on a numeric STUCK_RUN_COUNT with no STUCK_STATUS bound', async () => {
    // The same broken binding through the absent arm: half-bound
    // legs are not a measurement either.
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => undefined)
    const { main } = await loadModule()
    main(
      'patrol-summary',
      {
        ...BASE_ENV,
        PATROL_STATUS: 'pass',
        RUN_COUNT: '0',
        STUCK_RUN_COUNT: '3',
      },
      capturedStdout().stdout,
    )

    expect(exitSpy).toHaveBeenCalledWith(1)
    const errText = stderrSpy.mock.calls.map(([chunk]) => String(chunk)).join('')
    expect(errText).toContain("STUCK_RUN_COUNT '3' does not match STUCK_STATUS 'unknown' (expected unknown)")
  })

  it('records the unknown/unknown fallback pair as the absent measurement', async () => {
    // The workflow binding's own fallback arms (`|| 'unknown'` on
    // both legs when the stuck step was skipped or died before
    // publishing) must read exactly like leaving both unbound.
    const cap = capturedStdout()
    const { main } = await loadModule()
    const code = main(
      'patrol-summary',
      {
        ...BASE_ENV,
        PATROL_STATUS: 'pass',
        RUN_COUNT: '0',
        STUCK_STATUS: 'unknown',
        STUCK_RUN_COUNT: 'unknown',
      },
      cap.stdout,
    )

    expect(code).toBe(0)
    const stdoutCalls = process.stdout.write.mock.calls.map(([chunk]) => String(chunk))
    const recordLine = stdoutCalls.find((l) => l.includes('startup-failure-patrol-summary'))
    const record = JSON.parse(recordLine)
    expect(record).toMatchObject({
      stuck_status: 'unknown',
      stuck_run_count: 'unknown',
      level: 'info',
    })
  })

  it('exits 1 on a fractional STUCK_RUN_COUNT under a stuck status', async () => {
    // queryRunCount only ever emits digit-only counts; the
    // diagnostic's "positive integer" must be enforced, not stated.
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => undefined)
    const { main } = await loadModule()
    main(
      'patrol-summary',
      {
        ...BASE_ENV,
        PATROL_STATUS: 'pass',
        RUN_COUNT: '0',
        STUCK_STATUS: 'stuck',
        STUCK_RUN_COUNT: '1.5',
      },
      capturedStdout().stdout,
    )

    expect(exitSpy).toHaveBeenCalledWith(1)
    const errText = stderrSpy.mock.calls.map(([chunk]) => String(chunk)).join('')
    expect(errText).toContain("STUCK_RUN_COUNT '1.5' does not match STUCK_STATUS 'stuck' (expected a positive integer)")
  })

  it('exits 1 on a missing PATROL_STATUS', async () => {
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => undefined)
    const { main } = await loadModule()
    main('patrol-summary', { ...BASE_ENV }, capturedStdout().stdout)

    expect(exitSpy).toHaveBeenCalledWith(1)
    const errText = stderrSpy.mock.calls.map(([chunk]) => String(chunk)).join('')
    expect(errText).toContain('missing required env var PATROL_STATUS')
  })

  // ── the stuck arm's action leg, in-process (issue #4197; the spawn
  // suite holds the same contracts through a real child process -
  // these are the lines the per-file coverage floor measures) ───────
  it('carries a bound STUCK_ACTION in the record beside the stuck measurements', async () => {
    const cap = capturedStdout()
    const { main } = await loadModule()
    const code = main(
      'patrol-summary',
      {
        ...BASE_ENV,
        PATROL_STATUS: 'pass',
        RUN_COUNT: '0',
        PATROL_ACTION: 'none',
        STUCK_STATUS: 'stuck',
        STUCK_RUN_COUNT: '2',
        STUCK_ACTION: 'issue',
      },
      cap.stdout,
    )

    // a filing run stays exit 0 (the alarm exit belongs to the stuck
    // step that filed the tracker); the record names the filing
    expect(code).toBe(0)
    const stdoutCalls = process.stdout.write.mock.calls.map(([chunk]) => String(chunk))
    const recordLine = stdoutCalls.find((l) => l.includes('startup-failure-patrol-summary'))
    const record = JSON.parse(recordLine)
    expect(record).toMatchObject({
      stuck_action: 'issue',
      stuck_status: 'stuck',
      stuck_run_count: '2',
      // the burst arm's own action stays the burst word it was
      action: 'none',
      level: 'info',
    })
  })

  it('exits 1 on an invalid STUCK_ACTION before any emission', async () => {
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => undefined)
    const { main } = await loadModule()
    main(
      'patrol-summary',
      {
        ...BASE_ENV,
        PATROL_STATUS: 'pass',
        RUN_COUNT: '0',
        STUCK_STATUS: 'stuck',
        STUCK_RUN_COUNT: '2',
        STUCK_ACTION: 'filed',
      },
      capturedStdout().stdout,
    )

    expect(exitSpy).toHaveBeenCalledWith(1)
    const errText = stderrSpy.mock.calls.map(([chunk]) => String(chunk)).join('')
    expect(errText).toContain(
      "invalid STUCK_ACTION 'filed' (expected none|issue|comment|cancel_clean|unknown)",
    )
  })

  // ── the stuck-inprogress legs of the record, in-process (issue
  // #4532, the fifth window; the spawn suite holds the same
  // contracts through a real child process - these are the lines the
  // per-file coverage floor measures) ─────────────────────────────
  it('carries bound STUCK_INPROGRESS_STATUS/STUCK_INPROGRESS_RUN_COUNT legs in the record', async () => {
    const cap = capturedStdout()
    const { main } = await loadModule()
    const code = main(
      'patrol-summary',
      {
        ...BASE_ENV,
        PATROL_STATUS: 'pass',
        RUN_COUNT: '0',
        STUCK_INPROGRESS_STATUS: 'stuck',
        STUCK_INPROGRESS_RUN_COUNT: '3',
      },
      cap.stdout,
    )

    // a detection is an incident marker, not a patrol failure: exit 0
    expect(code).toBe(0)
    const stdoutCalls = process.stdout.write.mock.calls.map(([chunk]) => String(chunk))
    const recordLine = stdoutCalls.find((l) => l.includes('startup-failure-patrol-summary'))
    const record = JSON.parse(recordLine)
    expect(record).toMatchObject({
      stuck_inprogress_status: 'stuck',
      stuck_inprogress_run_count: '3',
      level: 'info',
    })
  })

  it('exits 1 for a stuck-inprogress query_error leg even on a healthy burst window', async () => {
    // The summary step runs if: always(), so it is the step that can
    // wash the stuck-inprogress step's own red out; the exit must not
    // let it.
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => undefined)
    const { main } = await loadModule()
    main(
      'patrol-summary',
      {
        ...BASE_ENV,
        PATROL_STATUS: 'pass',
        RUN_COUNT: '0',
        STUCK_INPROGRESS_STATUS: 'query_error',
        STUCK_INPROGRESS_RUN_COUNT: 'unknown',
      },
      capturedStdout().stdout,
    )

    const stdoutCalls = process.stdout.write.mock.calls.map(([chunk]) => String(chunk))
    const recordLine = stdoutCalls.find((l) => l.includes('startup-failure-patrol-summary'))
    const record = JSON.parse(recordLine)
    expect(record).toMatchObject({
      stuck_inprogress_status: 'query_error',
      level: 'error',
    })
    expect(exitSpy).toHaveBeenCalledWith(1)
  })

  it('exits 1 on an invalid STUCK_INPROGRESS_STATUS before any emission', async () => {
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => undefined)
    const { main } = await loadModule()
    main(
      'patrol-summary',
      {
        ...BASE_ENV,
        PATROL_STATUS: 'pass',
        RUN_COUNT: '0',
        STUCK_INPROGRESS_STATUS: 'green',
        STUCK_INPROGRESS_RUN_COUNT: '3',
      },
      capturedStdout().stdout,
    )

    expect(exitSpy).toHaveBeenCalledWith(1)
    const errText = stderrSpy.mock.calls.map(([chunk]) => String(chunk)).join('')
    expect(errText).toContain("invalid STUCK_INPROGRESS_STATUS 'green'")
  })

  it('exits 1 on a STUCK_INPROGRESS_RUN_COUNT that disagrees with STUCK_INPROGRESS_STATUS', async () => {
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => undefined)
    const { main } = await loadModule()
    main(
      'patrol-summary',
      {
        ...BASE_ENV,
        PATROL_STATUS: 'pass',
        RUN_COUNT: '0',
        STUCK_INPROGRESS_STATUS: 'clean',
        STUCK_INPROGRESS_RUN_COUNT: '7',
      },
      capturedStdout().stdout,
    )

    expect(exitSpy).toHaveBeenCalledWith(1)
    const errText = stderrSpy.mock.calls.map(([chunk]) => String(chunk)).join('')
    expect(errText).toContain("STUCK_INPROGRESS_RUN_COUNT '7' does not match STUCK_INPROGRESS_STATUS 'clean'")
  })

  it('exits 1 on an unknown STUCK_INPROGRESS_STATUS riding a numeric STUCK_INPROGRESS_RUN_COUNT', async () => {
    // The one pair the mode itself can never produce (a successful
    // stuck-inprogress query prints status=clean|stuck, a dead query
    // exits before any output), so its only source is a broken
    // binding - the same class the fail-fast rule exists for.
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => undefined)
    const { main } = await loadModule()
    main(
      'patrol-summary',
      {
        ...BASE_ENV,
        PATROL_STATUS: 'pass',
        RUN_COUNT: '0',
        STUCK_INPROGRESS_STATUS: 'unknown',
        STUCK_INPROGRESS_RUN_COUNT: '3',
      },
      capturedStdout().stdout,
    )

    expect(exitSpy).toHaveBeenCalledWith(1)
    const errText = stderrSpy.mock.calls.map(([chunk]) => String(chunk)).join('')
    expect(errText).toContain("STUCK_INPROGRESS_RUN_COUNT '3' does not match STUCK_INPROGRESS_STATUS 'unknown' (expected unknown)")
  })

  it('records the unknown/unknown fallback pair as the absent measurement', async () => {
    // The workflow binding's own fallback arms (`|| 'unknown'` on
    // both legs when the stuck-inprogress step was skipped or died
    // before publishing) must read exactly like leaving both unbound.
    const cap = capturedStdout()
    const { main } = await loadModule()
    const code = main(
      'patrol-summary',
      {
        ...BASE_ENV,
        PATROL_STATUS: 'pass',
        RUN_COUNT: '0',
        STUCK_INPROGRESS_STATUS: 'unknown',
        STUCK_INPROGRESS_RUN_COUNT: 'unknown',
      },
      cap.stdout,
    )

    expect(code).toBe(0)
    const stdoutCalls = process.stdout.write.mock.calls.map(([chunk]) => String(chunk))
    const recordLine = stdoutCalls.find((l) => l.includes('startup-failure-patrol-summary'))
    const record = JSON.parse(recordLine)
    expect(record).toMatchObject({
      stuck_inprogress_status: 'unknown',
      stuck_inprogress_run_count: 'unknown',
      level: 'info',
    })
  })

  // ── the stuck-inprogress arm's action leg, in-process (issue
  // #4532; the spawn suite holds the same contracts through a real
  // child process - these are the lines the per-file coverage floor
  // measures) ─────────────────────────────────────────────────────
  it('carries a bound STUCK_INPROGRESS_ACTION in the record beside the stuck-inprogress measurements', async () => {
    const cap = capturedStdout()
    const { main } = await loadModule()
    const code = main(
      'patrol-summary',
      {
        ...BASE_ENV,
        PATROL_STATUS: 'pass',
        RUN_COUNT: '0',
        PATROL_ACTION: 'none',
        STUCK_INPROGRESS_STATUS: 'stuck',
        STUCK_INPROGRESS_RUN_COUNT: '2',
        STUCK_INPROGRESS_ACTION: 'issue',
      },
      cap.stdout,
    )

    // a filing run stays exit 0 (the alarm exit belongs to the
    // stuck-inprogress step that filed the tracker); the record
    // names the filing
    expect(code).toBe(0)
    const stdoutCalls = process.stdout.write.mock.calls.map(([chunk]) => String(chunk))
    const recordLine = stdoutCalls.find((l) => l.includes('startup-failure-patrol-summary'))
    const record = JSON.parse(recordLine)
    expect(record).toMatchObject({
      stuck_inprogress_action: 'issue',
      stuck_inprogress_status: 'stuck',
      stuck_inprogress_run_count: '2',
      // the burst arm's own action stays the burst word it was
      action: 'none',
      level: 'info',
    })
  })

  it('exits 1 on an invalid STUCK_INPROGRESS_ACTION before any emission', async () => {
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => undefined)
    const { main } = await loadModule()
    main(
      'patrol-summary',
      {
        ...BASE_ENV,
        PATROL_STATUS: 'pass',
        RUN_COUNT: '0',
        STUCK_INPROGRESS_STATUS: 'stuck',
        STUCK_INPROGRESS_RUN_COUNT: '2',
        STUCK_INPROGRESS_ACTION: 'filed',
      },
      capturedStdout().stdout,
    )

    expect(exitSpy).toHaveBeenCalledWith(1)
    const errText = stderrSpy.mock.calls.map(([chunk]) => String(chunk)).join('')
    expect(errText).toContain(
      "invalid STUCK_INPROGRESS_ACTION 'filed' (expected none|issue|comment|cancel_clean|unknown)",
    )
  })

  // ── the unvalidated legs of the record, in-process (the docs #7929
  // port; the spawn suite holds the same contracts through a real
  // child process - these are the lines the per-file coverage floor
  // measures) ──────────────────────────────────────────────────────
  it('carries a measured unvalidated window through at info level, exit 0', async () => {
    // A detected window is the unvalidated arm DETECTING its class -
    // that arm files its own tracker and exits 1 itself, so the
    // record carries the verdict at info level and exits 0: the
    // record is the marker, the alarm belongs to the step.
    const cap = capturedStdout()
    const { main } = await loadModule()
    const code = main(
      'patrol-summary',
      {
        ...BASE_ENV,
        PATROL_STATUS: 'pass',
        RUN_COUNT: '0',
        UNVALIDATED_STATUS: 'detected',
        UNVALIDATED_RUN_COUNT: '12',
      },
      cap.stdout,
    )

    expect(code).toBe(0)
    const stdoutCalls = process.stdout.write.mock.calls.map(([chunk]) => String(chunk))
    const recordLine = stdoutCalls.find((l) => l.includes('startup-failure-patrol-summary'))
    const record = JSON.parse(recordLine)
    expect(record).toMatchObject({
      unvalidated_status: 'detected',
      unvalidated_run_count: '12',
      level: 'info',
    })

    const clean = main(
      'patrol-summary',
      {
        ...BASE_ENV,
        PATROL_STATUS: 'pass',
        RUN_COUNT: '0',
        UNVALIDATED_STATUS: 'clean',
        UNVALIDATED_RUN_COUNT: '0',
      },
      capturedStdout().stdout,
    )
    expect(clean).toBe(0)
    const cleanCalls = process.stdout.write.mock.calls.map(([chunk]) => String(chunk))
    const cleanLine = [...cleanCalls].reverse().find((l) => l.includes('startup-failure-patrol-summary'))
    expect(JSON.parse(cleanLine)).toMatchObject({
      unvalidated_status: 'clean',
      unvalidated_run_count: '0',
    })
  })

  it('exits 1 for an unvalidated query_error leg after emitting the record', async () => {
    // The summary step runs if: always(), so it is the step that can
    // wash a red out: a dead unvalidated query must re-red this step
    // even though the unvalidated arm that measured it already red
    // it - the same rule the stuck legs carry.
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => undefined)
    const { main } = await loadModule()
    main(
      'patrol-summary',
      {
        ...BASE_ENV,
        PATROL_STATUS: 'pass',
        RUN_COUNT: '0',
        UNVALIDATED_STATUS: 'query_error',
        UNVALIDATED_RUN_COUNT: 'unknown',
      },
      capturedStdout().stdout,
    )

    expect(exitSpy).toHaveBeenCalledWith(1)
    const stdoutCalls = process.stdout.write.mock.calls.map(([chunk]) => String(chunk))
    const recordLine = stdoutCalls.find((l) => l.includes('startup-failure-patrol-summary'))
    const record = JSON.parse(recordLine)
    expect(record).toMatchObject({
      unvalidated_status: 'query_error',
      level: 'error',
    })
  })

  it('exits 1 on an invalid UNVALIDATED_STATUS before any emission', async () => {
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => undefined)
    const { main } = await loadModule()
    main(
      'patrol-summary',
      {
        ...BASE_ENV,
        PATROL_STATUS: 'pass',
        RUN_COUNT: '0',
        UNVALIDATED_STATUS: 'ok',
        UNVALIDATED_RUN_COUNT: '0',
      },
      capturedStdout().stdout,
    )

    expect(exitSpy).toHaveBeenCalledWith(1)
    const errText = stderrSpy.mock.calls.map(([chunk]) => String(chunk)).join('')
    expect(errText).toContain(
      "invalid UNVALIDATED_STATUS 'ok' (expected clean|detected|query_error)",
    )
    // nothing was emitted: a partial record is worse than none
    const stdoutCalls = process.stdout.write.mock.calls.map(([chunk]) => String(chunk))
    expect(stdoutCalls.join('')).not.toContain('PATROL_SUMMARY:')
  })

  it('exits 1 on an UNVALIDATED_RUN_COUNT that disagrees with UNVALIDATED_STATUS', async () => {
    // clean pairs with 0, detected with a positive integer,
    // query_error with the literal unknown - anything else is a
    // broken binding, not a measurement.
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => undefined)
    const { main } = await loadModule()
    main(
      'patrol-summary',
      {
        ...BASE_ENV,
        PATROL_STATUS: 'pass',
        RUN_COUNT: '0',
        UNVALIDATED_STATUS: 'detected',
        UNVALIDATED_RUN_COUNT: '0',
      },
      capturedStdout().stdout,
    )

    expect(exitSpy).toHaveBeenCalledWith(1)
    const errText = stderrSpy.mock.calls.map(([chunk]) => String(chunk)).join('')
    expect(errText).toContain(
      "UNVALIDATED_RUN_COUNT '0' does not match UNVALIDATED_STATUS 'detected' (expected a positive integer)",
    )

    main(
      'patrol-summary',
      {
        ...BASE_ENV,
        PATROL_STATUS: 'pass',
        RUN_COUNT: '0',
        UNVALIDATED_STATUS: 'clean',
        UNVALIDATED_RUN_COUNT: '12',
      },
      capturedStdout().stdout,
    )
    const errText2 = stderrSpy.mock.calls.map(([chunk]) => String(chunk)).join('')
    expect(errText2).toContain(
      "UNVALIDATED_RUN_COUNT '12' does not match UNVALIDATED_STATUS 'clean' (expected 0)",
    )
  })

  it('exits 1 on an unknown UNVALIDATED_STATUS riding a numeric UNVALIDATED_RUN_COUNT', async () => {
    // The one pair the mode itself can never produce (a successful
    // unvalidated query prints status=clean|detected, a dead query
    // exits before any output), so its only source is a broken
    // binding - the same fail-fast class the stuck arm's twin test
    // holds on its own leg. Only the fallback pair unknown/unknown
    // reads as the absent measurement.
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => undefined)
    const { main } = await loadModule()
    main(
      'patrol-summary',
      {
        ...BASE_ENV,
        PATROL_STATUS: 'pass',
        RUN_COUNT: '0',
        UNVALIDATED_STATUS: 'unknown',
        UNVALIDATED_RUN_COUNT: '3',
      },
      capturedStdout().stdout,
    )

    expect(exitSpy).toHaveBeenCalledWith(1)
    const errText = stderrSpy.mock.calls.map(([chunk]) => String(chunk)).join('')
    expect(errText).toContain("UNVALIDATED_RUN_COUNT '3' does not match UNVALIDATED_STATUS 'unknown' (expected unknown)")
    // nothing was emitted: a partial record is worse than none
    const stdoutCalls = process.stdout.write.mock.calls.map(([chunk]) => String(chunk))
    expect(stdoutCalls.join('')).not.toContain('PATROL_SUMMARY:')
  })

  it('exits 1 on a numeric UNVALIDATED_RUN_COUNT with no UNVALIDATED_STATUS bound', async () => {
    // The same broken binding through the absent arm: half-bound
    // legs are not a measurement either.
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => undefined)
    const { main } = await loadModule()
    main(
      'patrol-summary',
      {
        ...BASE_ENV,
        PATROL_STATUS: 'pass',
        RUN_COUNT: '0',
        UNVALIDATED_RUN_COUNT: '3',
      },
      capturedStdout().stdout,
    )

    expect(exitSpy).toHaveBeenCalledWith(1)
    const errText = stderrSpy.mock.calls.map(([chunk]) => String(chunk)).join('')
    expect(errText).toContain("UNVALIDATED_RUN_COUNT '3' does not match UNVALIDATED_STATUS 'unknown' (expected unknown)")
  })

  it('records the unknown/unknown unvalidated fallback pair as the absent measurement', async () => {
    // The workflow binding's own fallback arms (`|| 'unknown'` on
    // both legs when the unvalidated step was skipped or died before
    // publishing) must read exactly like leaving both unbound.
    const cap = capturedStdout()
    const { main } = await loadModule()
    const code = main(
      'patrol-summary',
      {
        ...BASE_ENV,
        PATROL_STATUS: 'pass',
        RUN_COUNT: '0',
        UNVALIDATED_STATUS: 'unknown',
        UNVALIDATED_RUN_COUNT: 'unknown',
      },
      cap.stdout,
    )
    expect(code).toBe(0)
    const stdoutCalls = process.stdout.write.mock.calls.map(([chunk]) => String(chunk))
    const recordLine = [...stdoutCalls].reverse().find((l) => l.includes('startup-failure-patrol-summary'))
    expect(JSON.parse(recordLine)).toMatchObject({
      unvalidated_status: 'unknown',
      unvalidated_run_count: 'unknown',
      level: 'info',
    })
  })

  // ── the unvalidated arm's action leg, in-process (issue #4234,
  // the #4197 stuck_action class re-landed on the third window; the
  // spawn suite holds the same contracts through a real child
  // process - these are the lines the per-file coverage floor
  // measures) ─────────────────────────────────────────────────────
  it('carries a bound UNVALIDATED_ACTION in the record beside the unvalidated measurements', async () => {
    const cap = capturedStdout()
    const { main } = await loadModule()
    const code = main(
      'patrol-summary',
      {
        ...BASE_ENV,
        PATROL_STATUS: 'pass',
        RUN_COUNT: '0',
        PATROL_ACTION: 'none',
        UNVALIDATED_STATUS: 'detected',
        UNVALIDATED_RUN_COUNT: '12',
        UNVALIDATED_ACTION: 'issue',
      },
      cap.stdout,
    )

    // a filing run stays exit 0 (the alarm exit belongs to the
    // unvalidated step that filed the tracker); the record names the
    // filing
    expect(code).toBe(0)
    const stdoutCalls = process.stdout.write.mock.calls.map(([chunk]) => String(chunk))
    const recordLine = stdoutCalls.find((l) => l.includes('startup-failure-patrol-summary'))
    const record = JSON.parse(recordLine)
    expect(record).toMatchObject({
      unvalidated_action: 'issue',
      unvalidated_status: 'detected',
      unvalidated_run_count: '12',
      // the burst arm's own action stays the burst word it was
      action: 'none',
      level: 'info',
    })
  })

  it('exits 1 on an invalid UNVALIDATED_ACTION before any emission', async () => {
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => undefined)
    const { main } = await loadModule()
    main(
      'patrol-summary',
      {
        ...BASE_ENV,
        PATROL_STATUS: 'pass',
        RUN_COUNT: '0',
        UNVALIDATED_STATUS: 'detected',
        UNVALIDATED_RUN_COUNT: '12',
        UNVALIDATED_ACTION: 'filed',
      },
      capturedStdout().stdout,
    )

    expect(exitSpy).toHaveBeenCalledWith(1)
    const errText = stderrSpy.mock.calls.map(([chunk]) => String(chunk)).join('')
    expect(errText).toContain("invalid UNVALIDATED_ACTION 'filed' (expected none|issue|comment|cancel_clean|unknown)")
  })

  // ── the run-wide action leg's guards, in-process (issue #4238, the
  // tap #1028 class wired here - the one leg the workflow already
  // binds; the spawn suite holds the same contracts through a real
  // child process - these are the lines the per-file coverage floor
  // measures) ─────────────────────────────────────────────────────
  it('exits 1 on an invalid PATROL_ACTION before any emission', async () => {
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => undefined)
    const { main } = await loadModule()
    main(
      'patrol-summary',
      {
        ...BASE_ENV,
        PATROL_STATUS: 'pass',
        RUN_COUNT: '0',
        PATROL_ACTION: 'coment',
      },
      capturedStdout().stdout,
    )

    expect(exitSpy).toHaveBeenCalledWith(1)
    const errText = stderrSpy.mock.calls.map(([chunk]) => String(chunk)).join('')
    expect(errText).toContain(
      "invalid PATROL_ACTION 'coment' (expected none|issue|comment|clean_window|skipped|unknown)",
    )
  })

  it('exits 1 on a burst window carrying the measured did-nothing none (the invisible-filing shape)', async () => {
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => undefined)
    const { main } = await loadModule()
    main(
      'patrol-summary',
      {
        ...BASE_ENV,
        PATROL_STATUS: 'burst',
        RUN_COUNT: '81',
        PATROL_ACTION: 'none',
      },
      capturedStdout().stdout,
    )

    expect(exitSpy).toHaveBeenCalledWith(1)
    const errText = stderrSpy.mock.calls.map(([chunk]) => String(chunk)).join('')
    expect(errText).toContain(
      "PATROL_ACTION 'none' does not match PATROL_STATUS 'burst' (expected issue|comment|unknown)",
    )
  })

  it('exits 1 on a query_error window carrying a filing-arm action (in-process, the spawn suite cannot attribute this leg)', async () => {
    // A dead query never reaches any burst step, so only the absent
    // binding unknown (or the documented dead-query word skipped)
    // describes it - a query_error status riding the issue arm is a
    // crossed binding. Driven in-process because v8 does not
    // attribute a spawned child's execution to the file under test
    // (the #4149 per-file floor this suite exists for): the spawn
    // suite holds the CLI contract, this arm holds the coverage.
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => undefined)
    const { main } = await loadModule()
    main(
      'patrol-summary',
      {
        ...BASE_ENV,
        PATROL_STATUS: 'query_error',
        RUN_COUNT: 'unknown',
        PATROL_ACTION: 'issue',
      },
      capturedStdout().stdout,
    )

    expect(exitSpy).toHaveBeenCalledWith(1)
    const errText = stderrSpy.mock.calls.map(([chunk]) => String(chunk)).join('')
    expect(errText).toContain(
      "PATROL_ACTION 'issue' does not match PATROL_STATUS 'query_error' (expected unknown|skipped)",
    )
  })

  it('carries a coherent burst/issue record at info level, exit 0', async () => {
    const cap = capturedStdout()
    const { main } = await loadModule()
    const code = main(
      'patrol-summary',
      {
        ...BASE_ENV,
        PATROL_STATUS: 'burst',
        RUN_COUNT: '81',
        PATROL_ACTION: 'issue',
      },
      cap.stdout,
    )

    expect(code).toBe(0)
    const stdoutCalls = process.stdout.write.mock.calls.map(([chunk]) => String(chunk))
    const recordLine = stdoutCalls.find((l) => l.includes('startup-failure-patrol-summary'))
    const record = JSON.parse(recordLine)
    expect(record).toMatchObject({
      status: 'burst',
      run_count: '81',
      action: 'issue',
      level: 'info',
    })
  })

  it('an unbound PATROL_ACTION on a burst window keeps emitting at the unknown default', async () => {
    // The one-sided rule: a caller that binds no PATROL_ACTION is
    // unmeasured, not wrong - the coherence guards must not refuse
    // the absent binding (the same polarity the stuck and
    // unvalidated coherence checks carry).
    const cap = capturedStdout()
    const { main } = await loadModule()
    const code = main(
      'patrol-summary',
      {
        ...BASE_ENV,
        PATROL_STATUS: 'burst',
        RUN_COUNT: '81',
      },
      cap.stdout,
    )

    expect(code).toBe(0)
    const stdoutCalls = process.stdout.write.mock.calls.map(([chunk]) => String(chunk))
    const recordLine = stdoutCalls.find((l) => l.includes('startup-failure-patrol-summary'))
    const record = JSON.parse(recordLine)
    expect(record).toMatchObject({
      status: 'burst',
      action: 'unknown',
    })
  })

  it('exits 1 on a fractional UNVALIDATED_RUN_COUNT under a detected status', async () => {
    // countZeroJobRuns only ever emits digit-only counts, so a bound
    // 1.5 is a broken capture; the diagnostic itself says "a
    // positive integer" and the guard must mean it (the stuck arm's
    // twin test holds the same digit-only rule on its own leg).
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => undefined)
    const { main } = await loadModule()
    main(
      'patrol-summary',
      {
        ...BASE_ENV,
        PATROL_STATUS: 'pass',
        RUN_COUNT: '0',
        UNVALIDATED_STATUS: 'detected',
        UNVALIDATED_RUN_COUNT: '1.5',
      },
      capturedStdout().stdout,
    )

    expect(exitSpy).toHaveBeenCalledWith(1)
    const errText = stderrSpy.mock.calls.map(([chunk]) => String(chunk)).join('')
    expect(errText).toContain(
      "UNVALIDATED_RUN_COUNT '1.5' does not match UNVALIDATED_STATUS 'detected' (expected a positive integer)",
    )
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
    expect(errText).toContain('stuck-queued-count')
    expect(errText).toContain('stuck-inprogress-count')
    expect(errText).toContain('merged-fork-unvalidated-count')
  })
})

describe('startup-failure-patrol.mjs main() — stuck-queued-count', () => {
  let stderrSpy
  let exitSpy
  beforeEach(() => {
    execFileSyncMock.mockReset()
    policyApiMock.mockReset().mockImplementation(() => { throw new Error('HTTP 403') })
    readFileSyncMock.mockReset()
    readFileSyncMock.mockReturnValue('')
    stderrSpy = vi.spyOn(process.stderr, 'write').mockImplementation(() => true)
    exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => undefined)
  })
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('prints run_count and status lines and returns 0 on a stuck window', async () => {
    // The alarm branch consumes exactly the two lines; a non-zero
    // count is the DETECTED state and still exits 0 - the alarm
    // branch (filing the issue, exiting 1) belongs to the caller.
    execFileSyncMock.mockReturnValue('27\n')
    const cap = capturedStdout()
    const { main } = await loadModule()
    const code = main('stuck-queued-count', { ...BASE_ENV }, cap.stdout)

    expect(code).toBe(0)
    expect(exitSpy).not.toHaveBeenCalled()
    expect(cap.text()).toBe('run_count=27\nstatus=stuck\n')
  })

  it('prints run_count=0, status=clean and returns 0 on a clean window', async () => {
    execFileSyncMock.mockReturnValue('0\n')
    const cap = capturedStdout()
    const { main } = await loadModule()
    const code = main('stuck-queued-count', { ...BASE_ENV }, cap.stdout)

    expect(code).toBe(0)
    expect(cap.text()).toBe('run_count=0\nstatus=clean\n')
  })

  it('queries the repository-wide runs endpoint with the server-side upper-bound window and total_count projection', async () => {
    // The window upper bound is now minus the default 6h threshold;
    // NOW pins the clock so the boundary is assertable. per_page=1
    // plus .total_count: the count is the server's own window total,
    // exact no matter how many runs the window holds (the
    // page-ceiling defect class). No workflow filter: the class
    // spans every workflow in the repository.
    execFileSyncMock.mockReturnValue('0\n')
    const cap = capturedStdout()
    const { main } = await loadModule()
    main('stuck-queued-count', { ...BASE_ENV, NOW: '2026-12-06T12:00:00Z' }, cap.stdout)

    expect(execFileSyncMock).toHaveBeenCalledTimes(1)
    const [bin, args, opts] = execFileSyncMock.mock.calls[0]
    expect(bin).toBe('gh')
    expect(args).toEqual(
      expect.arrayContaining([
        'api',
        expect.stringMatching(
          /^repos\/kubestellar\/console-kb\/actions\/runs\?status=queued&created=\*\.\.2026-12-06T06:00:00Z&per_page=1$/,
        ),
        '--jq',
        '.total_count',
      ]),
    )
    expect(String(args)).not.toContain('/actions/workflows/')
    expect(opts.maxBuffer).toBe(MAX_BUFFER_BYTES)
  })

  it('a custom STUCK_THRESHOLD_HOURS moves the window boundary', async () => {
    execFileSyncMock.mockReturnValue('3\n')
    const cap = capturedStdout()
    const { main } = await loadModule()
    main(
      'stuck-queued-count',
      { ...BASE_ENV, NOW: '2026-12-06T12:00:00Z', STUCK_THRESHOLD_HOURS: '48' },
      cap.stdout,
    )

    const url = execFileSyncMock.mock.calls[0][1].find(
      (a) => typeof a === 'string' && a.includes('created='),
    )
    expect(url).toContain('created=*..2026-12-04T12:00:00Z')
  })

  it('exits 1 with the mode-scoped diagnostic and no count line when the query fails', async () => {
    // A dead query must fail the mode, never read as a clean window:
    // exit 1 with a diagnostic naming the mode and its query context
    // (status=queued), no count line printed. The mocked process.exit
    // returns undefined so execution would continue past the failure;
    // what matters in-process is that the exit(1) was requested and
    // the diagnostic printed (the spawn suite already proves the real
    // process dies before the stdout writes).
    execFileSyncMock.mockImplementation(() => {
      throw new Error('gh: connection refused')
    })
    const { main } = await loadModule()
    main('stuck-queued-count', { ...BASE_ENV }, capturedStdout().stdout)

    expect(exitSpy).toHaveBeenCalledWith(1)
    const errText = stderrSpy.mock.calls.map(([chunk]) => String(chunk)).join('')
    expect(errText).toMatch(/stuck-queued-count: gh api failed for repo=kubestellar\/console-kb status=queued/)
  })

  it('exits 1 when gh succeeds but its stdout is not a bare count', async () => {
    // A garbled projection (a rate-limit banner, an auth warning)
    // must not be printed as a count: the regex gate treats anything
    // non-numeric as a failed query, the same polarity as a dead one
    // (the mocked exit continues like the test above; the spawn
    // suite proves the real process prints no count line).
    execFileSyncMock.mockReturnValue('gh: warning rate limit\n')
    const { main } = await loadModule()
    main('stuck-queued-count', { ...BASE_ENV }, capturedStdout().stdout)

    expect(exitSpy).toHaveBeenCalledWith(1)
    const errText = stderrSpy.mock.calls.map(([chunk]) => String(chunk)).join('')
    expect(errText).toContain('unexpected gh output')
  })

  it('exits 1 when REPOSITORY is missing', async () => {
    const { main } = await loadModule()
    main('stuck-queued-count', { ...BASE_ENV, REPOSITORY: undefined }, capturedStdout().stdout)

    // The mocked process.exit returns undefined so execution would
    // continue past requireEnv; what matters in-process is that the
    // exit(1) was requested and the diagnostic printed (the spawn
    // suite already proves the real process never continues).
    expect(exitSpy).toHaveBeenCalledWith(1)
    const errText = stderrSpy.mock.calls.map(([chunk]) => String(chunk)).join('')
    expect(errText).toContain('missing required env var REPOSITORY')
  })

  it('exits 1 on a malformed STUCK_THRESHOLD_HOURS rather than widening or narrowing the window', async () => {
    // The exit spy throws the sentinel so execution cannot flow past
    // the guard into lookbackCutoff(NaN) (the spy's non-throwing
    // default would let the NaN reach the Date arithmetic and fail as
    // a RangeError instead).
    exitSpy.mockImplementation((code) => {
      throw new Error(`__PROCESS_EXIT_${code}__`)
    })
    const { main } = await loadModule()
    expect(() =>
      main('stuck-queued-count', { ...BASE_ENV, STUCK_THRESHOLD_HOURS: 'soon' }, capturedStdout().stdout),
    ).toThrow('__PROCESS_EXIT_1__')
    const errText = stderrSpy.mock.calls.map(([chunk]) => String(chunk)).join('')
    expect(errText).toContain("invalid STUCK_THRESHOLD_HOURS 'soon'")
    expect(execFileSyncMock).not.toHaveBeenCalled()
  })
})

// The finished-jobs residue observer's in-process seam (the
// console-marketplace #1544/#1545 landed shape, its homebrew-tap
// sibling #1251): the spawn suite in startup-failure-patrol.test.mjs
// exercises the query through a real child process, and v8 coverage
// does not attribute a spawned child to this entry module, so the
// new case block needs this seam to hold the per-file CLI entry
// coverage floor (the issue #4149 contract, the same reason the
// stuck-queued-count case block carries one).
describe('startup-failure-patrol.mjs main() — stuck-inprogress-count', () => {
  let stderrSpy
  let exitSpy
  beforeEach(() => {
    execFileSyncMock.mockReset()
    policyApiMock.mockReset().mockImplementation(() => { throw new Error('HTTP 403') })
    readFileSyncMock.mockReset()
    readFileSyncMock.mockReturnValue('')
    stderrSpy = vi.spyOn(process.stderr, 'write').mockImplementation(() => true)
    exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => undefined)
  })
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('prints run_count and status lines and returns 0 on a stuck window', async () => {
    // The alarm branch consumes exactly the two lines; a non-zero
    // count is the DETECTED state and still exits 0 - the alarm
    // branch (filing the issue, exiting 1) belongs to the caller,
    // the same polarity the queued twin carries.
    execFileSyncMock.mockReturnValue('4\n')
    const cap = capturedStdout()
    const { main } = await loadModule()
    const code = main('stuck-inprogress-count', { ...BASE_ENV }, cap.stdout)

    expect(code).toBe(0)
    expect(exitSpy).not.toHaveBeenCalled()
    expect(cap.text()).toBe('run_count=4\nstatus=stuck\n')
  })

  it('prints run_count=0, status=clean and returns 0 on a clean window', async () => {
    execFileSyncMock.mockReturnValue('0\n')
    const cap = capturedStdout()
    const { main } = await loadModule()
    const code = main('stuck-inprogress-count', { ...BASE_ENV }, cap.stdout)

    expect(code).toBe(0)
    expect(cap.text()).toBe('run_count=0\nstatus=clean\n')
  })

  it('queries the repository-wide runs endpoint with the server-side upper-bound window and total_count projection', async () => {
    // The window upper bound is now minus the default 6h threshold;
    // NOW pins the clock so the boundary is assertable. per_page=1
    // plus .total_count: the count is the server's own window total,
    // exact no matter how many runs the window holds (the same
    // page-ceiling defect class the queued twin closes). No workflow
    // filter: the class spans every workflow in the repository.
    execFileSyncMock.mockReturnValue('0\n')
    const cap = capturedStdout()
    const { main } = await loadModule()
    main('stuck-inprogress-count', { ...BASE_ENV, NOW: '2026-12-06T12:00:00Z' }, cap.stdout)

    expect(execFileSyncMock).toHaveBeenCalledTimes(1)
    const [bin, args, opts] = execFileSyncMock.mock.calls[0]
    expect(bin).toBe('gh')
    expect(args).toEqual(
      expect.arrayContaining([
        'api',
        expect.stringMatching(
          /^repos\/kubestellar\/console-kb\/actions\/runs\?status=in_progress&created=\*\.\.2026-12-06T06:00:00Z&per_page=1$/,
        ),
        '--jq',
        '.total_count',
      ]),
    )
    expect(String(args)).not.toContain('/actions/workflows/')
    expect(opts.maxBuffer).toBe(MAX_BUFFER_BYTES)
  })

  it('a custom STUCK_INPROGRESS_THRESHOLD_HOURS moves the window boundary', async () => {
    execFileSyncMock.mockReturnValue('3\n')
    const cap = capturedStdout()
    const { main } = await loadModule()
    main(
      'stuck-inprogress-count',
      { ...BASE_ENV, NOW: '2026-12-06T12:00:00Z', STUCK_INPROGRESS_THRESHOLD_HOURS: '48' },
      cap.stdout,
    )

    const url = execFileSyncMock.mock.calls[0][1].find(
      (a) => typeof a === 'string' && a.includes('created='),
    )
    expect(url).toContain('created=*..2026-12-04T12:00:00Z')
  })

  it('exits 1 with the mode-scoped diagnostic and no count line when the query fails', async () => {
    // A dead query must fail the mode, never read as a clean window:
    // exit 1 with a diagnostic naming the mode and its query context
    // (status=in_progress), no count line printed. The mocked
    // process.exit returns undefined so execution would continue past
    // the failure; what matters in-process is that the exit(1) was
    // requested and the diagnostic printed (the spawn suite already
    // proves the real process dies before the stdout writes).
    execFileSyncMock.mockImplementation(() => {
      throw new Error('gh: connection refused')
    })
    const { main } = await loadModule()
    main('stuck-inprogress-count', { ...BASE_ENV }, capturedStdout().stdout)

    expect(exitSpy).toHaveBeenCalledWith(1)
    const errText = stderrSpy.mock.calls.map(([chunk]) => String(chunk)).join('')
    expect(errText).toMatch(/stuck-inprogress-count: gh api failed for repo=kubestellar\/console-kb status=in_progress/)
  })

  it('exits 1 when gh succeeds but its stdout is not a bare count', async () => {
    // A garbled projection (a rate-limit banner, an auth warning)
    // must not be printed as a count: the regex gate treats anything
    // non-numeric as a failed query, the same polarity as a dead one
    // (the mocked exit continues like the test above; the spawn
    // suite proves the real process prints no count line).
    execFileSyncMock.mockReturnValue('gh: warning rate limit\n')
    const { main } = await loadModule()
    main('stuck-inprogress-count', { ...BASE_ENV }, capturedStdout().stdout)

    expect(exitSpy).toHaveBeenCalledWith(1)
    const errText = stderrSpy.mock.calls.map(([chunk]) => String(chunk)).join('')
    expect(errText).toContain('unexpected gh output')
  })

  it('exits 1 when REPOSITORY is missing', async () => {
    const { main } = await loadModule()
    main('stuck-inprogress-count', { ...BASE_ENV, REPOSITORY: undefined }, capturedStdout().stdout)

    expect(exitSpy).toHaveBeenCalledWith(1)
    const errText = stderrSpy.mock.calls.map(([chunk]) => String(chunk)).join('')
    expect(errText).toContain('missing required env var REPOSITORY')
  })

  it('exits 1 on a malformed STUCK_INPROGRESS_THRESHOLD_HOURS rather than widening or narrowing the window', async () => {
    // The exit spy throws the sentinel so execution cannot flow past
    // the guard into lookbackCutoff(NaN) (the spy's non-throwing
    // default would let the NaN reach the Date arithmetic and fail as
    // a RangeError instead).
    exitSpy.mockImplementation((code) => {
      throw new Error(`__PROCESS_EXIT_${code}__`)
    })
    const { main } = await loadModule()
    expect(() =>
      main('stuck-inprogress-count', { ...BASE_ENV, STUCK_INPROGRESS_THRESHOLD_HOURS: 'soon' }, capturedStdout().stdout),
    ).toThrow('__PROCESS_EXIT_1__')
    const errText = stderrSpy.mock.calls.map(([chunk]) => String(chunk)).join('')
    expect(errText).toContain("invalid STUCK_INPROGRESS_THRESHOLD_HOURS 'soon'")
    expect(execFileSyncMock).not.toHaveBeenCalled()
  })
})

// The merged-without-validation observer's in-process seam (the docs
// #7929 port): the spawn suite in startup-failure-patrol.test.mjs
// exercises the two-stage query through a real child process, and v8
// coverage does not attribute a spawned child to this entry module,
// so the new case block needs this seam to hold the per-file CLI
// entry coverage floor (the issue #4149 contract, the same reason the
// stuck-queued-count case block carries one).
describe('startup-failure-patrol.mjs main() — merged-fork-unvalidated-count', () => {
  let stderrSpy
  let exitSpy
  beforeEach(() => {
    execFileSyncMock.mockReset()
    policyApiMock.mockReset().mockImplementation(() => { throw new Error('HTTP 403') })
    readFileSyncMock.mockReset()
    readFileSyncMock.mockReturnValue('')
    stderrSpy = vi.spyOn(process.stderr, 'write').mockImplementation(() => true)
    exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => undefined)
  })
  afterEach(() => {
    vi.restoreAllMocks()
  })

  // The gh mock answers the query stages by URL: the candidates page
  // (a status=failure&event=pull_request runs query, answering with
  // the UNVALIDATED_CANDIDATES_JQ projection's TSV shape), the
  // per-run jobs total_count, and the PR resolution stages
  // (commits/<sha>/pulls and pulls?head=..., answering with the
  // PR-row TSV shape from pullsBySha / pullsByHead). jobsById keys
  // are run ids, values the printed counts; omitting a candidate's
  // id makes its jobs query throw (the dead-second-stage path). An
  // absent pullsBySha key means the commits-association endpoint's
  // empty answer (the fork-PR blind spot); an absent pullsByHead
  // key means the by-head recovery also resolved nothing. A run's
  // `updated_at` defaults to the pinned clock (inside the 26h real
  // window) so the client-side window filter keeps it unless a test
  // pins an older flip time (the issue #4536 shapes).
  function mockTwoStageGh(runs, jobsById, pullsBySha = {}, pullsByHead = {}) {
    execFileSyncMock.mockImplementation((_command, args) => {
      const url = String(args[1])
      if (url.includes('/jobs')) {
        const runId = url.split('/runs/')[1]?.split('/jobs')[0]
        if (!(runId in jobsById)) throw new Error('gh: no such run')
        return `${jobsById[runId]}\n`
      }
      if (url.includes('/commits/') && url.includes('/pulls')) {
        const sha = url.split('/commits/')[1]?.split('/pulls')[0] || ''
        const rows = pullsBySha[sha] || []
        return `${rows.map((r) => [r.number, r.head_sha, r.merged_at ?? ''].join('\t')).join('\n')}\n`
      }
      if (url.includes('/pulls?head=')) {
        const head = decodeURIComponent(url.split('/pulls?head=')[1]?.split('&')[0] || '')
        const rows = pullsByHead[head] || []
        return `${rows.map((r) => [r.number, r.head_sha, r.merged_at ?? ''].join('\t')).join('\n')}\n`
      }
      const page = [
        `# window_total ${runs.length}`,
        `# page_runs ${runs.length}`,
        ...runs.map((r) =>
          [
            r.id,
            r.head_branch || '',
            r.head_repo || 'kubestellar/console-kb',
            r.head_sha || '',
            r.html_url || '',
            r.updated_at ?? '2026-12-06T06:00:00Z',
          ].join('\t'),
        ),
        '',
      ].join('\n')
      return page
    })
  }

  it('prints the count and status lines and returns 0 on a detected window', async () => {
    // three candidates: two zero-job (the class) and one ordinary
    // failing PR run with jobs (discarded)
    mockTwoStageGh(
      [
        { id: '48713608112', head_branch: 'fix/patrol-policy-cutoff', head_repo: 'ChinesePrince07/console-kb', head_sha: '2dea48b418e0b99e693feaa94ac9d279036a085d' },
        { id: '48713608180', head_branch: 'fix/patrol-policy-cutoff', head_repo: 'ChinesePrince07/console-kb', head_sha: '2dea48b418e0b99e693feaa94ac9d279036a085d' },
        { id: '48370402988', head_branch: 'scanner/fix-4123-coverage-ceiling', head_repo: 'kubestellar/console-kb', head_sha: '6041192c' },
      ],
      { '48713608112': 0, '48713608180': 0, '48370402988': 1 },
      {
        '2dea48b418e0b99e693feaa94ac9d279036a085d': [
          { number: '4161', head_sha: '2dea48b418e0b99e693feaa94ac9d279036a085d', merged_at: '2026-12-11T13:12:39Z' },
        ],
      },
    )
    const cap = capturedStdout()
    const { main } = await loadModule()
    const code = main('merged-fork-unvalidated-count', { ...BASE_ENV }, cap.stdout)

    expect(code).toBe(0)
    expect(exitSpy).not.toHaveBeenCalled()
    expect(cap.text()).toBe('run_count=2\nstatus=detected\n')
  })

  // The head comparison (issue #4213, the docs #7953 false-positive
  // class): only a zero-job run at the PR's FINAL head counts, and
  // only when the PR merged. These run the real main() seam with the
  // PR-resolution stages mocked by URL, the same mockTwoStageGh the
  // detected-window case uses.
  it('does not count a zero-job run at a superseded head (the approved-mid-flight shape)', async () => {
    // PR #4212's pre-approval head 35d0d883: the PR's current head is
    // 9e8b2e0f7 (the post-approval push that ran green), so the
    // zero-job records at the superseded head are the false positive
    mockTwoStageGh(
      [{ id: '49137140982', head_branch: 'scanner/fix-4210', head_repo: 'kubestellar/console-kb', head_sha: '35d0d883572cf7c619faee23307e4b05fd75d441' }],
      { '49137140982': 0 },
      {
        '35d0d883572cf7c619faee23307e4b05fd75d441': [
          { number: '4212', head_sha: '9e8b2e0f7e5c106cebb718ee64baa7d0721087ad', merged_at: '2026-12-13T17:13:41Z' },
        ],
      },
    )
    const cap = capturedStdout()
    const { main } = await loadModule()
    const code = main('merged-fork-unvalidated-count', { ...BASE_ENV }, cap.stdout)

    expect(code).toBe(0)
    expect(cap.text()).toBe('run_count=0\nstatus=clean\n')
  })

  it('does not count a zero-job run whose PR closed unmerged (content never landed)', async () => {
    mockTwoStageGh(
      [{ id: '49053300011', head_branch: 'guide/some-branch', head_repo: 'kubestellar/console-kb', head_sha: '77480ecc00000000000000000000000000000000' }],
      { '49053300011': 0 },
      {
        '77480ecc00000000000000000000000000000000': [
          { number: '7935', head_sha: '77480ecc00000000000000000000000000000000', merged_at: '' },
        ],
      },
    )
    const cap = capturedStdout()
    const { main } = await loadModule()
    const code = main('merged-fork-unvalidated-count', { ...BASE_ENV }, cap.stdout)

    expect(code).toBe(0)
    expect(cap.text()).toBe('run_count=0\nstatus=clean\n')
  })

  it('resolves a fork head through the pulls-by-head recovery when the association query answers empty', async () => {
    // the fork blind spot (docs #7954): commits/<sha>/pulls returns
    // an empty array for fork-PR head commits, so the recovery query
    // keyed on owner:branch resolves the PR instead. The mock keys
    // its answer on the DECODED head the code queries, so the key
    // below is the owner-segment form GitHub actually answers
    // (issue #4218: the full-name form answers empty).
    mockTwoStageGh(
      [{ id: '48713608112', head_branch: 'fix/patrol-policy-cutoff', head_repo: 'ChinesePrince07/console-kb', head_sha: '2dea48b418e0b99e693feaa94ac9d279036a085d' }],
      { '48713608112': 0 },
      {},
      {
        'ChinesePrince07:fix/patrol-policy-cutoff': [
          { number: '4161', head_sha: '2dea48b418e0b99e693feaa94ac9d279036a085d', merged_at: '2026-12-11T13:12:39Z' },
        ],
      },
    )
    const cap = capturedStdout()
    const { main } = await loadModule()
    const code = main('merged-fork-unvalidated-count', { ...BASE_ENV }, cap.stdout)

    expect(code).toBe(0)
    expect(cap.text()).toBe('run_count=1\nstatus=detected\n')
    // the recovery query ran, keyed on the owner-segment head ref
    const urls = execFileSyncMock.mock.calls.map((c) => String(c[1] || c[1]))
    expect(
      urls.some((u) => u.includes('/pulls?head=ChinesePrince07%3Afix%2Fpatrol-policy-cutoff&state=all')),
    ).toBe(true)
    expect(urls.some((u) => u.includes('ChinesePrince07%2Fconsole-kb%3A'))).toBe(false)
  })

  it('excludes a fork run at a superseded head whose recovery resolves the PR at its current head (issue #4218: the recovery must not re-open the #4213 false positive)', async () => {
    // the run sits at the PR's pre-approval head; the association
    // query answers empty (the fork blind spot); the recovery
    // resolves the PR at its CURRENT head, so the head comparison
    // reads superseded_head and the run does NOT count. With the
    // pre-#4218 full-name URL the recovery answered empty, the
    // verdict read unresolved, and the run counted.
    mockTwoStageGh(
      [{ id: '48713608089', head_branch: 'fix/patrol-policy-cutoff', head_repo: 'ChinesePrince07/console-kb', head_sha: '1111111111111111111111111111111111111111' }],
      { '48713608089': 0 },
      {},
      {
        'ChinesePrince07:fix/patrol-policy-cutoff': [
          { number: '4161', head_sha: '2dea48b418e0b99e693feaa94ac9d279036a085d', merged_at: '2026-12-11T13:12:39Z' },
        ],
      },
    )
    const cap = capturedStdout()
    const { main } = await loadModule()
    const code = main('merged-fork-unvalidated-count', { ...BASE_ENV }, cap.stdout)

    expect(code).toBe(0)
    expect(cap.text()).toBe('run_count=0\nstatus=clean\n')
  })

  it('still counts a zero-job run whose PR resolution answers nothing (a dead lookup never reads as excluded)', async () => {
    mockTwoStageGh(
      [{ id: '48713608112', head_branch: 'fix/patrol-policy-cutoff', head_repo: 'ChinesePrince07/console-kb', head_sha: '2dea48b418e0b99e693feaa94ac9d279036a085d' }],
      { '48713608112': 0 },
    )
    const cap = capturedStdout()
    const { main } = await loadModule()
    const code = main('merged-fork-unvalidated-count', { ...BASE_ENV }, cap.stdout)

    expect(code).toBe(0)
    expect(cap.text()).toBe('run_count=1\nstatus=detected\n')
  })

  it('prints run_count=0, status=clean and returns 0 on a clean window, empty or all-with-jobs', async () => {
    // two clean shapes, one loop body: every candidate having jobs,
    // and an empty candidates page - both are clean windows, never
    // dead queries (one loop rather than two near-identical its
    // keeps the jscpd ratchet at its baseline).
    for (const [name, runs, jobsById] of [
      ['every candidate has jobs', [{ id: '48370402988', head_branch: 'scanner/fix' }], { '48370402988': 2 }],
      ['the candidates page is empty', [], {}],
    ]) {
      mockTwoStageGh(runs, jobsById)
      const cap = capturedStdout()
      const { main } = await loadModule()
      const code = main('merged-fork-unvalidated-count', { ...BASE_ENV }, cap.stdout)

      expect(code, name).toBe(0)
      expect(cap.text(), name).toBe('run_count=0\nstatus=clean\n')
    }
  })

  it('queries the candidates page with status=failure, event=pull_request, the server-side fetch window, then one jobs call per candidate', async () => {
    mockTwoStageGh(
      [{ id: '48713608112', head_branch: 'fix/patrol-policy-cutoff' }],
      { '48713608112': 0 },
    )
    const { main } = await loadModule()
    main('merged-fork-unvalidated-count', { ...BASE_ENV, NOW: '2026-12-06T12:00:00Z' }, capturedStdout().stdout)

    // stage 1: the candidates page, at the API's page size, over the
    // 96h fetch bound (issue #4536: 2026-12-02T12:00:00Z from the
    // pinned clock - the wider `created=` lower bound that covers a
    // run pushed before the real window whose flip sits inside it)
    expect(execFileSyncMock).toHaveBeenCalledTimes(2)
    const [bin, firstArgs] = execFileSyncMock.mock.calls[0]
    expect(bin).toBe('gh')
    expect(firstArgs).toEqual(
      expect.arrayContaining([
        'api',
        expect.stringMatching(
          /^repos\/kubestellar\/console-kb\/actions\/runs\?status=failure&event=pull_request&created=2026-12-02T12:00:00Z\.\.\*&per_page=100$/,
        ),
      ]),
    )
    // stage 2: one jobs call per candidate, per_page=1, .total_count
    const [, secondArgs] = execFileSyncMock.mock.calls[1]
    expect(secondArgs).toEqual(
      expect.arrayContaining([
        'api',
        'repos/kubestellar/console-kb/actions/runs/48713608112/jobs?per_page=1',
        '--jq',
        '.total_count',
      ]),
    )
  })

  it('a custom UNVALIDATED_WINDOW_HOURS moves the window boundary once it is wider than the fetch slack', async () => {
    mockTwoStageGh([], {})
    const { main } = await loadModule()
    main(
      'merged-fork-unvalidated-count',
      { ...BASE_ENV, NOW: '2026-12-06T12:00:00Z', UNVALIDATED_WINDOW_HOURS: '200' },
      capturedStdout().stdout,
    )

    const url = execFileSyncMock.mock.calls[0][1].find(
      (a) => typeof a === 'string' && a.includes('created='),
    )
    // 200h before the pinned clock: wider than the 96h fetch slack,
    // so the fetch bound moves with the window
    expect(url).toContain('created=2026-11-28T04:00:00Z..*')
  })

  // Issue #4536: a run pushed outside the 26h real window whose flip
  // (updated_at, merge time) sits inside it COUNTS - the exact
  // #4479/#4483 blind spot (51.5h push-to-merge gap) that the
  // created=-keyed server-side window could never see.
  it('counts a run pushed outside the window whose flip time sits inside it (issue #4536)', async () => {
    mockTwoStageGh(
      [
        {
          id: '52000770224',
          head_branch: 'update-argo-Workflows-chart-mission',
          head_repo: 'epangar/console-kb',
          head_sha: 'aabbccdd00000000000000000000000000000000',
          updated_at: '2026-12-06T00:19:43Z',
        },
      ],
      { '52000770224': 0 },
      {},
      {
        'epangar:update-argo-Workflows-chart-mission': [
          { number: '4483', head_sha: 'aabbccdd00000000000000000000000000000000', merged_at: '2026-12-06T00:19:43Z' },
        ],
      },
    )
    const cap = capturedStdout()
    const { main } = await loadModule()
    const code = main('merged-fork-unvalidated-count', { ...BASE_ENV }, cap.stdout)

    expect(code).toBe(0)
    expect(cap.text()).toBe('run_count=1\nstatus=detected\n')
  })

  it('does not count a run whose flip time sits outside the window (the wider fetch does not widen the count)', async () => {
    mockTwoStageGh(
      [
        {
          id: '52000770225',
          head_branch: 'update-argo-Workflows-chart-mission',
          head_repo: 'epangar/console-kb',
          head_sha: 'aabbccdd00000000000000000000000000000000',
          updated_at: '2026-12-03T20:00:00Z',
        },
      ],
      { '52000770225': 0 },
      {},
      {
        'epangar:update-argo-Workflows-chart-mission': [
          { number: '4483', head_sha: 'aabbccdd00000000000000000000000000000000', merged_at: '2026-12-03T20:00:00Z' },
        ],
      },
    )
    const cap = capturedStdout()
    const { main } = await loadModule()
    const code = main('merged-fork-unvalidated-count', { ...BASE_ENV }, cap.stdout)

    expect(code).toBe(0)
    expect(cap.text()).toBe('run_count=0\nstatus=clean\n')
  })

  it('exits 1 with the mode-scoped diagnostic and no count line when the candidates query fails', async () => {
    // The exit spy throws the sentinel so execution cannot flow past
    // the catch's exit(1) into the page parse (the mocked
    // non-throwing exit would let text stay undefined; the spawn
    // suite proves the real process prints no count line and dies at
    // the exit).
    exitSpy.mockImplementation((code) => {
      throw new Error(`__PROCESS_EXIT_${code}__`)
    })
    execFileSyncMock.mockImplementation(() => {
      throw new Error('gh: connection refused')
    })
    const { main } = await loadModule()
    expect(() =>
      main('merged-fork-unvalidated-count', { ...BASE_ENV }, capturedStdout().stdout),
    ).toThrow('__PROCESS_EXIT_1__')
    const errText = stderrSpy.mock.calls.map(([chunk]) => String(chunk)).join('')
    expect(errText).toMatch(
      /merged-fork-unvalidated-count: gh api failed for repo=kubestellar\/console-kb status=failure event=pull_request/,
    )
  })

  it('exits 1 when one candidate\'s jobs query dies (one corrupt row must not undercount)', async () => {
    // The exit spy throws the sentinel (the same shape the dead
    // candidates test carries); the jobs map omits the candidate so
    // its stage-2 query throws.
    exitSpy.mockImplementation((code) => {
      throw new Error(`__PROCESS_EXIT_${code}__`)
    })
    mockTwoStageGh([{ id: '48713608112', head_branch: 'fix/patrol-policy-cutoff' }], {})
    const { main } = await loadModule()
    expect(() =>
      main('merged-fork-unvalidated-count', { ...BASE_ENV }, capturedStdout().stdout),
    ).toThrow('__PROCESS_EXIT_1__')
    const errText = stderrSpy.mock.calls.map(([chunk]) => String(chunk)).join('')
    expect(errText).toMatch(
      /merged-fork-unvalidated-count: gh api failed for repo=kubestellar\/console-kb run=48713608112 jobs count/,
    )
  })

  it('exits 1 when a jobs count is unparsable rather than counting it', async () => {
    exitSpy.mockImplementation((code) => {
      throw new Error(`__PROCESS_EXIT_${code}__`)
    })
    // the page maps the candidate to a non-numeric count: the mode's
    // own unparsable-output branch (not a thrown gh error) reds it
    execFileSyncMock.mockImplementation((_command, args) => {
      const url = String(args[1])
      if (url.includes('/jobs')) return 'not-a-number\n'
      return '# window_total 1\n# page_runs 1\n48713608112\tfix/patrol-policy-cutoff\t\n'
    })
    const { main } = await loadModule()
    expect(() =>
      main('merged-fork-unvalidated-count', { ...BASE_ENV }, capturedStdout().stdout),
    ).toThrow('__PROCESS_EXIT_1__')
    const errText = stderrSpy.mock.calls.map(([chunk]) => String(chunk)).join('')
    expect(errText).toContain('unexpected gh output')
  })

  it('exits 1 when REPOSITORY is missing', async () => {
    exitSpy.mockImplementation((code) => {
      throw new Error(`__PROCESS_EXIT_${code}__`)
    })
    const { main } = await loadModule()
    expect(() =>
      main('merged-fork-unvalidated-count', { ...BASE_ENV, REPOSITORY: undefined }, capturedStdout().stdout),
    ).toThrow('__PROCESS_EXIT_1__')
    const errText = stderrSpy.mock.calls.map(([chunk]) => String(chunk)).join('')
    expect(errText).toContain('missing required env var REPOSITORY')
  })

  it('exits 1 on a malformed UNVALIDATED_WINDOW_HOURS rather than widening or narrowing the window', async () => {
    // The exit spy throws the sentinel so execution cannot flow past
    // the guard into lookbackCutoff(NaN) (the same shape the stuck
    // threshold's malformed-input test carries).
    exitSpy.mockImplementation((code) => {
      throw new Error(`__PROCESS_EXIT_${code}__`)
    })
    const { main } = await loadModule()
    expect(() =>
      main(
        'merged-fork-unvalidated-count',
        { ...BASE_ENV, UNVALIDATED_WINDOW_HOURS: 'soon' },
        capturedStdout().stdout,
      ),
    ).toThrow('__PROCESS_EXIT_1__')
    const errText = stderrSpy.mock.calls.map(([chunk]) => String(chunk)).join('')
    expect(errText).toContain("invalid UNVALIDATED_WINDOW_HOURS 'soon'")
    expect(execFileSyncMock).not.toHaveBeenCalled()
  })
})

// The event-triggered reusable-caller observer's in-process seam
// (issue #4311): the spawn suite in startup-failure-patrol.test.mjs
// exercises the query through a real child process, and v8 coverage
// does not attribute a spawned child to this entry module, so the
// new case block needs this seam to hold the per-file CLI entry
// coverage floor (the issue #4149 contract, the same reason the
// stuck-queued-count and merged-fork-unvalidated-count case blocks
// carry one). The mode-registry drift suite pins that this suite
// invokes every mode name.
describe('startup-failure-patrol.mjs main() — event-caller-failure-count', () => {
  let stderrSpy
  let exitSpy
  beforeEach(() => {
    execFileSyncMock.mockReset()
    policyApiMock.mockReset().mockImplementation(() => { throw new Error('HTTP 403') })
    readFileSyncMock.mockReset()
    readFileSyncMock.mockReturnValue('')
    stderrSpy = vi.spyOn(process.stderr, 'write').mockImplementation(() => true)
    exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => undefined)
  })
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('prints the count and status lines and returns 0 on a detected window', async () => {
    // A non-zero count is the DETECTED state and still exits 0: the
    // alarm branch (filing the issue, exiting 1) belongs to the
    // caller - the same polarity the other count modes carry. The
    // page fixture is a partial page (3 raw runs below PER_PAGE): a
    // complete one-call window.
    execFileSyncMock.mockReturnValue('# page_runs 3\n111\n222\n333\n')
    const cap = capturedStdout()
    const { main } = await loadModule()
    const code = main('event-caller-failure-count', { ...BASE_ENV }, cap.stdout)

    expect(code).toBe(0)
    expect(exitSpy).not.toHaveBeenCalled()
    expect(cap.text()).toBe('run_count=3\nstatus=detected\n')
  })

  it('walks a full first page to page 2 and sums both pages (the raw-count marker keys pagination)', async () => {
    // Page 1 full on its RAW count (100) with one watched id; the
    // name-filtered count (1) must NOT stop the walk - a full mixed
    // page is the incident shape. Page 2 partial with two ids: the
    // count is the sum, and exactly two gh calls were made.
    execFileSyncMock
      .mockReturnValueOnce('# page_runs 100\n111\n')
      .mockReturnValueOnce('# page_runs 40\n222\n333\n')
    const cap = capturedStdout()
    const { main } = await loadModule()
    const code = main('event-caller-failure-count', { ...BASE_ENV }, cap.stdout)

    expect(code).toBe(0)
    expect(cap.text()).toBe('run_count=3\nstatus=detected\n')
    expect(execFileSyncMock).toHaveBeenCalledTimes(2)
    const secondUrl = execFileSyncMock.mock.calls[1][1].find(
      (a) => typeof a === 'string' && a.includes('created='),
    )
    expect(secondUrl).toContain('&page=2')
  })

  it('prints run_count=0, status=clean and returns 0 on a clean window', async () => {
    execFileSyncMock.mockReturnValue('# page_runs 0\n')
    const cap = capturedStdout()
    const { main } = await loadModule()
    const code = main('event-caller-failure-count', { ...BASE_ENV }, cap.stdout)

    expect(code).toBe(0)
    expect(cap.text()).toBe('run_count=0\nstatus=clean\n')
  })

  it('queries the repository-wide runs endpoint with BOTH window bounds server-side and the name-filter projection', async () => {
    // The window is now minus the default 26h window to NOW itself,
    // floored to the second; NOW pins the clock so both bounds are
    // assertable. The upper bound is load-bearing: an open-ended
    // `..*` page serves the repository's NEWEST matching runs, so a
    // historical by-hand re-read counted zero watched names for a
    // window that held 29 (the founding Aug window, measured live -
    // the console #26048 correction). No workflow filter and no
    // event filter: the watch table's name filter rides in the --jq
    // projection (buildEventCallerPageJq's membership expression,
    // the same split the burst class uses), and per_page keeps the
    // API's page size (the projection needs the full window's runs,
    // unlike the exact-total count modes).
    execFileSyncMock.mockReturnValue('# page_runs 0\n')
    const cap = capturedStdout()
    const { main } = await loadModule()
    main('event-caller-failure-count', { ...BASE_ENV, NOW: '2026-12-06T12:00:00Z' }, cap.stdout)

    expect(execFileSyncMock).toHaveBeenCalledTimes(1)
    const [bin, args, opts] = execFileSyncMock.mock.calls[0]
    expect(bin).toBe('gh')
    expect(args).toEqual(
      expect.arrayContaining([
        'api',
        'repos/kubestellar/console-kb/actions/runs?status=startup_failure&created=2026-12-05T10:00:00Z..2026-12-06T12:00:00Z&per_page=100',
        '--jq',
        expect.stringContaining('Add Help Wanted Label'),
      ]),
    )
    const projection = args[args.indexOf('--jq') + 1]
    expect(projection).toContain('Feedback Wanted')
    expect(projection).toContain('Label Helper')
    expect(projection).toContain('Assignment Helper')
    expect(projection).toContain('Copilot DCO')
    expect(projection).toContain('"# page_runs " + tostring')
    expect(String(args)).not.toContain('..*')
    expect(String(args)).not.toContain('/actions/workflows/')
    expect(String(args)).not.toContain('workflow_id')
    expect(opts.maxBuffer).toBe(MAX_BUFFER_BYTES)
  })

  it('a custom EVENT_CALLER_WINDOW_HOURS moves the window boundary', async () => {
    execFileSyncMock.mockReturnValue('# page_runs 1\n3\n')
    const cap = capturedStdout()
    const { main } = await loadModule()
    main(
      'event-caller-failure-count',
      { ...BASE_ENV, NOW: '2026-12-06T12:00:00Z', EVENT_CALLER_WINDOW_HOURS: '5' },
      cap.stdout,
    )

    const url = execFileSyncMock.mock.calls[0][1].find(
      (a) => typeof a === 'string' && a.includes('created='),
    )
    expect(url).toContain('created=2026-12-06T07:00:00Z..2026-12-06T12:00:00Z')
  })

  it('exits 1 with the mode-scoped diagnostic and no count line when the query fails', async () => {
    // The exit spy throws the sentinel so execution cannot flow past
    // the exit into the walk (the mocked process.exit returns
    // undefined by default, which would let the dead query's
    // unassigned pageOutput crash the split instead of exercising
    // the diagnostic arm - the same shape the window-hours
    // malformed-input test below carries).
    exitSpy.mockImplementation((code) => {
      throw new Error(`__PROCESS_EXIT_${code}__`)
    })
    execFileSyncMock.mockImplementation(() => {
      throw new Error('gh: connection refused')
    })
    const { main } = await loadModule()
    expect(() =>
      main('event-caller-failure-count', { ...BASE_ENV }, capturedStdout().stdout),
    ).toThrow('__PROCESS_EXIT_1__')
    const errText = stderrSpy.mock.calls.map(([chunk]) => String(chunk)).join('')
    expect(errText).toMatch(/event-caller-failure-count: gh api failed for repo=kubestellar\/console-kb status=startup_failure/)
  })

  it('exits 1 when a projected id line is not a number, rather than printing as a count', async () => {
    // The walk's output is id lines, not a bare count: an unparsable
    // id is an unparsable page (stub drift or a corrupt response),
    // never a silent undercount.
    execFileSyncMock.mockReturnValue('# page_runs 2\nnot-a-number\n')
    const { main } = await loadModule()
    main('event-caller-failure-count', { ...BASE_ENV }, capturedStdout().stdout)

    expect(exitSpy).toHaveBeenCalledWith(1)
    const errText = stderrSpy.mock.calls.map(([chunk]) => String(chunk)).join('')
    expect(errText).toContain("unparsable run id 'not-a-number'")
  })

  it('exits 1 when the page cap is exhausted rather than reporting a truncated window', async () => {
    // Every page full on its raw count: the walk hits
    // EVENT_CALLER_MAX_PAGES and refuses to emit a count, the same
    // fatal-on-truncation contract list-runs and the unvalidated
    // walk carry (a truncated window must never read as clean).
    execFileSyncMock.mockReturnValue('# page_runs 100\n111\n')
    const { main } = await loadModule()
    main('event-caller-failure-count', { ...BASE_ENV }, capturedStdout().stdout)

    expect(exitSpy).toHaveBeenCalledWith(1)
    expect(execFileSyncMock).toHaveBeenCalledTimes(EVENT_CALLER_MAX_PAGES)
    const errText = stderrSpy.mock.calls.map(([chunk]) => String(chunk)).join('')
    expect(errText).toMatch(/event-caller-failure-count: page cap \(\d+\) exhausted/)
    expect(errText).toContain('refusing to report a partial count')
  })

  it('exits 1 when REPOSITORY is missing', async () => {
    // The exit spy throws the sentinel so execution cannot flow past
    // requireEnv into the walk (the walk would read the reset mock's
    // undefined output and crash the split - the stale-suite pattern
    // this suite's sibling arms already carry).
    exitSpy.mockImplementation((code) => {
      throw new Error(`__PROCESS_EXIT_${code}__`)
    })
    const { main } = await loadModule()
    expect(() =>
      main('event-caller-failure-count', { ...BASE_ENV, REPOSITORY: undefined }, capturedStdout().stdout),
    ).toThrow('__PROCESS_EXIT_1__')
    const errText = stderrSpy.mock.calls.map(([chunk]) => String(chunk)).join('')
    expect(errText).toContain('missing required env var REPOSITORY')
    expect(execFileSyncMock).not.toHaveBeenCalled()
  })

  it('exits 1 on a malformed EVENT_CALLER_WINDOW_HOURS rather than widening or narrowing the window', async () => {
    exitSpy.mockImplementation((code) => {
      throw new Error(`__PROCESS_EXIT_${code}__`)
    })
    const { main } = await loadModule()
    expect(() =>
      main('event-caller-failure-count', { ...BASE_ENV, EVENT_CALLER_WINDOW_HOURS: 'soon' }, capturedStdout().stdout),
    ).toThrow('__PROCESS_EXIT_1__')
    const errText = stderrSpy.mock.calls.map(([chunk]) => String(chunk)).join('')
    expect(errText).toContain("invalid EVENT_CALLER_WINDOW_HOURS 'soon'")
    expect(execFileSyncMock).not.toHaveBeenCalled()
  })

  it('carries a measured event-caller window through the summary record, exit 0', async () => {
    // The fourth window's legs in the record (issue #4311's
    // patrol-summary half, the #4188/#4216 wiring one window later):
    // a measured clean pair with its action leg rides the record at
    // info level, and the summary step's exit stays 0 (a detection
    // is an incident marker, not a patrol failure; a query_error
    // re-reds it - the next test). logger.summary() writes to the
    // real process.stdout, so the record is asserted through the
    // stdout spy this block's beforeEach installs (the patrol-summary
    // block's own pattern), not the injected stdout object the
    // TSV/bodies modes write to.
    const stdoutSpy = vi.spyOn(process.stdout, 'write').mockImplementation(() => true)
    const { main } = await loadModule()
    const code = main('patrol-summary', {
      ...BASE_ENV,
      PATROL_STATUS: 'pass',
      RUN_COUNT: '0',
      PATROL_ACTION: 'none',
      EVENT_CALLER_STATUS: 'clean',
      EVENT_CALLER_RUN_COUNT: '0',
      EVENT_CALLER_ACTION: 'none',
    }, capturedStdout().stdout)

    expect(code).toBe(0)
    const stdoutCalls = stdoutSpy.mock.calls.map(([chunk]) => String(chunk))
    const recordLine = stdoutCalls.find((l) => l.includes('startup-failure-patrol-summary'))
    expect(recordLine).toBeDefined()
    const record = JSON.parse(recordLine)
    expect(record).toMatchObject({
      event_caller_status: 'clean',
      event_caller_run_count: '0',
      event_caller_action: 'none',
      level: 'info',
    })
  })

  it('exits 1 for an event-caller query_error leg after emitting the record', async () => {
    // The if: always() summary step must not wash the event-caller
    // step's own red out: a dead event-caller query re-reds the
    // summary step, the same rule the stuck and unvalidated legs
    // carry (emit first, then exit). The record is read through the
    // stdout spy (logger.summary writes to process.stdout, the
    // patrol-summary block's pattern).
    const stdoutSpy = vi.spyOn(process.stdout, 'write').mockImplementation(() => true)
    const { main } = await loadModule()
    main('patrol-summary', {
      ...BASE_ENV,
      PATROL_STATUS: 'pass',
      RUN_COUNT: '0',
      PATROL_ACTION: 'none',
      EVENT_CALLER_STATUS: 'query_error',
      EVENT_CALLER_RUN_COUNT: 'unknown',
      EVENT_CALLER_ACTION: 'unknown',
    }, capturedStdout().stdout)

    expect(exitSpy).toHaveBeenCalledWith(1)
    const stdoutCalls = stdoutSpy.mock.calls.map(([chunk]) => String(chunk))
    const recordLine = stdoutCalls.find((l) => l.includes('startup-failure-patrol-summary'))
    expect(recordLine).toBeDefined()
    const record = JSON.parse(recordLine)
    expect(record).toMatchObject({
      event_caller_status: 'query_error',
      level: 'error',
    })
  })

  it('exits 1 on an EVENT_CALLER_RUN_COUNT that disagrees with EVENT_CALLER_STATUS', async () => {
    exitSpy.mockImplementation((code) => {
      throw new Error(`__PROCESS_EXIT_${code}__`)
    })
    const { main } = await loadModule()
    expect(() =>
      main('patrol-summary', {
        ...BASE_ENV,
        PATROL_STATUS: 'pass',
        RUN_COUNT: '0',
        PATROL_ACTION: 'none',
        EVENT_CALLER_STATUS: 'clean',
        EVENT_CALLER_RUN_COUNT: '2',
        EVENT_CALLER_ACTION: 'none',
      }, capturedStdout().stdout),
    ).toThrow('__PROCESS_EXIT_1__')
    const errText = stderrSpy.mock.calls.map(([chunk]) => String(chunk)).join('')
    expect(errText).toContain(
      "EVENT_CALLER_RUN_COUNT '2' does not match EVENT_CALLER_STATUS 'clean'",
    )
  })

  it('exits 1 on an invalid EVENT_CALLER_STATUS before any emission', async () => {
    exitSpy.mockImplementation((code) => {
      throw new Error(`__PROCESS_EXIT_${code}__`)
    })
    const { main } = await loadModule()
    expect(() =>
      main('patrol-summary', {
        ...BASE_ENV,
        PATROL_STATUS: 'pass',
        RUN_COUNT: '0',
        PATROL_ACTION: 'none',
        EVENT_CALLER_STATUS: 'green',
        EVENT_CALLER_RUN_COUNT: '0',
        EVENT_CALLER_ACTION: 'none',
      }, capturedStdout().stdout),
    ).toThrow('__PROCESS_EXIT_1__')
    const errText = stderrSpy.mock.calls.map(([chunk]) => String(chunk)).join('')
    expect(errText).toContain("invalid EVENT_CALLER_STATUS 'green'")
  })

  it('exits 1 on an EVENT_CALLER_STATUS unknown riding a numeric EVENT_CALLER_RUN_COUNT', async () => {
    // The one pair the mode itself can never print: a successful
    // event-caller query publishes status=clean|detected, a dead
    // query exits before any output, so unknown/3 is a broken
    // binding, not a measurement - the unvalidated arm's twin
    // (its in-process case above), the same fail-fast class the
    // stuck arm's twin documents. These are the lines the per-file
    // coverage floor measures (issue #4296's folded finding: the
    // guard arms sat at zero tests while every sibling leg carried
    // both).
    const { main } = await loadModule()
    main(
      'patrol-summary',
      {
        ...BASE_ENV,
        PATROL_STATUS: 'pass',
        RUN_COUNT: '0',
        PATROL_ACTION: 'none',
        EVENT_CALLER_STATUS: 'unknown',
        EVENT_CALLER_RUN_COUNT: '3',
      },
      capturedStdout().stdout,
    )

    expect(exitSpy).toHaveBeenCalledWith(1)
    const errText = stderrSpy.mock.calls.map(([chunk]) => String(chunk)).join('')
    expect(errText).toContain("EVENT_CALLER_RUN_COUNT '3' does not match EVENT_CALLER_STATUS 'unknown' (expected unknown)")
    // (the spawn suite's twin arm below proves the fail-fast is
    // BEFORE any emission; the mocked process.exit here returns, so
    // this suite cannot observe the stop itself - the same note the
    // stuck arm's twin carries)
  })

  it('exits 1 on an invalid EVENT_CALLER_ACTION before any emission', async () => {
    // The action leg's vocabulary guard (the unvalidated arm's
    // invalid-ACTION twin): a typo in the workflow's env wiring -
    // a renamed word, a sibling vocabulary carried over - fails the
    // step instead of emitting a record nothing can interpret. The
    // spawn suite's twin proves the fail-fast through a real child
    // process; this in-process arm is what the per-file floor
    // measures.
    const { main } = await loadModule()
    main(
      'patrol-summary',
      {
        ...BASE_ENV,
        PATROL_STATUS: 'pass',
        RUN_COUNT: '0',
        PATROL_ACTION: 'none',
        EVENT_CALLER_STATUS: 'detected',
        EVENT_CALLER_RUN_COUNT: '12',
        EVENT_CALLER_ACTION: 'filed',
      },
      capturedStdout().stdout,
    )

    expect(exitSpy).toHaveBeenCalledWith(1)
    const errText = stderrSpy.mock.calls.map(([chunk]) => String(chunk)).join('')
    expect(errText).toContain("invalid EVENT_CALLER_ACTION 'filed' (expected none|issue|comment|cancel_clean|unknown)")
    // (the spawn suite's twin arm below proves the fail-fast is
    // BEFORE any emission; the mocked process.exit here returns, so
    // this suite cannot observe the stop itself)
  })
})
