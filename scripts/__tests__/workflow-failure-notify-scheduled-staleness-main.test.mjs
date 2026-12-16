/**
 * workflow-failure-notify-scheduled-staleness-main.test.mjs
 *
 * The in-process main() suite for the two scheduled-staleness modes
 * of scripts/workflow-failure-notify.mjs — the measurement half the
 * spawn-only CLI suite (scripts/__tests__/scheduled-set-staleness.test.mjs)
 * cannot provide (v8 coverage does not attribute a spawned child's
 * execution to the file under test, the #3398 class this repository
 * has closed repeatedly: #3398, #3481, #3476, #3924, #4025, #4026,
 * #4057, #4083, #4111, #4121, #4124, #4125 — without this suite the
 * file's per-file coverage floor breaches, exactly what CI reported
 * on the first #4261 head: the entire scheduled-staleness switch
 * case sat un-instrumented).
 *
 * Follows the workflow-failure-notify-patrol-canary-main.test.mjs
 * pattern: vi.mock('node:child_process') replaces execFileSync,
 * main() is imported in-process per test via vi.resetModules, and
 * process.stdout/stderr/exit are spied so exit-1 assertions observe
 * the wiring rather than the process actually dying. The spawn-based
 * CLI suite stays the OS-level contract; this suite is the
 * measurement half plus the in-process argv pins.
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
  GITHUB_RUN_ID: '48246413770',
}

describe('workflow-failure-notify.mjs main() — scheduled-staleness', () => {
  let writeSpy
  let stderrSpy
  let exitSpy
  beforeEach(() => {
    writeSpy = vi.spyOn(process.stdout, 'write').mockImplementation(() => true)
    stderrSpy = vi.spyOn(process.stderr, 'write').mockImplementation(() => true)
    // The exit spy throws the sentinel so execution STOPS at the exit
    // the way a real process.exit does (the patrol-canary-main
    // convention): the mode's later statements must not run after a
    // fail-fast exit, and an assertion can observe the sentinel.
    exitSpy = vi.spyOn(process, 'exit').mockImplementation((code) => {
      throw new Error(`__PROCESS_EXIT_${code}__`)
    })
    execFileSyncMock.mockReset()
  })
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('prints late_count=0 and returns 0 when every watched workflow ran recently', async () => {
    // One hour ago: inside every period+grace budget in the table.
    const oneHourAgo = new Date(Date.now() - 3_600_000).toISOString()
    execFileSyncMock.mockReturnValue(`${oneHourAgo}\n`)
    const { main } = await loadModule()
    const result = main('scheduled-staleness', { ...COUNT_ENV })
    expect(result).toBe(0)
    const output = writeSpy.mock.calls.map(([chunk]) => chunk).join('')
    expect(output).toContain('late_count=0')
    expect(output).not.toMatch(/^late /m)
  })

  it('prints one late line per overdue workflow and the late_count summary', async () => {
    // 300 hours ago: beyond every budget in the table (the weekly
    // rows cap at 168+36=204h).
    const ancient = new Date(Date.now() - 300 * 3_600_000).toISOString()
    execFileSyncMock.mockReturnValue(`${ancient}\n`)
    const { main } = await loadModule()
    const result = main('scheduled-staleness', { ...COUNT_ENV })
    expect(result).toBe(0)
    const output = writeSpy.mock.calls.map(([chunk]) => chunk).join('')
    const lateLines = output.split('\n').filter((l) => l.startsWith('late '))
    expect(lateLines.length).toBeGreaterThan(0)
    expect(output).toContain(`late_count=${lateLines.length}`)
  })

  it('queries every watch-table entry against its own runs endpoint', async () => {
    const fresh = new Date().toISOString()
    execFileSyncMock.mockReturnValue(`${fresh}\n`)
    const { main } = await loadModule()
    main('scheduled-staleness', { ...COUNT_ENV })
    // One query per table entry, each scoped to that entry's file
    // with the newest-run projection (limit 1, createdAt, // empty).
    expect(execFileSyncMock.mock.calls.length).toBeGreaterThan(10)
    for (const call of execFileSyncMock.mock.calls) {
      const argv = call[1]
      expect(argv).toContain('run')
      expect(argv).toContain('list')
      expect(argv).toContain('--repo')
      expect(argv).toContain('kubestellar/console-kb')
      expect(argv).toContain('--limit')
      expect(argv).toContain('1')
      expect(argv).toContain('--json')
      expect(argv).toContain('createdAt')
      expect(argv).toContain('.[0].createdAt // empty')
      // The workflow file is one of the table's entries.
      const workflowIdx = argv.indexOf('--workflow')
      expect(argv[workflowIdx + 1]).toMatch(/^[a-z0-9-]+\.yml$/)
    }
  })

  it('skips a workflow with zero runs (the landing-to-first-cron window)', async () => {
    execFileSyncMock.mockReturnValue('\n')
    const { main } = await loadModule()
    const result = main('scheduled-staleness', { ...COUNT_ENV })
    expect(result).toBe(0)
    const output = writeSpy.mock.calls.map(([chunk]) => chunk).join('')
    expect(output).toContain('queried=0')
    expect(output).toContain('late_count=0')
  })

  it('exits 1 with no count line when the query fails (a dead query never reads as clean)', async () => {
    execFileSyncMock.mockImplementation(() => {
      throw new Error('gh: connection refused')
    })
    const { main } = await loadModule()
    expect(() => main('scheduled-staleness', { ...COUNT_ENV })).toThrow(
      '__PROCESS_EXIT_1__',
    )
    const output = writeSpy.mock.calls.map(([chunk]) => chunk).join('')
    expect(output).not.toContain('late_count=')
    const stderrOutput = stderrSpy.mock.calls.map(([chunk]) => chunk).join('')
    expect(stderrOutput).toContain('gh run list failed')
  })

  it('fails fast on a missing REPOSITORY', async () => {
    execFileSyncMock.mockReturnValue('\n')
    const { main } = await loadModule()
    expect(() => main('scheduled-staleness', {})).toThrow('__PROCESS_EXIT_1__')
  })
})

describe('workflow-failure-notify.mjs main() — scheduled-staleness-body', () => {
  let writeSpy
  let stderrSpy
  let exitSpy
  beforeEach(() => {
    writeSpy = vi.spyOn(process.stdout, 'write').mockImplementation(() => true)
    stderrSpy = vi.spyOn(process.stderr, 'write').mockImplementation(() => true)
    exitSpy = vi.spyOn(process, 'exit').mockImplementation((code) => {
      throw new Error(`__PROCESS_EXIT_${code}__`)
    })
  })
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('renders one line per late entry from the env contract', async () => {
    const { main } = await loadModule()
    const result = main('scheduled-staleness-body', {
      ...BODY_ENV,
      LATE_FILES: 'fuzz.yml stale.yml',
      LATE_AGES: '80.2h 90.0h',
    })
    expect(result).toBe(0)
    const output = writeSpy.mock.calls.map(([chunk]) => chunk).join('')
    expect(output).toContain('fuzz.yml')
    expect(output).toContain('80.2h old')
    expect(output).toContain('stale.yml')
    expect(output).toContain('90.0h old')
  })

  it('exits 1 naming the file when LATE_FILES names a workflow outside the table', async () => {
    const { main } = await loadModule()
    expect(() =>
      main('scheduled-staleness-body', {
        ...BODY_ENV,
        LATE_FILES: 'no-such-workflow.yml',
        LATE_AGES: '1h',
      }),
    ).toThrow('__PROCESS_EXIT_1__')
    const stderrOutput = stderrSpy.mock.calls.map(([chunk]) => chunk).join('')
    expect(stderrOutput).toContain('no-such-workflow.yml')
    expect(stderrOutput).toContain('SCHEDULED_WATCH_TABLE')
  })

  it('fails fast on each missing required env var', async () => {
    const { main } = await loadModule()
    for (const key of ['REPOSITORY', 'GITHUB_SERVER_URL', 'GITHUB_RUN_ID']) {
      const env = {
        ...BODY_ENV,
        LATE_FILES: 'fuzz.yml',
        LATE_AGES: '80.2h',
      }
      delete env[key]
      expect(() => main('scheduled-staleness-body', env), `missing ${key}`).toThrow(
        '__PROCESS_EXIT_1__',
      )
    }
  })
})
