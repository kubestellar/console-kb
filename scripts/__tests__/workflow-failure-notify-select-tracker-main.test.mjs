/**
 * workflow-failure-notify-select-tracker-main.test.mjs
 *
 * In-process main() suite for the `select-tracker` mode of
 * scripts/workflow-failure-notify.mjs - the tested dedup selection the
 * alerting-workflow sites call (`node scripts/workflow-failure-notify.mjs
 * select-tracker`, five call sites across alert-canary.yml and
 * scheduled-workflow-failure-issue.yml).
 *
 * The mode already has a spawn suite
 * (__tests__/workflow-failure-notify-select-tracker-cli.test.mjs, issue
 * #4156) that pins the full CLI contract end-to-end, but v8 does not
 * attribute a spawned child's execution to the file under test, so the
 * whole case block (lines 617-671) sat at zero hits in every coverage
 * run on master 8df0f61 - 24 zero-hit lines for the file, the largest
 # single block being this mode. The per-file statement floor
 * CLI_ENTRY_FLOORS['workflow-failure-notify.mjs'] (issue #4149) holds
 * the file at 89.79%, but a floor is a fence, not a measurement: the
 * mode's wiring could regress to anything above the floor with no red
 * test, because no in-process suite drove it.
 *
 * Same pattern as workflow-failure-notify-main.test.mjs and the
 * patrol-canary / canary-summary / scheduled-staleness in-process
 * suites: vi.mock('node:child_process') replaces execFileSync, main()
 * is imported per test through vi.resetModules, and process.stdout /
 * stderr / exit are spied so the exit-1 arms assert the wiring rather
 * than the process dying.
 *
 * The contract under test (each arm's failure mode is a false
 * all-clear or a broken dedup for the five call sites):
 *   1. a single match prints exactly the number and returns 0;
 *   2. a no-match prints nothing and returns 0 (no-open-issue is the
 *      caller's else-branch input, not a failure);
 *   3. a multi-match keeps the number on stdout and puts the
 *      ::warning:: on stderr, so the caller's single-number stdout
 *      assumption cannot be broken by output mixing;
 *   4. a dead gh query exits 1 with the structured record and never
 *      prints a number - a broken dedup must red the calling step;
 *   5. an unparsable result exits 1 the same way;
 *   6. the gh binary honors the GH env override, and the argv carries
 *      the repo, state, label and the env.SEARCH_TITLE jq program the
 *      lib suite pins;
 *   7. missing REPOSITORY and missing SEARCH_TITLE each fail fast.
 *
 * Plus the two canary-summary guard arms no suite asserts (the
 * vocabulary check on SCHEDULED_STALENESS and the non-negative-integer
 * check on ALERT_TOTAL_RUNS): each is a dropped-binding detector whose
 * untested failure mode is a malformed value riding the record as
 * though it were measured.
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

const ENV = {
  REPOSITORY: 'kubestellar/console-kb',
  SEARCH_TITLE: 'Workflow failure: pull_request_target startup_failure burst',
}

const CANARY_SUMMARY_ENV = {
  REPOSITORY: 'kubestellar/console-kb',
  CANARY_STATUS: 'pass',
  RUN_COUNT: '100',
}

describe('workflow-failure-notify.mjs main() — select-tracker (in-process)', () => {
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

  it('prints the selected number on stdout and returns 0 on a single match', async () => {
    execFileSyncMock.mockReturnValue('[4095]')
    const { main } = await loadModule()
    const result = main('select-tracker', { ...ENV })
    expect(result).toBe(0)
    expect(exitSpy).not.toHaveBeenCalled()
    const output = writeSpy.mock.calls.map(([chunk]) => chunk).join('')
    expect(output).toBe('4095\n')
  })

  it('prints nothing and returns 0 on a no-match: no-open-issue is the caller\'s input, not a failure', async () => {
    execFileSyncMock.mockReturnValue('[]')
    const { main } = await loadModule()
    const result = main('select-tracker', { ...ENV })
    expect(result).toBe(0)
    expect(exitSpy).not.toHaveBeenCalled()
    const output = writeSpy.mock.calls.map(([chunk]) => chunk).join('')
    expect(output).toBe('')
  })

  it('keeps the multi-match number on stdout and the ::warning:: on stderr only', async () => {
    // The caller consumes exactly one number from stdout; the warning
    // names the dedup collision and must never mix into that stream.
    execFileSyncMock.mockReturnValue('[4090,"::warning::title dedup matched 2 open issues (4090, 4095); acting on the oldest only"]')
    const { main } = await loadModule()
    const result = main('select-tracker', { ...ENV })
    expect(result).toBe(0)
    expect(writeSpy.mock.calls.map(([chunk]) => chunk).join('')).toBe('4090\n')
    const stderr = stderrSpy.mock.calls.map(([chunk]) => chunk).join('')
    expect(stderr).toContain('::warning::title dedup matched 2 open issues')
  })

  it('exits 1 with the structured gh failure record and no number when the query dies', async () => {
    // The polarity rule every detector mode carries: a dead query must
    // red the calling step, never read as no-open-issue. The spy throws
    // the sentinel the patrol-canary suite uses: real process.exit
    // never returns, and the throwing spy keeps execution from falling
    // through the exit into the selection read.
    execFileSyncMock.mockImplementation(() => {
      throw new Error('gh: connection refused')
    })
    const { main } = await loadModule()
    exitSpy.mockImplementation((code) => {
      throw new Error(`__PROCESS_EXIT_${code}__`)
    })
    expect(() => main('select-tracker', { ...ENV })).toThrow('__PROCESS_EXIT_1__')
    const stderr = stderrSpy.mock.calls.map(([chunk]) => chunk).join('')
    expect(stderr).toContain('"level":"error"')
    expect(stderr).toContain('gh issue list failed')
    expect(writeSpy.mock.calls.map(([chunk]) => chunk).join('')).toBe('')
  })

  it('exits 1 on an unparsable gh result rather than passing a corrupt selection through', async () => {
    execFileSyncMock.mockReturnValue('not json at all')
    const { main } = await loadModule()
    exitSpy.mockImplementation((code) => {
      throw new Error(`__PROCESS_EXIT_${code}__`)
    })
    expect(() => main('select-tracker', { ...ENV })).toThrow('__PROCESS_EXIT_1__')
    const stderr = stderrSpy.mock.calls.map(([chunk]) => chunk).join('')
    expect(stderr).toContain('unparseable gh issue list result')
    expect(writeSpy.mock.calls.map(([chunk]) => chunk).join('')).toBe('')
  })

  it('honors the GH override and scopes the query to the open labeled issue list', async () => {
    execFileSyncMock.mockReturnValue('[]')
    const { main } = await loadModule()
    main('select-tracker', { ...ENV, GH: '/opt/stub/gh', LABEL: 'burst-tracker' })
    expect(execFileSyncMock).toHaveBeenCalledTimes(1)
    const [bin, args] = execFileSyncMock.mock.calls[0]
    expect(bin).toBe('/opt/stub/gh')
    expect(args).toEqual(
      expect.arrayContaining([
        'issue', 'list',
        '--repo', 'kubestellar/console-kb',
        '--state', 'open',
        '--label', 'burst-tracker',
        '--json', 'number,title',
      ]),
    )
    // The title crosses via env inside the jq program (the docs#7861
    // rule), never as an --arg or an interpolated argv element.
    const jq = args[args.indexOf('--jq') + 1]
    expect(jq).toContain('env.SEARCH_TITLE')
    expect(String(args)).not.toContain(ENV.SEARCH_TITLE)
  })

  it('exits 1 when REPOSITORY is missing', async () => {
    const { main } = await loadModule()
    exitSpy.mockImplementation((code) => {
      throw new Error(`__PROCESS_EXIT_${code}__`)
    })
    expect(() => main('select-tracker', { SEARCH_TITLE: ENV.SEARCH_TITLE })).toThrow('__PROCESS_EXIT_1__')
    // The query never ran: requireEnv fails before the gh call.
    expect(execFileSyncMock).not.toHaveBeenCalled()
  })

  it('exits 1 when SEARCH_TITLE is missing', async () => {
    const { main } = await loadModule()
    exitSpy.mockImplementation((code) => {
      throw new Error(`__PROCESS_EXIT_${code}__`)
    })
    expect(() => main('select-tracker', { REPOSITORY: 'kubestellar/console-kb' })).toThrow('__PROCESS_EXIT_1__')
    expect(execFileSyncMock).not.toHaveBeenCalled()
  })
})

describe('workflow-failure-notify.mjs main() — canary-summary guard arms (in-process)', () => {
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

  function recordLine() {
    return writeSpy.mock.calls
      .map(([chunk]) => String(chunk))
      .join('')
      .split('\n')
      .find((l) => l.includes('alert-canary-summary'))
  }

  it('fails fast on an out-of-vocabulary SCHEDULED_STALENESS value, nothing emitted', async () => {
    // The third detector window's vocabulary guard (the twin of the
    // PATROL_LIVENESS and ALERT_HEALTH guards the canary-summary suite
    // already asserts): a dropped or malformed binding must exit 1
    // before the record, never ride it as though it were measured.
    const { main } = await loadModule()
    exitSpy.mockImplementation(() => {
      throw new Error('__EXIT_1__')
    })
    expect(() =>
      main('canary-summary', { ...CANARY_SUMMARY_ENV, SCHEDULED_STALENESS: 'green' }),
    ).toThrow('__EXIT_1__')
    expect(stderrSpy).toHaveBeenCalledWith(
      expect.stringContaining("SCHEDULED_STALENESS 'green' is not in the step-outcome vocabulary"),
    )
    expect(recordLine()).toBeUndefined()
  })

  it('fails fast on a fractional ALERT_TOTAL_RUNS under a measured status leg, nothing emitted', async () => {
    // The health window's total-runs integer guard: a fractional value
    // is a broken capture, not a measurement, whatever the status says.
    const { main } = await loadModule()
    exitSpy.mockImplementation(() => {
      throw new Error('__EXIT_1__')
    })
    expect(() =>
      main('canary-summary', {
        ...CANARY_SUMMARY_ENV,
        ALERT_HEALTH: 'success',
        ALERT_FAILURE_COUNT: '0',
        ALERT_TOTAL_RUNS: '55.5',
      }),
    ).toThrow('__EXIT_1__')
    expect(stderrSpy).toHaveBeenCalledWith(
      expect.stringContaining("ALERT_TOTAL_RUNS '55.5' is neither the literal unknown nor a non-negative integer"),
    )
    expect(recordLine()).toBeUndefined()
  })
})
