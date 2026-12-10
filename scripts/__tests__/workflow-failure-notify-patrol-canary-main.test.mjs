/**
 * workflow-failure-notify-patrol-canary-main.test.mjs
 *
 * The in-process main() suite for the two patrol-canary modes of
 * scripts/workflow-failure-notify.mjs — the measurement gap PR #4136
 * left open when it landed the modes with a spawn-only CLI suite
 * (scripts/__tests__/workflow-failure-notify-patrol-canary-cli.test.mjs).
 *
 * v8 coverage does not attribute a spawned child's execution to the
 * file under test (the #3398 class this repository has closed eight
 * times before: #3398, #3481, #3476, #3924, #4025, #4026, #4057,
 * #4083, #4111, #4121, #4124, #4125), so after PR #4136 merged the
 * file read 66.66% statements (58/87) in the vitest coverage gate
 * with the entire missed region being the two patrol-canary switch
 * cases (lines 265-346): the PATROL_FILE pin guard (the rename-
 * divergence guard the #4136 review added), the gh api query loop
 * with its dead-query process.exit(1) (the failed-query-is-fatal
 * policy the canary exists to enforce), and the alarm-body render.
 *
 * This suite follows the exact pattern the alert-canary modes' in-
 * process suite (workflow-failure-notify-main.test.mjs, PR #4128)
 * established: vi.mock('node:child_process') replaces execFileSync,
 * main() is imported in-process per test via vi.resetModules, and
 * process.stdout/stderr/exit are spied so exit-1 assertions observe
 * the wiring rather than the process actually dying. The spawn-based
 * CLI suite stays the OS-level contract (argv through a real binary,
 * exit codes through the OS); this suite is the measurement half.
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
  PATROL_FILE: 'startup-failure-patrol.yml',
}

const BODY_ENV = {
  REPOSITORY: 'kubestellar/console-kb',
  PATROL_FILE: 'startup-failure-patrol.yml',
  GITHUB_SERVER_URL: 'https://github.com',
  GITHUB_RUN_ID: '48246413770',
}

describe('workflow-failure-notify.mjs main() — patrol-canary-run-count', () => {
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

  it('prints the single run_count=<N> line and returns 0 when the query succeeds', async () => {
    // The alarm branch consumes exactly one `run_count=<N>` stdout
    // line; a zero count is the alarm branch's input (exit 0), a
    // positive count reads pass, and the count must be the API's own
    // total_count rather than anything this layer computes.
    execFileSyncMock.mockReturnValue('1\n')
    const { main } = await loadModule()
    const result = main('patrol-canary-run-count', { ...COUNT_ENV })
    expect(result).toBe(0)
    const output = writeSpy.mock.calls.map(([chunk]) => chunk).join('')
    expect(output).toBe('run_count=1\n')
  })

  it('scopes the gh api call to the patrol runs endpoint with the server-side window and total_count projection', async () => {
    // The enforcement point of the #4135 shape: the query must hit the
    // patrol workflow's own runs endpoint (not the alert's), state the
    // window once server-side as an open-ended created= range, and
    // project .total_count so a window holding more runs than any
    // client page still counts exactly. The mock replaces the gh
    // binary entirely (env.GH names it), so the argv shape itself is
    // what is pinned here, in-process.
    execFileSyncMock.mockReturnValue('0\n')
    const { main } = await loadModule()
    main('patrol-canary-run-count', { ...COUNT_ENV })
    expect(execFileSyncMock).toHaveBeenCalledTimes(1)
    const [bin, args, opts] = execFileSyncMock.mock.calls[0]
    expect(bin).toBe('gh')
    expect(args).toEqual(
      expect.arrayContaining([
        'api',
        expect.stringMatching(
          /^repos\/kubestellar\/console-kb\/actions\/workflows\/startup-failure-patrol\.yml\/runs\?created=\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z\.\.\*&per_page=1$/,
        ),
        '--jq',
        '.total_count',
      ]),
    )
    const url = args.find((a) => typeof a === 'string' && a.includes('created='))
    // The window is stated once, server-side, as an open-ended range,
    // and per_page=1 keeps one run body on the wire while the total
    // stays exact no matter how many runs the window holds.
    expect(url).toMatch(/created=\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z\.\.\*/)
    expect(url).toContain('per_page=1')
    // The #4135 finding's negative half: never the alert workflow's runs.
    expect(String(args)).not.toContain('scheduled-workflow-failure-issue.yml')
    // The maxBuffer cap the burst-day ENOBUFS class (#4049) taught.
    expect(opts.maxBuffer).toBe(1024 * 1024)
  })

  it('keeps a zero-run window at exit 0: an empty window is the alarm branch\'s input, not a query failure', async () => {
    execFileSyncMock.mockReturnValue('0\n')
    const { main } = await loadModule()
    const result = main('patrol-canary-run-count', { ...COUNT_ENV })
    expect(result).toBe(0)
    const output = writeSpy.mock.calls.map(([chunk]) => chunk).join('')
    expect(output).toBe('run_count=0\n')
    expect(exitSpy).not.toHaveBeenCalled()
  })

  it('exits 1 with the structured gh api failure record and no count line when the query fails', async () => {
    // The polarity rule: a dead query must red the canary step, never
    // read as a clean or a stale window. The exit-1 call is the
    // enforcement; the structured log.error record (repository,
    // workflow, window fields) lands on stderr first. In real
    // execution the process dies at process.exit before the
    // run_count write (under the exit spy execution continues, so
    // the no-count-line half is a property of process.exit itself).
    execFileSyncMock.mockImplementation(() => {
      throw new Error('gh: connection refused')
    })
    const { main } = await loadModule()
    main('patrol-canary-run-count', { ...COUNT_ENV })
    expect(exitSpy).toHaveBeenCalledWith(1)
    expect(execFileSyncMock).toHaveBeenCalledTimes(1)
    const stderrOutput = stderrSpy.mock.calls.map(([chunk]) => chunk).join('')
    expect(stderrOutput).toContain('gh api failed')
    expect(stderrOutput).toContain('"level":"error"')
    expect(stderrOutput).toContain('"repository":"kubestellar/console-kb"')
    expect(stderrOutput).toContain('"workflow":"startup-failure-patrol.yml"')
  })

  it('exits 1 on non-numeric gh output rather than printing a bogus count', async () => {
    // A garbled projection (a rate-limit banner, an auth warning) must
    // not be printed as a count: the regex gate treats anything
    // non-numeric as a failed query, the same polarity as a dead one
    // - the same exit-1 call with the same structured record, never a
    // zero or empty count line.
    execFileSyncMock.mockReturnValue('gh: warning rate limit\n')
    const { main } = await loadModule()
    main('patrol-canary-run-count', { ...COUNT_ENV })
    expect(exitSpy).toHaveBeenCalledWith(1)
    const stderrOutput = stderrSpy.mock.calls.map(([chunk]) => chunk).join('')
    expect(stderrOutput).toContain('gh api failed')
    expect(stderrOutput).toContain('unexpected gh output')
  })

  it('exits 1 when REPOSITORY is missing', async () => {
    const { main } = await loadModule()
    main('patrol-canary-run-count', { PATROL_FILE: 'startup-failure-patrol.yml' })
    expect(exitSpy).toHaveBeenCalledWith(1)
    expect(stderrSpy).toHaveBeenCalledWith(
      expect.stringContaining('missing required env var REPOSITORY'),
    )
  })

  it('exits 1 when PATROL_FILE is missing: ALERT_FILE set instead is not a silent fallback', async () => {
    // The exact misconfiguration #4135 filed: a step that sets
    // ALERT_FILE and forgets to switch must fail loudly, not silently
    // count the alert workflow's runs.
    const { main } = await loadModule()
    main('patrol-canary-run-count', {
      REPOSITORY: 'kubestellar/console-kb',
      ALERT_FILE: 'scheduled-workflow-failure-issue.yml',
    })
    expect(exitSpy).toHaveBeenCalledWith(1)
    expect(stderrSpy).toHaveBeenCalledWith(
      expect.stringContaining('missing required env var PATROL_FILE'),
    )
  })

  it('exits 1 when PATROL_FILE disagrees with the lib-pinned watched workflow', async () => {
    // The rename-divergence guard (PR #4136 review): the watched file
    // is pinned in the lib half, so a step configured for a renamed
    // patrol file must fail loudly instead of answering the pinned
    // constant's question.
    const { main } = await loadModule()
    // The exit spy throws the sentinel so execution provably stops at
    // the guard: the query mock marks itself called, and the sentinel
    // firing before that mark is the no-silent-count assertion (the
    // spy's non-throwing default would let execution continue past
    // exit(1) into the query, a property of process.exit in real
    // execution the spy cannot reproduce).
    exitSpy.mockImplementation((code) => {
      throw new Error(`__PROCESS_EXIT_${code}__`)
    })
    let queried = false
    execFileSyncMock.mockImplementation(() => {
      queried = true
      return '1\n'
    })
    expect(() =>
      main('patrol-canary-run-count', {
        ...COUNT_ENV,
        PATROL_FILE: 'renamed-patrol.yml',
      }),
    ).toThrow('__PROCESS_EXIT_1__')
    expect(queried).toBe(false)
    expect(stderrSpy).toHaveBeenCalledWith(
      expect.stringContaining(
        "PATROL_FILE 'renamed-patrol.yml' does not match the watched workflow 'startup-failure-patrol.yml'",
      ),
    )
  })

  it('exits 1 on a malformed WINDOW_HOURS rather than widening or narrowing the window', async () => {
    // The same contract the patrol's LOOKBACK_HOURS carries: a NaN
    // window read as "everything" would always pass; read as
    // "nothing", always alarm. The exit spy throws the sentinel so
    // execution cannot flow past the guard into windowCutoffIso(NaN)
    // (the spy's non-throwing default would let the NaN reach the
    // Date arithmetic and fail as a RangeError instead).
    exitSpy.mockImplementation((code) => {
      throw new Error(`__PROCESS_EXIT_${code}__`)
    })
    const { main } = await loadModule()
    expect(() =>
      main('patrol-canary-run-count', {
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
    // env.GH is the test seam the production step also carries (a
    // pinned gh path): the mode must invoke exactly that binary.
    execFileSyncMock.mockReturnValue('2\n')
    const { main } = await loadModule()
    main('patrol-canary-run-count', { ...COUNT_ENV, GH: '/opt/pinned/gh' })
    expect(execFileSyncMock.mock.calls[0][0]).toBe('/opt/pinned/gh')
    const output = writeSpy.mock.calls.map(([chunk]) => chunk).join('')
    expect(output).toBe('run_count=2\n')
  })
})

describe('workflow-failure-notify.mjs main() — patrol-canary-body', () => {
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

  it('renders the single-line alarm body naming the watched file, the runbook and the canary run', async () => {
    // The two entry points the liveness canary exists to deliver: the
    // watched workflow file (the thing that stopped running) and the
    // runbook (the triage steps), plus the canary's own run URL.
    const { main } = await loadModule()
    const result = main('patrol-canary-body', { ...BODY_ENV, WINDOW_HOURS: '24' })
    expect(result).toBe(0)
    const output = writeSpy.mock.calls.map(([chunk]) => chunk).join('')
    expect(output).toContain('`startup-failure-patrol.yml`')
    expect(output).toContain('last 24h')
    expect(output).toContain(
      'https://github.com/kubestellar/console-kb/actions/workflows/startup-failure-patrol.yml',
    )
    expect(output).toContain('runbooks/incident-response-scheduled-workflow-failure.md')
    expect(output).toContain(
      'https://github.com/kubestellar/console-kb/actions/runs/48246413770',
    )
    // Single line: the alarm branch uses plain --body, not --body-file.
    expect(output.trim()).not.toContain('\n')
  })

  it('does not carry the alert workflow\'s failure-mode wording (the patrol has no workflow_run trigger)', async () => {
    // Telling an operator to check a workflow_run.workflows list the
    // patrol does not have would send them hunting for a trigger that
    // cannot be the cause.
    const { main } = await loadModule()
    main('patrol-canary-body', BODY_ENV)
    const output = writeSpy.mock.calls.map(([chunk]) => chunk).join('')
    expect(output).not.toContain('workflow_run')
  })

  it('exits 1 when PATROL_FILE disagrees with the lib-pinned watched workflow (body mode)', async () => {
    // The same pin the count mode carries: the rendered body names
    // the lib-pinned file, so a disagreeing env value must fail
    // loudly rather than render text about a file the configuration
    // did not name.
    const { main } = await loadModule()
    main('patrol-canary-body', {
      ...BODY_ENV,
      PATROL_FILE: 'renamed-patrol.yml',
    })
    expect(exitSpy).toHaveBeenCalledWith(1)
    expect(stderrSpy).toHaveBeenCalledWith(
      expect.stringContaining(
        "PATROL_FILE 'renamed-patrol.yml' does not match the watched workflow 'startup-failure-patrol.yml'",
      ),
    )
  })

  it('fails fast on each missing required env var', async () => {
    const { main } = await loadModule()
    for (const missing of ['REPOSITORY', 'PATROL_FILE', 'GITHUB_SERVER_URL', 'GITHUB_RUN_ID']) {
      const env = { ...BODY_ENV }
      delete env[missing]
      exitSpy.mockClear()
      stderrSpy.mockClear()
      main('patrol-canary-body', env)
      expect(exitSpy, `missing ${missing}`).toHaveBeenCalledWith(1)
      expect(stderrSpy, `missing ${missing}`).toHaveBeenCalledWith(
        expect.stringContaining(`missing required env var ${missing}`),
      )
    }
  })
})
